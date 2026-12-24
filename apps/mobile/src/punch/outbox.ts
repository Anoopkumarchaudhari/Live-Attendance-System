import * as FileSystem from 'expo-file-system/legacy';
import { ApiError, isRetryable } from '../api/errors';
import { sendPunch, type Punch } from './punch';

/**
 * THE PHONE'S OWN PUNCH QUEUE: a punch made with no signal is kept here and sent when
 * the signal comes back. The website's apps/web/lib/punchOutbox.ts, with the same rules,
 * which are argued in full there:
 *
 *   ONE SOURCE OF TRUTH. This is a delivery buffer, not a second record. Each entry
 *   carries the clientEventId made at the tap, which is unique in the database, so an
 *   entry sent twice is stored once.
 *
 *   EVERYTHING IS CAPTURED AT THE TAP: the time, the position, the late reason. Nothing
 *   is measured again when it is sent: a position taken then would put somebody at home
 *   for a punch made at the gate.
 *
 *   QUEUED ONLY WHEN THE SERVER COULD NOT BE REACHED (isUnreachable). A refusal is an
 *   answer and is shown at once.
 *
 *   SENT IN ORDER, ONE AT A TIME, stopping at the first failure that will be retried, so
 *   a check-out never arrives before the check-in it follows.
 *
 *   WHOSE PUNCH IT IS is stamped on it, and only that person's punches are sent. A phone
 *   shared by a shift keeps the last person's queue when the next one signs in.
 *
 *   NOTHING IS DROPPED SILENTLY. A punch the server refuses, or one too old to be
 *   accepted, stays on the phone as "not recorded" with the reason, until the person has
 *   seen it. One more thing than the website: a check-in refused because a late reason
 *   was needed is HELD, not lost. The person adds the reason and it is sent with its
 *   original time; until then the punches behind it wait, to keep the order.
 *
 * STORAGE: a small JSON file in the app's own documents folder (private to the app, not
 * cleared by the system the way the cache is). Written to two files in turn, each
 * numbered, and read back by the higher valid number: a phone that dies in the middle
 * of a write still has the previous copy. SecureStore is not used: it is meant for
 * values of a couple of kilobytes, and a day offline can be more than that.
 */

export interface QueuedPunch extends Punch {
  userId: string;
  queuedAt: number;
  attempts: number;
  /** Set when the server refused it, or it got too old to send. It is not retried. */
  failed?: { code: string; message: string };
}

/**
 * The API refuses a punch dated more than 24 hours from its own clock (CLOCK_SKEW), so
 * one still here after 23 hours is given up on, and the person told, before that.
 */
const DELIVERABLE_FOR_MS = 23 * 60 * 60 * 1000;
/** A refusal nobody dismissed is still cleared, a month later. */
const KEEP_FAILED_FOR_MS = 30 * 24 * 60 * 60 * 1000;

const SLOTS = ['punch-queue-a.json', 'punch-queue-b.json'] as const;

interface Saved {
  seq: number;
  entries: QueuedPunch[];
}

/*
 * One person per phone, one queue per app: module state, as in src/api/client.ts.
 */
let entries: QueuedPunch[] = [];
let seq = 0;
let loaded: Promise<void> | null = null;
let chain: Promise<unknown> = Promise.resolve();
let flushing: Promise<void> | null = null;
const listeners = new Set<() => void>();

function pathOf(slot: string): string {
  return `${FileSystem.documentDirectory ?? ''}${slot}`;
}

async function readSlot(slot: string): Promise<Saved | null> {
  try {
    const text = await FileSystem.readAsStringAsync(pathOf(slot));
    const saved = JSON.parse(text) as Saved;
    return Number.isInteger(saved.seq) && Array.isArray(saved.entries) ? saved : null;
  } catch {
    return null;
  }
}

function load(): Promise<void> {
  loaded ??= (async () => {
    const copies = (await Promise.all(SLOTS.map(readSlot))).filter((c): c is Saved => c !== null);
    const newest = copies.sort((a, b) => b.seq - a.seq)[0];
    if (newest) {
      seq = newest.seq;
      entries = newest.entries;
    }
    notify();
  })();
  return loaded;
}

/** Memory moves on only once the file is written: a failed write changes nothing anywhere. */
async function save(next: QueuedPunch[]): Promise<void> {
  const saved: Saved = { seq: seq + 1, entries: next };
  const slot = SLOTS[saved.seq % 2] ?? SLOTS[0];
  await FileSystem.writeAsStringAsync(pathOf(slot), JSON.stringify(saved));
  ({ seq, entries } = saved);
}

/** Changes run one after another, so two never write over each other. */
function change(apply: (current: QueuedPunch[]) => QueuedPunch[]): Promise<void> {
  const run = chain.then(async () => {
    await load();
    await save(apply(entries));
    notify();
  });
  chain = run.catch(() => undefined);
  return run;
}

let snapshot: { entries: readonly QueuedPunch[] } = { entries };

function notify(): void {
  snapshot = { entries };
  for (const listener of listeners) listener();
}

/** For useSyncExternalStore: a new object only when something changed. */
export const outbox = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    void load();
    return () => listeners.delete(listener);
  },
  getSnapshot: () => snapshot,
  /** The queue as saved on the phone, for code that reads it with no screen subscribed. */
  load,
};

/**
 * A refusal the person can fix, from a server older than 0047: the check-in was late and
 * needs a reason. It is still
 * their punch, so it keeps its place in the line, and everything behind it waits for it.
 */
export function isHeld(entry: QueuedPunch): boolean {
  return entry.failed?.code === 'LATE_REASON_REQUIRED';
}

/**
 * This person's punches, oldest first.
 *
 *   pending  still being sent
 *   held     waiting for a late reason (isHeld); counts as made, for the day's state
 *   failed   every refusal, held ones included, to be shown to the person
 */
export function queueOf(all: readonly QueuedPunch[], userId: string) {
  const mine = all
    .filter((entry) => entry.userId === userId)
    .sort((a, b) => a.punchedAt.localeCompare(b.punchedAt));
  return {
    pending: mine.filter((entry) => !entry.failed),
    held: mine.filter(isHeld),
    failed: mine.filter((entry) => entry.failed),
  };
}

export async function enqueue(punch: Punch, userId: string): Promise<void> {
  try {
    await change((current) => [
      ...current.filter((entry) => entry.clientEventId !== punch.clientEventId),
      { ...punch, userId, queuedAt: Date.now(), attempts: 0 },
    ]);
  } catch {
    // Usually a full phone. Said plainly, because the punch is not kept anywhere.
    throw new ApiError(507, 'NOT_SAVED', 'This punch was NOT saved. Free some space on your phone, then try again.');
  }
}

/** The person has seen that a punch was not recorded. */
export function discard(clientEventId: string): Promise<void> {
  return change((current) => current.filter((entry) => entry.clientEventId !== clientEventId));
}

/**
 * A punch the server refused for want of a late reason, given one. It keeps its id and
 * its time, so it is recorded at the moment they actually arrived.
 */
export async function retryWithLateReason(clientEventId: string, lateReason: string): Promise<void> {
  await change((current) =>
    current.map((entry) => {
      if (entry.clientEventId !== clientEventId) return entry;
      const next: QueuedPunch = { ...entry, lateReason };
      delete next.failed;
      return next;
    }),
  );
}

/**
 * Send what is queued for this person. Never throws: every caller is a background
 * trigger. Several calls at once share one run.
 */
export function flush(userId: string): Promise<void> {
  flushing ??= drain(userId)
    .catch(() => undefined)
    .finally(() => {
      flushing = null;
    });
  return flushing;
}

async function drain(userId: string): Promise<void> {
  await load();
  const now = Date.now();
  await change((current) =>
    current.filter((entry) => !(entry.failed && now - entry.queuedAt > KEEP_FAILED_FOR_MS)),
  );

  const { pending, held } = queueOf(entries, userId);
  const line = [...pending, ...held].sort((a, b) => a.punchedAt.localeCompare(b.punchedAt));
  for (const entry of line) {
    // First, so a held punch nobody gave a reason for does not block the line forever.
    if (Date.now() - new Date(entry.punchedAt).getTime() > DELIVERABLE_FOR_MS) {
      await markFailed(entry, {
        code: 'TOO_OLD',
        message: 'This punch stayed on the phone for more than a day and can no longer be recorded.',
      });
      continue;
    }
    // A held one is tried too: since 0047 the server records it without its reason. An older
    // server refuses again, and nothing goes past it (below).
    try {
      await sendPunch(entry);
      await discard(entry.clientEventId);
    } catch (err) {
      if (!isRetryable(err)) {
        await markFailed(entry, {
          code: err instanceof ApiError ? err.code : 'REFUSED',
          message: err instanceof ApiError ? err.message : 'The server refused this punch.',
        });
        if (err instanceof ApiError && err.code === 'LATE_REASON_REQUIRED') return;
        continue;
      }
      await change((current) =>
        current.map((e) =>
          e.clientEventId === entry.clientEventId ? { ...e, attempts: e.attempts + 1 } : e,
        ),
      );
      // Stop here, in order: the next try starts again at the oldest.
      return;
    }
  }
}

function markFailed(entry: QueuedPunch, failed: { code: string; message: string }): Promise<void> {
  return change((current) =>
    current.map((e) => (e.clientEventId === entry.clientEventId ? { ...e, failed } : e)),
  );
}

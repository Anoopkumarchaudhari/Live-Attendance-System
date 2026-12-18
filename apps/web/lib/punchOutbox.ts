"use client";

import { ApiError, isRetryableError } from "./api";
import { authedFetch, currentUserId } from "./useApi";
import { uploadPunchPhoto } from "./punchPhoto";

/**
 * THE DEVICE'S OWN PUNCH QUEUE — invariant 3, finally implemented on the side that
 * needed it.
 *
 * WHAT WAS ALREADY TRUE, AND WHY IT WAS NOT ENOUGH. `apps/api/src/offline/` is a durable,
 * ordered outbox that keeps punches flowing when POSTGRESQL is down. It is real and it
 * works — but it lives on the SERVER, so it only ever helped when the phone could still
 * reach the API. The failure people actually hit is the other one: a handset in a
 * basement, a steel-framed shed, a yard at the edge of a cell. There, `authedFetch` threw
 * NETWORK_UNREACHABLE, the dialog said "check your connection", and the punch was simply
 * GONE. `punchPhoto.ts` states the contract in full — "A punch has to be recordable with
 * the network down" — and nothing on this side of the wire honoured it.
 *
 * THIS REVERSES A DELIBERATE DECISION, so here is the argument it has to answer. `sw.js`
 * says a device-side write queue would be "a SECOND source of truth for attendance, with
 * no way to reconcile the two". That objection is exactly right about a queue built in a
 * CACHE — replaying opaque POSTs with no identity. It does not apply to this one, because
 * the reconciliation key already exists and always has:
 *
 *   `client_event_id uuid NOT NULL UNIQUE` on `punches` (0001_init.sql), and
 *   `enqueuePunch` short-circuiting a known id as `duplicate` (writeRouter.ts).
 *
 * Every entry carries the id generated when the BUTTON WAS TAPPED. Replay it once, twice,
 * from two tabs, after a crash — the second insert hits the unique index and is discarded.
 * There is one source of truth, the server's; this is a delivery buffer in front of it,
 * which is the same thing the server's own outbox is.
 *
 * WHAT IS CAPTURED AT TAP TIME, and none of it is re-derived at drain time:
 *
 *   punchedAt   the real moment. The server derives the work date from it, so a punch made
 *               at 08:55 and delivered at 18:00 still belongs to the morning.
 *   coords      where they actually were. A fix taken at drain time would place somebody
 *               at home for a punch made at the gate.
 *   face        the descriptor computed on-device. The models are cached by the service
 *               worker, so the scan itself never needed a network.
 *   lateReason  asked for before queueing, because the server REFUSES a late check-in
 *               without one (428) and there is nobody to ask at drain time.
 *
 * IndexedDB rather than localStorage: the photo is a Blob, and localStorage holds strings.
 */

const DB_NAME = "la-punch-outbox";
const DB_VERSION = 1;
const STORE = "punches";

export interface QueuedPunch {
  /** The idempotency key. Generated at the tap, never regenerated — see above. */
  clientEventId: string;
  /**
   * WHOSE PUNCH THIS IS, and the reason every read below filters on it.
   *
   * A queued punch outlives its session on purpose. On a shared handset that means the
   * queue is routinely still full when the NEXT person signs in — and draining it then
   * would post the previous shift's check-in under the current user's token, recording
   * one person's attendance against another's name. Stamped at the tap, checked at every
   * drain. See `setSessionUserId`.
   */
  userId: string;
  direction: "in" | "out";
  /** ISO, from the moment the button was pressed. */
  punchedAt: string;
  coords: { lat: number; lng: number; accuracy: number } | null;
  lateReason?: string;
  face?: {
    descriptor: number[];
    similarity: number;
    liveness: number;
    antispoof: number;
  };
  /** The punch photograph, uploaded on the way out rather than when it was taken. */
  photo?: Blob | null;
  /**
   * Set when the photo DID reach storage before the punch itself failed — the upload and
   * the punch are two requests, and only the second one has to have died. Reusing the key
   * saves re-uploading 40–80 KB over the connection that just came back, and stops a
   * retry orphaning the first object in storage.
   */
  photoKey?: string | null;
  queuedAt: number;
  attempts: number;
  /**
   * Set when the server refused this punch in a way retrying cannot fix. It stops being
   * retried and starts being REPORTED — see `permanentlyFailed`.
   */
  failedReason?: string;
}

/**
 * The server refuses a punch whose timestamp is more than 24 hours from its own clock
 * (`CLOCK_SKEW`, attendance.routes.ts). That is a sane guard against a phone with a wrong
 * date, and it also puts a hard ceiling on how long a queued punch stays deliverable.
 *
 * So an entry is given up on slightly BEFORE the server would reject it, and the person is
 * told. Silently carrying a punch that can no longer be delivered — and showing it in the
 * "syncing" count — would be a lie the app tells for a day.
 */
const DELIVERABLE_FOR_MS = 23 * 60 * 60 * 1000;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "clientEventId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

function tx<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const request = run(db.transaction(STORE, mode).objectStore(STORE));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }),
  );
}

/**
 * Everything on the device, oldest tap first.
 *
 * ORDER IS NOT COSMETIC. A check-in and the check-out that follows it must arrive in that
 * order, or the day is derived from a departure with no arrival behind it.
 */
export async function allQueued(): Promise<QueuedPunch[]> {
  if (typeof indexedDB === "undefined") return [];
  const me = currentUserId();
  // No session yet — the shell has not finished restoring. Answering "nothing queued"
  // rather than "everything queued" keeps another account's punches invisible and
  // undrainable in the window before we know who is holding the phone.
  if (!me) return [];
  try {
    const rows = await tx<QueuedPunch[]>("readonly", (store) => store.getAll());
    return rows
      .filter((entry) => entry.userId === me)
      .sort((a, b) => a.punchedAt.localeCompare(b.punchedAt));
  } catch {
    // A browser in private mode can refuse IndexedDB outright. That is a reason to lose
    // the QUEUE, not a reason to crash the screen the punch button is on.
    return [];
  }
}

/** Still deliverable, still being retried. This is the number the punch card shows. */
export async function pendingPunches(): Promise<QueuedPunch[]> {
  return (await allQueued()).filter((entry) => !entry.failedReason);
}

/**
 * Given up on, and owed an explanation.
 *
 * These are surfaced on the Live screen rather than being deleted quietly. A punch that
 * cannot be delivered is somebody's pay, and the one thing the app must not do is drop it
 * without saying so — they need to know to tell their employer.
 */
export async function permanentlyFailed(): Promise<QueuedPunch[]> {
  return (await allQueued()).filter((entry) => entry.failedReason);
}

/** Drops an entry the person has acknowledged, so the warning does not live forever. */
export async function discard(clientEventId: string): Promise<void> {
  await tx("readwrite", (store) => store.delete(clientEventId));
  notify();
}

export async function enqueue(
  entry: Omit<QueuedPunch, "queuedAt" | "attempts">,
): Promise<void> {
  await tx("readwrite", (store) =>
    store.put({ ...entry, queuedAt: Date.now(), attempts: 0 } satisfies QueuedPunch),
  );
  notify();
}

let flushing: Promise<void> | null = null;

/**
 * Deliver what is queued, oldest first.
 *
 * SEQUENTIAL, NOT PARALLEL, and stops at the first sign the network is gone again.
 * Twenty queued punches fired at once down a connection that has just come back is how a
 * flaky link is turned into a failed one — and since they must arrive in order anyway,
 * there is nothing to win by racing them.
 *
 * Never throws. Every caller is a background trigger (an event listener, a mount, a
 * timer), and an unhandled rejection in one of those is a console error nobody sees
 * attached to a punch nobody knows was lost.
 */
export function flush(): Promise<void> {
  // Re-entrant by construction: the `online` event, the interval and a fresh punch can
  // all land in the same tick, and three concurrent drains would race on the same rows.
  flushing ??= drain().finally(() => {
    flushing = null;
  });
  return flushing;
}

async function drain(): Promise<void> {
  const queue = await pendingPunches();
  if (queue.length === 0) return;

  for (const entry of queue) {
    if (Date.now() - new Date(entry.punchedAt).getTime() > DELIVERABLE_FOR_MS) {
      await fail(
        entry,
        "This punch sat on the device for more than a day and can no longer be recorded.",
      );
      continue;
    }

    // Declared outside the try so the retry below can keep whatever the upload achieved.
    let photoKey: string | null = entry.photoKey ?? null;
    try {
      /*
       * The photo goes up FIRST, and its failure is not the punch's failure.
       * `uploadPunchPhoto` never throws and returns null when storage cannot be reached —
       * the same degradation an online punch already has. Recording the attendance
       * without the photograph beats holding the attendance hostage to it.
       */
      photoKey = photoKey ?? (entry.photo ? await uploadPunchPhoto(entry.photo) : null);

      await authedFetch(`/attendance/check-${entry.direction}`, {
        method: "POST",
        body: {
          photoKey,
          coords: entry.coords,
          clientEventId: entry.clientEventId,
          punchedAt: entry.punchedAt,
          ...(entry.lateReason ? { lateReason: entry.lateReason } : {}),
          ...(entry.face ? { face: entry.face } : {}),
        },
      });

      await tx("readwrite", (store) => store.delete(entry.clientEventId));
      notify();
    } catch (err) {
      if (!isRetryableError(err)) {
        await fail(
          entry,
          err instanceof ApiError ? err.message : "The server refused this punch.",
        );
        continue;
      }

      /*
       * THE PHOTO KEY IS KEPT. The upload above may have succeeded even though the punch
       * did not, and the retry used to start from the bytes again — one more object in
       * storage per attempt, 40–80 KB re-sent every minute, and the first copy orphaned.
       * With the key stored the bytes are dropped and the next attempt sends the key.
       */
      await tx("readwrite", (store) =>
        store.put({
          ...entry,
          photoKey,
          photo: photoKey ? null : (entry.photo ?? null),
          attempts: entry.attempts + 1,
        } satisfies QueuedPunch),
      );
      notify();

      /*
       * STOP THE WHOLE DRAIN on any failure that is going to be retried, not only on a
       * dead connection. Order is the reason: the queue holds a check-in and, behind it,
       * the check-out of the same day, and skipping past a check-in the server could not
       * take just now to deliver the check-out behind it is how a day ends up with a
       * departure and no arrival. The next tick, a minute away, starts again at the top.
       * A connection that is gone is also the case where every remaining attempt would
       * fail identically and burn the radio for nothing.
       */
      return;
    }
  }
}

async function fail(entry: QueuedPunch, reason: string): Promise<void> {
  await tx("readwrite", (store) =>
    store.put({ ...entry, failedReason: reason } satisfies QueuedPunch),
  );
  notify();
}

/**
 * Anything on screen that shows the queue — the count under the punch button today, and
 * whatever else needs it later.
 */
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Start draining, and keep trying.
 *
 * THREE TRIGGERS, because no one of them is reliable on the devices this runs on:
 *
 *   now         the app has just been opened, which is usually a person arriving somewhere
 *               with signal after a shift somewhere without it.
 *   `online`    the browser noticing an interface came up. Coarse — it means "there is a
 *               network", not "the server is reachable" — but it is the fastest signal.
 *   the timer   the backstop for everything `online` misses, which on Android is more than
 *               it should be: a captive portal, a VPN reconnecting, a handover between
 *               cells. Sixty seconds is far below the 24-hour deliverable window and
 *               costs one request only when there is something to send.
 */
const FLUSH_INTERVAL_MS = 60_000;

export function startDraining(): () => void {
  void flush();
  const onOnline = () => void flush();
  window.addEventListener("online", onOnline);
  const timer = setInterval(() => void flush(), FLUSH_INTERVAL_MS);

  return () => {
    window.removeEventListener("online", onOnline);
    clearInterval(timer);
  };
}

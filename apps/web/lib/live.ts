'use client';

import { useEffect, useRef } from 'react';
import type { LiveSignal, LiveTopic } from '@liveattendance/shared';
import { env } from './env';
import { createFrameParser, reconnectDelay, reloadDelay } from './liveFrames';
import { currentAccessToken, restoreSession } from './useApi';

/**
 * The console's end of the live channel — what makes a list fill in without a refresh.
 *
 * WHAT IT REPLACES. A badge was polled once a minute and a list was read once, when its
 * page mounted. So a leave request filed while the owner sat on Requests appeared on the
 * badge within a minute and in the list never, until they reloaded. Both shells now hold
 * one stream to the API (`GET /events`), and a screen that wants to stay current says so
 * with `useLiveReload`.
 *
 * WHAT ARRIVES IS A NUDGE, NOT DATA — "requests changed", never the request. The screen
 * answers by calling the `reload` it already had, so everything on it has still come
 * through the same authenticated route and the same RLS policy as before. This file
 * never touches a row. See LiveTopic in the shared package.
 *
 * ONE STREAM PER TAB, however many components are listening, and none at all while the
 * tab is in the background: a phone in a pocket has push for that, and a socket held
 * open by a screen nobody is looking at is the cost of this feature multiplied by every
 * device that ever opened the app.
 *
 * NOTHING HERE CAN BREAK A PAGE. Every failure — offline, a proxy that drops the
 * connection, a server restart — ends in a quiet retry, and the shells keep their
 * once-a-minute poll for as long as the stream is down. Live is the fast path; it is
 * never the only one.
 */

type Listener = (signal: LiveSignal) => void;

const listeners = new Set<Listener>();

/** How many mounted shells want the stream. It runs while this is above zero. */
let holders = 0;
/** Aborted when the last holder lets go. */
let session: AbortController | null = null;
/** The request in flight, so the background timer can drop it without ending the session. */
let attempt: AbortController | null = null;
let connected = false;
/** True once any stream has come up, so a LATER one knows there was a gap before it. */
let everConnected = false;
let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
/** Cuts a backoff short — the network came back, or the tab did. */
let wake: (() => void) | null = null;

/**
 * How long a tab may sit in the background before its stream is dropped.
 *
 * Long enough that glancing at another tab, or the camera opening for a punch, does not
 * cost a reconnect; short enough that a phone put down for the afternoon is not holding
 * a connection open all the while.
 */
const HIDDEN_GRACE_MS = 60_000;

/** Whether the stream is up right now. The shells use it to decide how often to poll. */
export function isLiveConnected(): boolean {
  return connected;
}

function emit(signal: LiveSignal): void {
  for (const listener of [...listeners]) {
    try {
      listener(signal);
    } catch {
      // One screen's handler throwing must not cost the others their signal.
    }
  }
}

type Outcome =
  /** The server closed it cleanly — the token's lifetime ran out, or it is restarting. */
  | 'ended'
  /** The access token is no longer accepted. Refresh, then come back. */
  | 'expired'
  /** Not signed in, or not allowed. Nothing a retry would change. */
  | 'refused'
  /** Dropped because the tab went to the background. Not a failure. */
  | 'paused'
  | 'failed';

async function listenOnce(outer: AbortSignal): Promise<Outcome> {
  const token = currentAccessToken();
  // A shell only starts this once it holds a session, so no token means it was lost —
  // which is what the refresh path is for.
  if (!token) return 'expired';

  const mine = new AbortController();
  const stop = () => mine.abort();
  outer.addEventListener('abort', stop);
  attempt = mine;

  try {
    const response = await fetch(`${env.NEXT_PUBLIC_API_URL}/events`, {
      headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` },
      credentials: 'include',
      cache: 'no-store',
      signal: mine.signal,
    });

    if (response.status === 401) {
      const code = await response
        .json()
        .then((body: { error?: { code?: string } }) => body.error?.code)
        .catch(() => undefined);
      return code === 'TOKEN_EXPIRED' ? 'expired' : 'refused';
    }
    // 429 and the 5xx family are worth another go — a restart, a proxy with nothing
    // behind it. Any other refusal (a company switched off, say) will say the same
    // thing however many times it is asked.
    if (response.status === 429 || response.status >= 500) return 'failed';
    if (!response.ok || !response.body) return 'refused';

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parse = createFrameParser();

    for (;;) {
      const { value, done } = await reader.read();
      if (done) return 'ended';

      for (const frame of parse(decoder.decode(value, { stream: true }))) {
        if (frame.type !== 'ready') {
          emit(frame);
          continue;
        }
        connected = true;
        /*
         * A stream that comes up AFTER an earlier one has a gap behind it, and nothing
         * said during a gap is ever said again. So the first thing a reconnect does is
         * tell every screen to re-read — the only honest answer to "what did I miss".
         */
        if (everConnected) emit({ type: 'resync', spreadMs: 0 });
        everConnected = true;
      }
    }
  } catch {
    return mine.signal.aborted && !outer.aborted ? 'paused' : 'failed';
  } finally {
    outer.removeEventListener('abort', stop);
    if (attempt === mine) attempt = null;
    connected = false;
  }
}

/** Resolves after `ms`, or sooner if the session ends or something calls `wake`. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      if (wake === done) wake = null;
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
    wake = done;
  });
}

/** Resolves once the tab is in front of somebody. Immediately, if it already is. */
function untilVisible(signal: AbortSignal): Promise<void> {
  if (document.visibilityState !== 'hidden') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      document.removeEventListener('visibilitychange', check);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const check = () => {
      if (document.visibilityState !== 'hidden') done();
    };
    document.addEventListener('visibilitychange', check);
    signal.addEventListener('abort', done);
  });
}

async function run(signal: AbortSignal): Promise<void> {
  let failures = 0;

  while (!signal.aborted) {
    // Never (re)connect for a screen nobody is looking at.
    await untilVisible(signal);
    if (signal.aborted) return;

    const outcome = await listenOnce(signal);
    if (signal.aborted) return;

    if (outcome === 'refused') return;
    if (outcome === 'paused') continue;

    if (outcome === 'expired') {
      const restored = await restoreSession();
      // Really signed out. The shell finds that out on its own next request and shows
      // the sign-in screen; all this has to do is stop asking.
      if (restored === 'signed-out') return;
      if (restored === 'ok') continue;
      // 'offline' falls through to the backoff: no answer is not a refusal.
    }

    if (outcome === 'ended') {
      // A clean close is the server's doing, not a fault — go back promptly, but not
      // in the same instant as every other console it just closed.
      failures = 0;
      await pause(500 + Math.random() * 2_500, signal);
      continue;
    }

    failures += 1;
    await pause(reconnectDelay(failures, Math.random), signal);
  }
}

function onVisibility(): void {
  if (document.visibilityState === 'hidden') {
    hiddenTimer ??= setTimeout(() => {
      hiddenTimer = null;
      attempt?.abort();
    }, HIDDEN_GRACE_MS);
    return;
  }
  if (hiddenTimer) clearTimeout(hiddenTimer);
  hiddenTimer = null;
  // Back in front of somebody: do not make them sit out the rest of a backoff.
  wake?.();
}

function onOnline(): void {
  wake?.();
}

/**
 * Opens the stream for as long as the caller is mounted. Returns the release.
 *
 * COUNTED rather than a plain start/stop, because React mounts an effect twice in
 * development and a console can, briefly, have two shells alive across a navigation. A
 * boolean would let the first cleanup close the stream the second mount is relying on.
 */
export function startLive(): () => void {
  holders += 1;
  if (holders === 1) {
    session = new AbortController();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    void run(session.signal);
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders -= 1;
    if (holders > 0) return;

    session?.abort();
    session = null;
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
    if (hiddenTimer) clearTimeout(hiddenTimer);
    hiddenTimer = null;
    // The next session is somebody else's, or this person's after signing back in: it
    // starts with no history, so its first connection is not mistaken for a reconnect.
    everConnected = false;
  };
}

/**
 * Re-runs `reload` when the server says what this screen shows has changed.
 *
 * @param reload The same function the screen calls after its own mutations — almost
 *   always `useApi(...).reload`. It may be a new closure on every render; the latest one
 *   is the one called.
 * @param topics Which signals this screen cares about. Omitted means all of them, which
 *   is right for the shell's badges and wrong for nearly everything else: a notice to
 *   the whole company should not make somebody's attendance page re-read itself.
 *
 * A `resync` always reloads, whatever the topics — the stream was down, and "what
 * changed while it was" has no answer narrower than "possibly this".
 *
 * COALESCED. A signal that arrives while a reload is already scheduled adds nothing:
 * the reload has not read yet, so it will see whatever the signal was about. See
 * `reloadDelay` for the two waits.
 */
export function useLiveReload(reload: () => void, topics?: readonly LiveTopic[]): void {
  const latest = useRef(reload);
  useEffect(() => {
    latest.current = reload;
  });

  // Joined, so a caller may pass an array literal without re-subscribing every render.
  const wanted = topics?.join(',');

  useEffect(() => {
    const only = wanted === undefined ? null : new Set(wanted.split(','));
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastReload = 0;

    const listener: Listener = (signal) => {
      if (signal.type === 'change' && only && !only.has(signal.topic)) return;
      if (timer) return;

      timer = setTimeout(
        () => {
          timer = null;
          lastReload = Date.now();
          latest.current();
        },
        reloadDelay(signal.spreadMs, Date.now() - lastReload, Math.random),
      );
    };

    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (timer) clearTimeout(timer);
    };
  }, [wanted]);
}

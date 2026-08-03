'use client';

import { useEffect, useState } from 'react';
import { authedFetch } from '../../lib/useApi';

/**
 * §4.5 — the header sync pill.
 *
 *   green  Synced      orange  3 pending      red  Sync error
 *
 * Every state carries a WORD as well as a colour. Red and green are the pair roughly
 * 8% of men cannot distinguish, and "is my attendance saved?" is not a question to
 * answer with hue alone.
 */

interface SyncStatus {
  state: 'synced' | 'pending' | 'error';
  outboxDepth: number;
  failed: number;
  lastSuccessAt: string | null;
}

const STYLES = {
  synced: 'bg-present-soft/10 text-present',
  pending: 'bg-absent-soft/10 text-absent',
  error: 'bg-leave-soft/10 text-leave',
} as const;

/**
 * ONE POLL, however many pills are on screen.
 *
 * The shell renders a pill in the phone header and another in the desktop one. They
 * are different markup, not one element restyled, and `lg:hidden` is CSS — both mount,
 * both run their effects, so a per-component interval meant every console page asked
 * the server twice every thirty seconds, forever, for an answer that is identical.
 *
 * Subscribers share a single timer and a single request. The timer starts with the
 * first listener and is cleared with the last, so nothing keeps polling after the
 * console unmounts. `latest` is replayed to a new subscriber immediately, so a second
 * pill renders the known state instead of blinking through null.
 */
const listeners = new Set<(status: SyncStatus) => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let latest: SyncStatus | null = null;

async function pollOnce(): Promise<void> {
  try {
    latest = await authedFetch<SyncStatus>('/sync/status');
    for (const listener of listeners) listener(latest);
  } catch {
    // A failed poll is not itself a sync error — the pill keeps its last known state
    // rather than flashing red because one request was slow.
  }
}

function subscribe(listener: (status: SyncStatus) => void): () => void {
  listeners.add(listener);
  if (latest) listener(latest);

  if (timer === null) {
    void pollOnce();
    timer = setInterval(() => void pollOnce(), 30_000);
  }

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
      // Dropped too: on the next sign-in the first pill must show that session's
      // state, not the previous one's.
      latest = null;
    }
  };
}

export function SyncPill() {
  const [status, setStatus] = useState<SyncStatus | null>(latest);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => subscribe(setStatus), []);

  if (!status) return null;

  const label =
    status.state === 'synced'
      ? 'Synced'
      : status.state === 'error'
        ? 'Sync error'
        : `${status.outboxDepth} pending`;

  return (
    <div className="flex items-center gap-2">
      <span
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-label font-medium ${STYLES[status.state]}`}
        // Announced when it changes, so a backlog appearing is not sighted-only.
        role="status"
      >
        <span aria-hidden="true">●</span>
        {label}
      </span>

      {status.state !== 'synced' && (
        <button
          type="button"
          disabled={retrying}
          onClick={() => {
            setRetrying(true);
            void authedFetch('/sync/retry', { method: 'POST' })
              .catch(() => {})
              // Re-read straight away rather than leaving the old count on screen for
              // up to thirty seconds after the person asked for it to be cleared.
              .then(() => pollOnce())
              .finally(() => setRetrying(false));
          }}
          className="btn btn-ghost btn-on-fill btn-sm"
        >
          {retrying ? 'Retrying…' : 'Retry now'}
        </button>
      )}
    </div>
  );
}

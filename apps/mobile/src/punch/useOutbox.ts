import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { flush, outbox, queueOf } from './outbox';

/** This person's queued punches, kept current as they are sent. */
export function useOutbox(userId: string) {
  const { entries } = useSyncExternalStore(outbox.subscribe, outbox.getSnapshot);
  return useMemo(() => queueOf(entries, userId), [entries, userId]);
}

/**
 * Keeps sending queued punches while the app is open. Three triggers, as on the website
 * (punchOutbox.ts, startDraining): now, when the app comes back to the front (usually a
 * person arriving somewhere with signal), and every minute as the backstop. A minute
 * costs one request only when there is something to send.
 *
 * Nothing runs while the app is in the background. A punch made offline is sent the
 * next time the app is opened, well inside the 23 hours it can still be recorded.
 */
const FLUSH_EVERY_MS = 60_000;

export function useOutboxDrain(userId: string, pending: number) {
  useEffect(() => {
    if (pending === 0) return;
    void flush(userId);
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void flush(userId);
    }, FLUSH_EVERY_MS);
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') void flush(userId);
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [userId, pending > 0]);
}

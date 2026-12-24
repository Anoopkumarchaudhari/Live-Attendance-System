import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { keepQueueTask } from '../auto/registration';
import { onConnected } from '../wifi/currentWifi';
import { flush, outbox, queueOf } from './outbox';

/** This person's queued punches, kept current as they are sent. */
export function useOutbox(userId: string) {
  const { entries } = useSyncExternalStore(outbox.subscribe, outbox.getSnapshot);
  return useMemo(() => queueOf(entries, userId), [entries, userId]);
}

/**
 * Keeps sending queued punches while the app is open. Three triggers of the website's
 * (punchOutbox.ts, startDraining), and one more: now, the moment the phone is
 * connected again, when the app comes back to the front (usually a
 * person arriving somewhere with signal), and every minute as the backstop. A minute
 * costs one request only when there is something to send.
 *
 * With the app closed, QUEUE_TASK (registration.ts) does the sending, and it is switched
 * on here only while something is waiting.
 */
const FLUSH_EVERY_MS = 60_000;

export function useOutboxDrain(userId: string, pending: number) {
  useEffect(() => {
    // Read from the file, not `pending`: that is 0 until the file has loaded.
    void outbox
      .load()
      .then(() => keepQueueTask(queueOf(outbox.getSnapshot().entries, userId).pending.length > 0));
  }, [userId, pending > 0]);
  useEffect(() => {
    if (pending === 0) return;
    void flush(userId);
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void flush(userId);
    }, FLUSH_EVERY_MS);
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') void flush(userId);
    });
    const offConnected = onConnected(() => void flush(userId));
    return () => {
      offConnected();
      clearInterval(timer);
      subscription.remove();
    };
  }, [userId, pending > 0]);
}

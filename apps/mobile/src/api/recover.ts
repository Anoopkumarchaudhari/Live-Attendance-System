import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { onReconnected } from '../wifi/currentWifi';
import { NO_SERVER } from './errors';

const FIRST_MS = 3_000;
const LAST_MS = 30_000;

/**
 * After a failure: asks again by itself until stopped, so an error leaves the screen
 * without a tap. At once when the network returns or the app comes to the front, and
 * otherwise after 3 s, 6 s, 12 s, up to 30 s, for a server that was down. The random part
 * keeps a whole company's phones from asking in the same second.
 */
export function keepTrying(attempt: () => Promise<unknown>): () => void {
  let wait = FIRST_MS;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = () => {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(go, wait * (1 + Math.random() / 2));
    wait = Math.min(wait * 2, LAST_MS);
  };
  const go = () => {
    clearTimeout(timer);
    if (AppState.currentState !== 'active') return later();
    void attempt()
      .catch(() => undefined)
      .finally(later);
  };
  const now = () => {
    wait = FIRST_MS;
    go();
  };
  const offNetwork = onReconnected(now);
  const front = AppState.addEventListener('change', (next) => {
    if (next === 'active') now();
  });
  later();
  return () => {
    stopped = true;
    clearTimeout(timer);
    offNetwork();
    front.remove();
  };
}

/** A form's error text. "Could not reach the server" goes by itself when the network returns. */
export function useFormError() {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => (error === NO_SERVER ? onReconnected(() => setError(null)) : undefined), [error]);
  return [error, setError] as const;
}

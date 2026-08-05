'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiFetch } from './api';
import { useOptionalAlert } from '../components/ui/AlertDialog';

/**
 * Minimal data fetching for the console.
 *
 * The access token is a 15-minute JWT held in memory only — never localStorage,
 * which any injected script can read. It is lost on refresh by design, and the
 * httpOnly refresh cookie is what restores it.
 */

let accessToken: string | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

/**
 * The cookie `middleware.ts` reads to send a signed-in visitor past the landing page.
 *
 * DELETED HERE, and this is not belt-and-braces — it is what stops a loop. The API clears
 * it on every response that refuses a session, but the failures that matter most never
 * reach the API: an unreachable server, a dropped connection, a 502 from a proxy. Without
 * this, a browser holding a hint for a session that no longer works goes landing page →
 * console → "please sign in" → sign-in page → back to the console, with no way out.
 *
 * Writable from JavaScript on purpose; it carries no secret. The refresh token beside it
 * is httpOnly and untouchable, which is the whole reason this second cookie exists.
 */
export function forgetSessionHint(): void {
  document.cookie = 'la_session=; Max-Age=0; path=/; SameSite=Lax';
}

/** Exchanges the refresh cookie for an access token. Called once on console load. */
export async function restoreSession(): Promise<boolean> {
  try {
    const result = await apiFetch<{ accessToken: string }>('/auth/refresh', { method: 'POST' });
    accessToken = result.accessToken;
    return true;
  } catch {
    forgetSessionHint();
    return false;
  }
}

/**
 * A single retry on TOKEN_EXPIRED, then give up.
 *
 * A 15-minute token WILL expire mid-session, and without this every console page
 * silently empties at the quarter hour. Retrying more than once would loop forever
 * against a genuinely revoked session.
 */
export async function authedFetch<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  try {
    return await apiFetch<T>(path, { ...init, token: accessToken ?? undefined });
  } catch (err) {
    if (err instanceof ApiError && err.code === 'TOKEN_EXPIRED' && (await restoreSession())) {
      return apiFetch<T>(path, { ...init, token: accessToken ?? undefined });
    }
    throw err;
  }
}

export interface Query<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/**
 * @param options.silent Suppresses the error dialog for this query.
 *
 *   For a request whose failure is not news — a background poll, or an endpoint the
 *   screen already handles by rendering an empty state. A dialog that opens by itself
 *   every thirty seconds while somebody is reading the page is worse than the missing
 *   data it is reporting.
 */
export function useApi<T>(path: string | null, options?: { silent?: boolean }): Query<T> {
  const silent = options?.silent ?? false;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);

  /*
   * Optional, because useApi is used outside the consoles too. A page with no
   * provider keeps the inline `error` it always had; it does not fail to render.
   */
  const alert = useOptionalAlert();
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  /**
   * ONE DIALOG PER FAILURE STREAK.
   *
   * Several console screens re-fetch on a 30-second interval. Without this, a dropped
   * connection reopens the same dialog every thirty seconds for as long as it stays
   * dropped — and each reopen takes focus, so the person cannot finish reading it
   * before it is replaced by an identical copy. Reset on the next success, so a
   * failure that comes back after things recovered is news again.
   */
  const alerted = useRef(false);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;

    setLoading(true);
    authedFetch<T>(path)
      .then((result) => {
        // The guard matters: without it a slow response from a previous path
        // overwrites a newer one, and the page shows the wrong period's numbers.
        if (!cancelled) {
          setData(result);
          setError(null);
          alerted.current = false;
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : 'Could not load.');

        /*
         * TOKEN_EXPIRED is not reported.
         *
         * authedFetch already refreshes and retries once; reaching here means the
         * session is genuinely over, and the app's response to that is to send the
         * person to sign in. A modal saying "you are signed out" on top of a redirect
         * to the sign-in page is telling somebody what they are already looking at.
         */
        if (silent || alerted.current) return;
        if (err instanceof ApiError && err.code === 'TOKEN_EXPIRED') return;

        alerted.current = true;
        alert?.showError(err, {
          // An explicit retry re-arms the dialog: pressing "Try again" and being told
          // nothing at all is worse than being told it failed again.
          onRetry: () => {
            alerted.current = false;
            setNonce((n) => n + 1);
          },
        });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // `alert` is a memoised object from the provider and is stable for its lifetime;
    // including it would not change when this runs, and omitting it keeps the
    // dependency list saying what actually re-fetches.
  }, [path, nonce, silent, alert]);

  return { data, error, loading, reload };
}

/** Formats money the way the whole product does: Indian digit grouping, 2 dp. */
export function formatMoney(value: string | null): string {
  // NULL means "not configured" and renders as an em dash — never as zero (§5.5).
  if (value === null) return '—';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
  }).format(Number(value));
}

export function formatTime(iso: string | null, timezone: string): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: timezone,
  }).format(new Date(iso));
}

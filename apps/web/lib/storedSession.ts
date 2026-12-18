/**
 * THE SESSION, KEPT ACROSS A RELOAD — so the console paints at once instead of waiting.
 *
 * Without this every reload (and every launch of the installed app) showed a spinner
 * until /auth/refresh came back, because the access token lived in memory only. Now the
 * shell paints from the copy kept here and checks it with the server in the background.
 *
 * What is kept: the access token (a 15-minute JWT) and the /auth/me body. NOT the refresh
 * token — that stays in its httpOnly cookie, so a script that reads this gets at most a
 * token that stops working within fifteen minutes and cannot be renewed from here.
 *
 * Forgotten on sign-out, on every sign-in (a new person may be signing in on a shared
 * handset), and whenever the server refuses the session.
 */

const KEY = 'la.session';

/** A kept session older than this is not used — the server would refuse it anyway. */
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

export interface StoredSession<T> {
  token: string;
  me: T;
  savedAt: number;
}

/** The `exp` of a JWT in milliseconds, or null when the token cannot be read. */
export function jwtExpiryMs(token: string): number | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch {
    return null;
  }
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    // Safari private mode, or storage switched off: carry on without the shortcut.
    return null;
  }
}

export function readStoredSession<T>(now: number = Date.now()): StoredSession<T> | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredSession<T>>;
    if (
      typeof parsed.token !== 'string' ||
      typeof parsed.savedAt !== 'number' ||
      parsed.me === undefined ||
      parsed.me === null ||
      now - parsed.savedAt > MAX_AGE_MS
    ) {
      store.removeItem(KEY);
      return null;
    }
    return { token: parsed.token, me: parsed.me, savedAt: parsed.savedAt };
  } catch {
    return null;
  }
}

export function writeStoredSession(token: string, me: unknown, now: number = Date.now()): void {
  try {
    storage()?.setItem(KEY, JSON.stringify({ token, me, savedAt: now }));
  } catch {
    // Full or blocked storage costs the shortcut, nothing else.
  }
}

/** A renewed token for the session already kept — a no-op when none is kept. */
export function updateStoredToken(token: string, now: number = Date.now()): void {
  const kept = readStoredSession<unknown>(now);
  if (kept) writeStoredSession(token, kept.me, now);
}

export function forgetStoredSession(): void {
  try {
    storage()?.removeItem(KEY);
  } catch {
    // Nothing kept that could be read, either.
  }
}

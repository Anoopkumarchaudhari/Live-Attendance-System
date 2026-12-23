'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiFetch, isOfflineError } from './api';
import { createReadCache } from './readCache';
import {
  forgetStoredSession,
  jwtExpiryMs,
  readStoredSession,
  updateStoredToken,
  writeStoredSession,
} from './storedSession';
import { useOptionalAlert } from '../components/ui/AlertDialog';

/**
 * Minimal data fetching for the console.
 *
 * The access token is a 15-minute JWT. It is held in memory and ALSO kept in storage
 * beside the signed-in person's /auth/me body (see storedSession), so a reload paints the
 * console at once instead of waiting on /auth/refresh. The refresh token stays in its
 * httpOnly cookie: what storage holds expires within fifteen minutes and cannot be renewed
 * from JavaScript.
 */

let accessToken: string | null = null;
/** When `accessToken` stops working, in ms — 0 when there is none. */
let accessTokenExpiresAt = 0;

function holdToken(token: string | null): void {
  accessToken = token;
  accessTokenExpiresAt = token ? (jwtExpiryMs(token) ?? 0) : 0;
}

/** A token that will still be accepted for the next half minute. */
function hasFreshToken(now: number = Date.now()): boolean {
  return accessToken !== null && accessTokenExpiresAt - now > 30_000;
}

/**
 * For sign-in and sign-out. Either way the session kept in storage belongs to whoever was
 * here before, so it is forgotten — on a shared handset the next person must never be
 * painted the previous one's console, not even for the moment a check takes.
 */
export function setAccessToken(token: string | null): void {
  holdToken(token);
  forgetStoredSession();
}

/**
 * The kept session, picked back up on a reload: holds its token if it is still good and
 * returns the /auth/me body to paint from — or null when nothing is kept.
 *
 * The caller paints from it AND still runs `restoreSession`, which is what actually checks
 * the session with the server; a refused one is forgotten there and the shell signs out.
 * A token past its time is not held: requests made meanwhile wait for that restore
 * instead (see authedFetch).
 */
export function resumeSession<T>(): T | null {
  const kept = readStoredSession<T>();
  if (!kept) return null;
  const expiresAt = jwtExpiryMs(kept.token) ?? 0;
  if (!hasFreshToken() && expiresAt - Date.now() > 30_000) holdToken(kept.token);
  return kept.me;
}

/** Keeps the session for the next reload — called by the shells once /auth/me is in. */
export function rememberSession(me: unknown): void {
  if (accessToken) writeStoredSession(accessToken, me);
}

/**
 * The token, for the one caller that cannot go through `authedFetch`.
 *
 * `authedFetch` reads a response to its end and parses it; the live stream (lib/live.ts)
 * is a response that never ends, so it has to make its own request and needs this to
 * sign it. Reading the token out of this module puts it nowhere new — it is still only
 * in memory, and still sent only in an Authorization header.
 */
export function currentAccessToken(): string | null {
  return accessToken;
}

/**
 * WHO IS SIGNED IN — the user id, held beside the token and dropped with it.
 *
 * THIS IS NOT CONVENIENCE, IT IS THE GUARD ON THE PUNCH QUEUE. Queued punches outlive a
 * session by design: the whole point is that a punch survives until it can be delivered.
 * These are shared shop-floor handsets, so "still queued" and "somebody else is now signed
 * in on this phone" happen together routinely — and a drain that did not check would
 * deliver the morning shift's check-in under the afternoon shift's token, recording one
 * person's attendance against another's name. There is no worse bug this app could have.
 *
 * So every queued punch is stamped with the id that made it and only ever drained under
 * that same id. See punchOutbox.
 *
 * The id is not a secret and grants nothing — the access token is the credential, and the
 * server scopes every write to the token it was sent with regardless of what this says.
 */
let sessionUserId: string | null = null;

export function setSessionUserId(id: string | null): void {
  /*
   * A DIFFERENT PERSON MEANS NOTHING CACHED IS THEIRS. Sign-out reloads the page, which
   * empties memory anyway — but a session that EXPIRES sends the tab to the sign-in form
   * without a reload, and on a shared handset the next person to sign in there must not be
   * shown the previous one's screens, not even for the moment a revalidation takes.
   */
  if (id !== sessionUserId) forgetCachedReads();
  sessionUserId = id;
}

export function currentUserId(): string | null {
  return sessionUserId;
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

/**
 * The outcome of trying to pick a session back up.
 *
 * THREE STATES, NOT TWO, and the third one is the entire fix for staff being made to
 * sign in over and over. `offline` means we never got an answer — the session on the
 * server is very probably fine, and the right response is to say "no connection" and
 * offer to retry, NOT to tear the session down.
 */
export type SessionState = 'ok' | 'signed-out' | 'offline';

/**
 * Exchanges the refresh cookie for an access token. Called once on console load.
 *
 * THE HINT IS ONLY DROPPED ON A REAL REFUSAL. This used to call `forgetSessionHint()` on
 * every failure, and that was the single worst bug in the app for the people who actually
 * use it: an employee opening the app on a factory floor with no signal had the refresh
 * request fail on the network, the hint deleted, and the console flip to "please sign in"
 * — for a session the server had never revoked. They then had to type an email, a
 * password and a twelve-character company code, on a phone, to get back to something they
 * were never signed out of. Every dead spot cost them a full sign-in.
 *
 * The loop the old behaviour was defending against is real, and it is still defended
 * against — see `forgetSessionHint` above. But the fix for "a hint outliving its session"
 * is to drop it when the server SAYS the session is gone, which is exactly what this now
 * does. An unreachable server says nothing about the session, so it changes nothing.
 */
/**
 * ONE REFRESH IN FLIGHT AT A TIME.
 *
 * The access token lasts fifteen minutes, and everything on a console tab expires it at
 * the same moment: the Live poll, the sync pill, every `useApi` query, the event stream.
 * Each of them used to call this independently, so the quarter hour produced a burst of
 * identical POSTs to /auth/refresh — harmless today only because the refresh token is
 * not rotated, and still the hottest path on the server for no reason. Everybody who
 * asks while one is running is handed that one's answer.
 */
let restoring: Promise<SessionState> | null = null;

/**
 * The session payload the last restore brought back with it, if it was asked for — see
 * `takeRestoredMe`.
 */
let restoredMe: unknown = null;

/**
 * @param options.withMe Ask the refresh to carry the /auth/me body as well. The console
 *   shells pass it on load: the refresh already reads the person's row, so the separate
 *   /auth/me that followed it was a second round trip before anything could render. If a
 *   refresh is already in flight without it, this joins that one and the shell falls back
 *   to /auth/me — correct, just not faster.
 */
export function restoreSession(options?: { withMe?: boolean }): Promise<SessionState> {
  if (restoring) return restoring;
  const withMe = options?.withMe ?? false;
  restoring = (async (): Promise<SessionState> => {
    try {
      const result = await apiFetch<{ accessToken: string; me?: unknown }>('/auth/refresh', {
        method: 'POST',
        ...(withMe ? { body: { include: 'me' } } : {}),
      });
      holdToken(result.accessToken);
      updateStoredToken(result.accessToken);
      restoredMe = result.me ?? null;
      return 'ok';
    } catch (err) {
      if (isOfflineError(err)) return 'offline';
      forgetSessionHint();
      forgetStoredSession();
      return 'signed-out';
    } finally {
      restoring = null;
    }
  })();
  return restoring;
}

/**
 * The /auth/me body that came back with the last `restoreSession({ withMe: true })`, handed
 * over ONCE and then forgotten — or null when there was none (not asked for, or a server
 * that does not send it), in which case the caller asks /auth/me itself.
 *
 * Read-once so a later screen cannot pick up a session payload from a restore long past:
 * it is a shortcut for the load that asked for it, not a cache.
 */
export function takeRestoredMe<T>(): T | null {
  const me = restoredMe as T | null;
  restoredMe = null;
  return me;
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
  // A restore already on its way is about to hand over the token this request needs —
  // wait for it rather than send a stale one and pay for a second round trip. It never
  // rejects: it settles on a SessionState.
  if (restoring && !hasFreshToken()) await restoring;
  try {
    return await apiFetch<T>(path, { ...init, token: accessToken ?? undefined });
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.code === 'TOKEN_EXPIRED' &&
      (await restoreSession()) === 'ok'
    ) {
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
 * A read-through cache and an in-flight register, in front of every useApi GET.
 *
 * TWO DIFFERENT WASTES, and they need different fixes.
 *
 *   DUPLICATES. `/owner/rules` is read by the Rules screen and the Live screen, and
 *   `/me/rules` by Live and the employee Rules screen. Mount two components in the
 *   same tick and the old code opened two identical requests, each with its own token
 *   refresh path. `inFlight` makes the second one join the first.
 *
 *   NAVIGATION. Moving Live -> Payroll -> Live refetched everything on the way back, so
 *   the screen a person had just been looking at came up empty and filled in a second
 *   later. Ten seconds of cache turns that into an instant render.
 *
 * TEN SECONDS, and the number is doing real work. Long enough to cover a navigation
 * and a double mount (React 18 StrictMode mounts effects twice in development); short
 * enough that nothing a person is watching can be meaningfully behind. The screens
 * that must never be stale do not rely on it at all: `reload()` EVICTS before it
 * refetches, so a punch, a save, or the Live table's thirty-second poll always reaches
 * the network.
 *
 * Deliberately not a full cache library. There is no focus tracking and no cross-tab
 * sync — those need an invalidation story this app does not have, and a wrong answer
 * about attendance is worse than a slow one. The one form of revalidation it does have
 * (the stale tier below) only ever paints an old answer WHILE a new one is fetched.
 *
 * IT IS, HOWEVER, BOUNDED — and it was not. A plain Map with a timestamp on each entry
 * is not a cache, it is a leak with an expiry date on the values: nothing sweeps, and an
 * entry is dropped only when THAT SAME PATH is read again after its ten seconds. The
 * paths here carry a date range, so almost none are. See lib/lru.ts for the measurement.
 */
const CACHE_TTL_MS = 10_000;

/**
 * How many bodies may be held at once.
 *
 * Sized against what this cache is FOR: covering a navigation and a double mount, which
 * involves a few paths, not hundreds. Sixty leaves every screen in both consoles warm at
 * the same time and still throws away a month of abandoned date ranges.
 */
const CACHE_MAX_ENTRIES = 60;

const inFlight = new Map<string, Promise<unknown>>();

/**
 * THE LAST ANSWER, kept after it stops being fresh — shown while the new one loads.
 *
 * Ten seconds covers a quick back-and-forth, but most navigation is slower than that: an
 * owner reads Attendance for a minute, opens Payroll, comes back, and the screen they just
 * left came up as a skeleton and filled in a second later. Every time, on every screen.
 *
 * So past the fresh window a screen paints the copy it showed last and refetches in the
 * background (stale-while-revalidate): `loading` stays true until the new answer lands, and
 * it replaces the old one in place. It is never served INSTEAD of a fetch — only beside one.
 *
 * WHAT KEEPS IT HONEST:
 *   - `invalidate` and `reload` drop it too, so after a save or a punch nothing shows the
 *     pre-change copy, not even briefly.
 *   - A screen whose stale state could cause a wrong action opts out (`allowStale: false`)
 *     — the punch card is the one that matters: an old "Not started" under a live CHECK IN
 *     button is exactly how somebody punches twice.
 *   - It is emptied whenever the signed-in user changes — see setSessionUserId.
 *   - Ten minutes, bounded like the fresh cache. Older than that and a skeleton is the more
 *     truthful thing to show.
 */
const STALE_TTL_MS = 10 * 60_000;

/** Both tiers — see lib/readCache.ts for the rules that keep the stale one safe. */
const reads = createReadCache({
  max: CACHE_MAX_ENTRIES,
  freshMs: CACHE_TTL_MS,
  staleMs: STALE_TTL_MS,
});

/** Undefined when there is nothing fresh — distinct from a cached `null` body. */
function readCache<T>(path: string): T | undefined {
  return reads.fresh<T>(path);
}

/** The last answer for this path within the stale window, fresh or not. */
function readStale<T>(path: string): T | undefined {
  return reads.stale<T>(path);
}

/** Drops every cached read — for a change of user. In-flight requests are left to land. */
function forgetCachedReads(): void {
  reads.clear();
}

/**
 * Drops a path's cached body.
 *
 * Exported because a mutation elsewhere can invalidate a read this module has no way
 * to connect it to — saving the rules changes what `/me/rules` will say to every
 * employee screen, and the saving component only knows to reload its own query.
 */
export function invalidate(path: string): void {
  reads.invalidate(path);
}

/**
 * Stores an answer under a path that was not the one fetched, when the caller knows the
 * two are the same answer — a screen that asked for "the default period" and is about to
 * re-ask for that period by its dates. Saves the duplicate round trip.
 */
export function primeCache(path: string, value: unknown): void {
  reads.set(path, value);
}

function cachedFetch<T>(path: string): Promise<T> {
  const existing = inFlight.get(path);
  if (existing) return existing as Promise<T>;

  // The user this read belongs to. If somebody else is signed in by the time it lands, the
  // answer is still handed to whoever asked, but it is not cached for the next person.
  const owner = sessionUserId;
  const request = authedFetch<T>(path)
    .then((result) => {
      if (sessionUserId === owner) reads.set(path, result);
      return result;
    })
    .finally(() => {
      // Failures are NOT cached — only the in-flight entry is cleared. A dropped
      // connection must not pin an error for ten seconds; the next mount retries.
      inFlight.delete(path);
    });

  inFlight.set(path, request);
  return request;
}

/**
 * @param options.silent Suppresses the error dialog for this query.
 *
 *   For a request whose failure is not news — a background poll, or an endpoint the
 *   screen already handles by rendering an empty state. A dialog that opens by itself
 *   every thirty seconds while somebody is reading the page is worse than the missing
 *   data it is reporting.
 */
export function useApi<T>(
  path: string | null,
  options?: {
    silent?: boolean;
    /**
     * Whether an expired answer may be painted while the fresh one loads. Default true.
     *
     * False for a screen where a moment of the old state could lead somebody into the wrong
     * action — the punch card above all. Those keep the skeleton until the server answers.
     */
    allowStale?: boolean;
  },
): Query<T> {
  const silent = options?.silent ?? false;
  const allowStale = options?.allowStale ?? true;
  /*
   * Seeded from the cache on the FIRST render, not on the effect that follows it.
   * Otherwise every cached screen still renders once with `loading: true, data: null` —
   * and since the common shape is `if (loading && !data) return <p>Loading…</p>`, the
   * spinner appears for one frame and the layout jumps when it goes. Reading here means
   * a warm screen paints its content immediately.
   *
   * `path === null` keeps its old meaning: a query that has not been asked for yet is
   * loading, not empty.
   */
  const [data, setData] = useState<T | null>(() => {
    if (!path) return null;
    const fresh = readCache<T>(path);
    if (fresh !== undefined) return fresh;
    // Past the fresh window: the last answer, painted now and replaced when the refetch
    // below lands. `loading` stays true meanwhile — see `stale`.
    return allowStale ? (readStale<T>(path) ?? null) : null;
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(() =>
    path ? readCache<T>(path) === undefined : true,
  );
  const [nonce, setNonce] = useState(0);

  /*
   * Optional, because useApi is used outside the consoles too. A page with no
   * provider keeps the inline `error` it always had; it does not fail to render.
   */
  const alert = useOptionalAlert();

  /**
   * EVICTS, then re-runs. Both halves are needed.
   *
   * `reload` is what every screen calls after it changes something — a punch, a rules
   * save, the Live table's poll. Bumping the nonce alone would re-run the effect and
   * find its own ten-second-old entry still sitting in the cache, so the refresh would
   * return exactly the data the caller is trying to replace.
   */
  const reload = useCallback(() => {
    if (path) invalidate(path);
    setNonce((n) => n + 1);
  }, [path]);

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

    /*
     * A fresh entry renders SYNCHRONOUSLY, with no loading state at all. That is the
     * whole point of the cache: coming back to a screen shows what it showed a moment
     * ago instead of a spinner and a reflow. `reload` has already evicted by the time
     * it runs, so this can never satisfy an explicit refresh.
     */
    const hit = readCache<T>(path);
    if (hit !== undefined) {
      setData(hit);
      setError(null);
      setLoading(false);
      alerted.current = false;
      return;
    }

    // Nothing fresh: paint the last answer, if there is one, while this refetches. Covers a
    // path change within a mounted screen too — the previous period's numbers are replaced
    // by this period's last-known ones rather than left showing under the new heading.
    const old = allowStale ? readStale<T>(path) : undefined;
    if (old !== undefined) setData(old);

    setLoading(true);
    cachedFetch<T>(path)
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

        /*
         * TOKEN_EXPIRED is not reported.
         *
         * authedFetch already refreshes and retries once; reaching here means the
         * session is genuinely over, and the app's response to that is to send the
         * person to sign in. A modal saying "you are signed out" on top of a redirect
         * to the sign-in page is telling somebody what they are already looking at.
         */
        const unreportable =
          silent || (err instanceof ApiError && err.code === 'TOKEN_EXPIRED');

        /**
         * EXACTLY ONE OF THE TWO REPORTS A FAILURE — the dialog, or `error`.
         *
         * Both used to. A screen that failed to load showed a modal saying "something
         * went wrong" on top of a red banner saying the same sentence, and dismissing
         * the modal revealed the banner still sitting there, which reads as a second,
         * separate problem rather than the one already read and closed.
         *
         * So when the dialog is going to open, `error` stays null and the dialog IS the
         * report. When it is not — a `silent` query whose failure must never interrupt,
         * a page with no provider, or the repeat-suppressed second failure in a streak —
         * the inline message is the only channel left and has to be there.
         *
         * That last case is what makes this safe rather than merely quieter: a screen
         * that keeps failing stops raising modals and ends up with a plain banner and a
         * usable page, instead of a dialog that reopens every time it is closed.
         */
        const willAlert = !unreportable && !alerted.current && alert !== null;
        setError(
          willAlert ? null : err instanceof ApiError ? err.message : 'Could not load.',
        );

        if (!willAlert) return;

        alerted.current = true;
        alert.showError(err, {
          // An explicit retry re-arms the dialog: pressing "Try again" and being told
          // nothing at all is worse than being told it failed again.
          onRetry: () => {
            alerted.current = false;
            setNonce((n) => n + 1);
          },
          /**
           * CLOSING REFETCHES TOO, because the screen behind this dialog has nothing on
           * it. Leaving it blank asks somebody to work out for themselves that the page
           * needs reloading, and the most common reason a load fails is a moment of bad
           * connectivity that has already passed by the time the dialog is read.
           *
           * `alerted` is deliberately NOT re-armed here, which is the difference between
           * this and Try again. If the refetch fails as well, the failure lands on the
           * branch above: no dialog, an inline banner, and a screen the person can leave
           * by their own route. Re-arming would reopen the dialog on every close and
           * leave them nothing to press that gets rid of it.
           */
          onDismiss: () => setNonce((n) => n + 1),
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
  }, [path, nonce, silent, alert, allowStale]);

  return { data, error, loading, reload };
}

/**
 * BUILT ONCE, NOT PER CALL.
 *
 * Constructing an `Intl` formatter is one of the most expensive things in the standard
 * library — it resolves a locale and builds a pattern — and formatting through an
 * existing one is cheap. These two are called once per CELL: a payroll register or an
 * attendance month renders hundreds of them per paint, and each was building a fresh
 * formatter, using it once and throwing it away. Hoisting is the entire fix.
 *
 * The money formatter is a module constant because its options never vary. Times vary
 * by company timezone, so they are memoised per zone — one entry in practice, since a
 * session belongs to one company, but keyed properly so a screen that ever shows two
 * does not thrash a single slot.
 */
const TIME_BY_ZONE = new Map<string, Intl.DateTimeFormat>();

function timeFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = TIME_BY_ZONE.get(timezone);
  if (!formatter) {
    /*
     * 12-HOUR WITH AM/PM, and en-US to get it.
     *
     * These columns are read by staff, not by operators: "16:15" is a subtraction
     * before it is a time, and the people most likely to get it wrong are the ones
     * checking whether they were marked late. en-US rather than en-IN because en-IN
     * renders the suffix lower-case ("4:15 pm") in some ICU builds and upper-case in
     * others, and the columns are `.tnum` — a suffix that changes width between Node
     * versions is a column that stops aligning.
     *
     * `hour: '2-digit'` keeps 09:05 AM the same width as 12:14 PM, which is the whole
     * reason these sit in tabular figures.
     */
    formatter = new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZone: timezone,
    });
    TIME_BY_ZONE.set(timezone, formatter);
  }
  return formatter;
}

/** Formats money the way the whole product does: Indian digit grouping, 2 dp. */
// Lives in lib/money so node-tested helpers can print an amount without loading this
// module (and, through it, the environment check). Re-exported so screens keep
// importing it from here.
export { formatMoney } from './money';

export function formatTime(iso: string | null, timezone: string): string {
  if (!iso) return '—';
  return timeFormatter(timezone).format(new Date(iso));
}

"use client";

/**
 * The last answer the server gave, kept so a screen still works without one.
 *
 * THIS EXISTS FOR EXACTLY ONE PROBLEM, and it is a sharp one. The punch card decides
 * whether an arrival is LATE from `/me/rules` — the company's half-day cutoff and its
 * timezone. With no network that read fails, `halfDayAfter` arrives as null, and the card
 * treats "I do not know" as "not late". Online that is harmless, because the server is the
 * backstop: it answers 428 LATE_REASON_REQUIRED and the card opens the sheet and retries.
 *
 * OFFLINE THERE IS NO BACKSTOP AND NOBODY TO ASK. The punch is queued without a reason,
 * and the 428 arrives hours later during a drain, with the person long gone — so a late
 * check-in made in a dead spot would be recorded nowhere and reported as a permanent
 * failure. The same read also carries the geofence the card draws and whether a face is
 * required, both of which the offline path needs for the same reason.
 *
 * DELIBERATELY NOT A GENERAL CACHE. `useApi` already has one — ten seconds, in memory, for
 * navigation — and the note on it is emphatic that a wrong answer about attendance is
 * worse than a slow one. Nothing here weakens that: this is only ever read when the live
 * read FAILED, and only for values whose stale version is better than nothing at all.
 * Never for attendance itself, which is a record rather than a setting.
 *
 * CLEARED ON SIGN-OUT (see SignOutButton). These are shared shop-floor handsets, and one
 * company's office coordinates left behind for the next person's employer would put their
 * geofence in the wrong place.
 */

const PREFIX = "la.lastKnown.";

export function remember(key: string, value: unknown): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Private mode, or a full quota. A cache that cannot be written is a cache that is
    // not there, which is the state everything here already tolerates.
  }
}

export function recall<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/** Everything this module owns. Called on the way out — see the note above. */
export function forgetAll(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(PREFIX)) localStorage.removeItem(key);
    }
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}

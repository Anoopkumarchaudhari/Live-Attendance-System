import { LRUCache } from 'lru-cache';
import { localBus, type CacheBus } from './cacheBus.js';

/**
 * WHAT EVERY AUTHENTICATED REQUEST USED TO ASK THE DATABASE TWICE.
 *
 * Each request re-read the company's status and the person's status, so that switching
 * either off broke the session at the very next request. That cost two queries on every
 * request in the product, the punch included — at 100,000 employees, the bulk of the
 * database's work was answering "is this account still on?" with "yes".
 *
 * Now an answer is trusted for ACCOUNT_STATUS_FRESH_MS. What keeps that safe:
 *
 *   - Switching an account off THROUGH THE APP is still immediate. The company route
 *     evicts the company row (`invalidateCompany`), the employee route evicts the person
 *     (`invalidateAccount`), on every instance via the cache bus. Only a change made
 *     straight in the database waits out the window.
 *   - Only 'approved' is trusted. A pending, rejected or switched-off person is re-read
 *     every time, so an approval lands at once and nothing negative is ever cached.
 *   - The 60-second outage fallback is unchanged: during a database outage the last
 *     answer is served, so a punch can still reach the outbox.
 *
 * Per server instance and keyed by company (invariant 10), like the other caches.
 */
export const ACCOUNT_STATUS_FRESH_MS = 30_000;

export interface UserStatusEntry {
  status: string;
  role: string;
  /** When the database said so, in ms. */
  at: number;
}

export interface AccountStatusCache {
  /** Companies whose status was read from the database within the window, and when. */
  companyCheckedAt: LRUCache<string, number>;
  /**
   * Last-known status per `${companyId}:${userId}`. Kept for 60 s so it can also serve
   * as the outage fallback; trusted without a query only for the first 30.
   */
  users: LRUCache<string, UserStatusEntry>;
}

export function createAccountStatusCache(): AccountStatusCache {
  return {
    companyCheckedAt: new LRUCache<string, number>({ max: 10_000, ttl: ACCOUNT_STATUS_FRESH_MS }),
    users: new LRUCache<string, UserStatusEntry>({ max: 200_000, ttl: 60_000 }),
  };
}

export function userKey(companyId: string, userId: string): string {
  return `${companyId}:${userId}`;
}

/**
 * True when the company's status was read from the database within the window. Timed by
 * the clock rather than by the LRU's own TTL alone, so the window is one rule in one place.
 */
export function companyCheckedRecently(
  cache: AccountStatusCache,
  companyId: string,
  now: number = Date.now(),
): boolean {
  const at = cache.companyCheckedAt.get(companyId);
  return at !== undefined && now - at < ACCOUNT_STATUS_FRESH_MS;
}

/** True when `entry` lets the request skip the database. */
export function isTrustedApproval(
  entry: UserStatusEntry | undefined,
  now: number = Date.now(),
): boolean {
  return !!entry && entry.status === 'approved' && now - entry.at < ACCOUNT_STATUS_FRESH_MS;
}

/** This instance only — what the cache bus applies when another instance announces it. */
export function forgetAccount(cache: AccountStatusCache, companyId: string, userId: string): void {
  cache.users.delete(userKey(companyId, userId));
}

/**
 * After a route has COMMITTED a status change for this person: forget it here and tell
 * every other instance. Never throws, for the reason `invalidateCompany` gives — the
 * write already stands.
 */
export function invalidateAccount(
  cache: AccountStatusCache,
  companyId: string,
  userId: string,
  bus: CacheBus = localBus,
): void {
  forgetAccount(cache, companyId, userId);
  try {
    bus.publish({ kind: 'user', companyId, userId });
  } catch {
    // The other instances fall back to the 30-second window.
  }
}

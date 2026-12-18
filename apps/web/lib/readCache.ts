import { createLru } from './lru';

/**
 * The two-tier cache in front of every `useApi` GET — see lib/useApi.ts for why each tier
 * exists. Kept apart from the hook so the rules that make it safe can be tested on their own:
 *
 *   FRESH  — served INSTEAD of a request, for a short window (a navigation, a double mount).
 *   STALE  — never served instead of a request, only painted BESIDE one while it loads, for
 *            a longer window. A screen revisited after a minute shows its last answer at once
 *            and replaces it when the refetch lands.
 *
 * `invalidate` drops BOTH. That is the property that matters: after a save, a punch or an
 * explicit reload, nothing may paint the pre-change copy, not even for the moment a
 * revalidation takes.
 */
export interface ReadCache {
  /** The answer if it is still fresh enough to skip the request. */
  fresh<T>(path: string): T | undefined;
  /** The last answer within the stale window, fresh or not — for painting while refetching. */
  stale<T>(path: string): T | undefined;
  set(path: string, value: unknown): void;
  /** This path's answer is wrong now: drop it from both tiers. */
  invalidate(path: string): void;
  /** Everything is wrong now — a different person is signed in. */
  clear(): void;
}

export function createReadCache(options: {
  max: number;
  freshMs: number;
  staleMs: number;
  now?: () => number;
}): ReadCache {
  const { max, freshMs, staleMs, now } = options;
  const fresh = createLru<unknown>({ max, ttl: freshMs, ...(now ? { now } : {}) });
  const stale = createLru<unknown>({ max, ttl: staleMs, ...(now ? { now } : {}) });

  return {
    fresh: <T,>(path: string) => fresh.get(path) as T | undefined,
    stale: <T,>(path: string) => stale.get(path) as T | undefined,
    set(path, value) {
      fresh.set(path, value);
      stale.set(path, value);
    },
    invalidate(path) {
      fresh.delete(path);
      stale.delete(path);
    },
    clear() {
      fresh.clear();
      stale.clear();
    },
  };
}

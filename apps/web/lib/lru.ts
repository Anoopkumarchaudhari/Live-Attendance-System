/**
 * A bounded, TTL'd cache — the browser-side counterpart to the `lru-cache` the API
 * uses for companies and rules.
 *
 * WHY NOT THE LIBRARY. This runs in the bundle every phone downloads, and what is
 * needed of it is get, set, delete and an eviction rule. `lru-cache` is an excellent
 * package and most of it is machinery this has no use for — size calculation, disposal
 * hooks, stale-while-revalidate, fetch coalescing (useApi has its own, keyed on the
 * in-flight promise). The whole of the behaviour wanted is below.
 *
 * WHY IT EXISTS AT ALL — the bug it replaces. `useApi` held a plain Map with a
 * timestamp on each entry, and nothing swept it. An entry was dropped only when THAT
 * SAME KEY was read again after its TTL, and the keys carry a date range
 * (`/owner/attendance?from=…&to=…`), so almost none are read twice. Every range an
 * owner tried minted a key that was never asked for again and never went.
 *
 * Measured against the shape this app produces — a month of from/to combinations at
 * ~120 attendance rows each — that left 784 dead entries holding about 19 MB, none of
 * it reachable by the expiry. On a phone left open on a shop floor all day the tab grows
 * until the browser kills it, which reads as "the app crashed", never as a cache.
 *
 * INSERTION ORDER IS THE RECENCY ORDER. A JS Map iterates in insertion order, and `set`
 * on a key that already exists does NOT move it — so recency has to be expressed by
 * deleting and re-inserting, which is what `touch` does on every hit. The first key the
 * iterator yields is then the least recently used, and it is the one evicted.
 */

export interface Lru<T> {
  /** The value, or undefined when absent OR past its TTL. A hit makes it recent. */
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  delete(key: string): void;
  /** Live entry count, expired ones included until something evicts them. */
  readonly size: number;
  clear(): void;
}

export function createLru<T>(options: {
  /** Hard ceiling on entries. The bound this whole module exists to provide. */
  max: number;
  /** How long a value may be served, in milliseconds. */
  ttl: number;
  /** Injectable so tests can move time without waiting for it. */
  now?: () => number;
}): Lru<T> {
  const { max, ttl } = options;
  const now = options.now ?? (() => Date.now());
  const entries = new Map<string, { at: number; value: T }>();

  const touch = (key: string, entry: { at: number; value: T }): void => {
    entries.delete(key);
    entries.set(key, entry);
  };

  return {
    get(key) {
      const hit = entries.get(key);
      if (!hit) return undefined;

      if (now() - hit.at > ttl) {
        entries.delete(key);
        return undefined;
      }

      /*
       * A READ IS WHAT MAKES AN ENTRY RECENT, and without this the eviction below is
       * first-in-first-out rather than least-recently-used — it would throw out the
       * screen somebody is sitting on in favour of a range they abandoned a minute ago,
       * which is the opposite of what a cache is for.
       */
      touch(key, hit);
      return hit.value;
    },

    set(key, value) {
      touch(key, { at: now(), value });

      /*
       * A `while`, not an `if`. One eviction per write is enough while `max` is fixed,
       * but a later edit lowering it would leave a bigger map already live and a single
       * eviction would never catch up with it.
       */
      while (entries.size > max) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },

    delete(key) {
      entries.delete(key);
    },

    get size() {
      return entries.size;
    },

    clear() {
      entries.clear();
    },
  };
}

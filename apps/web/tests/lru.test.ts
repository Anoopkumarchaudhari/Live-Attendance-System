import { describe, expect, it } from 'vitest';
import { createLru } from '../lib/lru';

/**
 * The bound is the whole point, so the bound is what these pin.
 *
 * `useApi` previously held a plain Map with a timestamp per entry and nothing that
 * swept it: an entry went only when THAT SAME KEY was read again after its TTL. The
 * keys carry a date range, so almost none are read twice — every custom range an owner
 * tried minted a key that was never asked for again and never left. The failure is
 * invisible until a phone that has been open all day is killed by the browser, which
 * nobody attributes to a cache.
 */

/** Time under the test's control, so a TTL can pass without the test waiting for it. */
function clock(start = 1_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe('createLru', () => {
  it('never grows past its bound, however many keys it is given', () => {
    const cache = createLru<string>({ max: 60, ttl: 10_000 });

    // The shape that produced the leak: an owner working through a month of from/to
    // combinations, none of which is ever requested a second time.
    for (let from = 1; from <= 28; from++) {
      for (let to = from; to <= 28; to++) {
        cache.set(`/owner/attendance?from=2026-08-${from}&to=2026-08-${to}`, 'body');
      }
    }

    expect(cache.size).toBe(60);
  });

  it('evicts the least recently USED, not the oldest written', () => {
    const cache = createLru<string>({ max: 3, ttl: 10_000 });
    cache.set('a', '1');
    cache.set('b', '2');
    cache.set('c', '3');

    // Reading 'a' makes it recent. Without that, this is FIFO and would drop the screen
    // somebody is actually sitting on in favour of a range they abandoned.
    expect(cache.get('a')).toBe('1');

    cache.set('d', '4');

    expect(cache.get('a'), 'read most recently, so it survives').toBe('1');
    expect(cache.get('b'), 'untouched the longest, so it goes').toBeUndefined();
    expect(cache.get('c')).toBe('3');
    expect(cache.get('d')).toBe('4');
  });

  it('still expires by time, which is what keeps answers fresh', () => {
    const time = clock();
    const cache = createLru<string>({ max: 10, ttl: 10_000, now: time.now });

    cache.set('/me/rules', 'body');
    time.advance(9_999);
    expect(cache.get('/me/rules')).toBe('body');

    time.advance(2);
    expect(cache.get('/me/rules')).toBeUndefined();
  });

  /**
   * A hit refreshes recency, NOT the timestamp. Otherwise a screen polling every few
   * seconds would hold its entry alive indefinitely and never see a change — which is
   * the opposite of the ten-second promise.
   */
  it('does not let a read extend a value past its TTL', () => {
    const time = clock();
    const cache = createLru<string>({ max: 10, ttl: 10_000, now: time.now });

    cache.set('/owner/dashboard', 'body');
    for (let i = 0; i < 4; i++) {
      time.advance(3_000);
      cache.get('/owner/dashboard');
    }

    // 12s of reads at 3s intervals: it must be gone, not kept warm by being asked for.
    expect(cache.get('/owner/dashboard')).toBeUndefined();
  });

  it('distinguishes a cached null body from a miss', () => {
    const cache = createLru<unknown>({ max: 10, ttl: 10_000 });
    cache.set('/me/status', null);

    expect(cache.get('/me/status')).toBeNull();
    expect(cache.get('/nothing-here')).toBeUndefined();
  });

  it('drops a key on demand, which is what a mutation needs', () => {
    const cache = createLru<string>({ max: 10, ttl: 10_000 });
    cache.set('/owner/rules', 'before');
    cache.delete('/owner/rules');
    expect(cache.get('/owner/rules')).toBeUndefined();
  });

  it('re-setting a key replaces it rather than adding a second entry', () => {
    const cache = createLru<string>({ max: 10, ttl: 10_000 });
    cache.set('/me/rules', 'before');
    cache.set('/me/rules', 'after');

    expect(cache.size).toBe(1);
    expect(cache.get('/me/rules')).toBe('after');
  });
});

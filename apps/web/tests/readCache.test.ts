import { describe, expect, it } from 'vitest';
import { createReadCache } from '../lib/readCache';

function clocked() {
  let t = 1_000_000;
  const cache = createReadCache({ max: 10, freshMs: 10_000, staleMs: 600_000, now: () => t });
  return { cache, advance: (ms: number) => (t += ms) };
}

describe('the useApi read cache', () => {
  it('serves an answer as fresh inside the short window', () => {
    const { cache, advance } = clocked();
    cache.set('/owner/rules', { a: 1 });
    advance(9_000);
    expect(cache.fresh('/owner/rules')).toEqual({ a: 1 });
    expect(cache.stale('/owner/rules')).toEqual({ a: 1 });
  });

  it('stops serving it as fresh after ten seconds, but keeps it to paint while refetching', () => {
    const { cache, advance } = clocked();
    cache.set('/owner/rules', { a: 1 });
    advance(60_000);
    // A request must go out...
    expect(cache.fresh('/owner/rules')).toBeUndefined();
    // ...and the last answer is there to show meanwhile.
    expect(cache.stale('/owner/rules')).toEqual({ a: 1 });
  });

  it('forgets the stale copy too after ten minutes', () => {
    const { cache, advance } = clocked();
    cache.set('/owner/rules', { a: 1 });
    advance(600_001);
    expect(cache.stale('/owner/rules')).toBeUndefined();
  });

  it('drops BOTH tiers on invalidate, so nothing paints the pre-save copy', () => {
    const { cache } = clocked();
    cache.set('/owner/rules', { a: 1 });
    cache.invalidate('/owner/rules');
    expect(cache.fresh('/owner/rules')).toBeUndefined();
    expect(cache.stale('/owner/rules')).toBeUndefined();
  });

  it('drops everything on clear — a different person signed in', () => {
    const { cache } = clocked();
    cache.set('/me/attendance', { mine: true });
    cache.set('/me/rules', { mine: true });
    cache.clear();
    expect(cache.stale('/me/attendance')).toBeUndefined();
    expect(cache.stale('/me/rules')).toBeUndefined();
  });

  it('keeps a cached null distinct from a miss', () => {
    const { cache } = clocked();
    cache.set('/me/face', null);
    expect(cache.fresh('/me/face')).toBeNull();
    expect(cache.fresh('/me/other')).toBeUndefined();
  });
});

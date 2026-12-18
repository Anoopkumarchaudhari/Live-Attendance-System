import { describe, expect, it, vi } from 'vitest';
import { localBus, parseEvent, redisOptionsFrom } from '../src/services/cacheBus.js';
import { createRulesCache, invalidateRules } from '../src/services/rules.service.js';
import type { CacheBus, CacheEvent } from '../src/services/cacheBus.js';

/**
 * The cross-instance eviction channel.
 *
 * WHAT IS ACTUALLY AT RISK. With two API processes, an owner's rules change evicts the
 * cache on the instance that took the PATCH and nowhere else — so the other instance
 * derives real attendance against superseded cutoffs until a five-minute TTL expires.
 * That window is somebody's pay, and nothing about it looks broken while it happens.
 *
 * These are the parts that can be tested without a Redis: the local half of the contract
 * (evict first, announce second), the URL parsing that decides whether we speak over a
 * unix socket at all, and the parser that reads a message another process wrote.
 */

describe('redisOptionsFrom', () => {
  it('turns a unix URL into the path ioredis wants', () => {
    // ioredis does not parse `redis+unix://` itself — it wants { path }. Handling it here
    // is what lets the env hold one URL-shaped value for both transports.
    expect(redisOptionsFrom('redis+unix:///var/run/redis/redis-server.sock')).toEqual({
      path: '/var/run/redis/redis-server.sock',
    });
    expect(redisOptionsFrom('unix:///tmp/redis.sock')).toEqual({ path: '/tmp/redis.sock' });
  });

  it('passes a TCP URL through untouched', () => {
    expect(redisOptionsFrom('redis://127.0.0.1:6379')).toEqual({
      url: 'redis://127.0.0.1:6379',
    });
    expect(redisOptionsFrom('rediss://cache.example.com:6380')).toEqual({
      url: 'rediss://cache.example.com:6380',
    });
  });
});

describe('parseEvent', () => {
  it('reads a well-formed message', () => {
    expect(parseEvent('{"kind":"rules","companyId":"abc"}')).toEqual({
      kind: 'rules',
      companyId: 'abc',
    });
    expect(parseEvent('{"kind":"user","companyId":"abc","userId":"u1"}')).toEqual({
      kind: 'user',
      companyId: 'abc',
      userId: 'u1',
    });
  });

  it('refuses anything else rather than throwing', () => {
    /*
     * THIS RUNS OUTSIDE A REQUEST. The subscriber callback has no error boundary, so a
     * throw here is an unhandled rejection in the API process rather than a 500 somebody
     * sees — and the payload arrived over a network from another process.
     */
    for (const bad of [
      'not json',
      'null',
      '[]',
      '{"kind":"rules"}',
      '{"companyId":"abc"}',
      '{"kind":"everything","companyId":"abc"}',
      '{"kind":"rules","companyId":""}',
      '{"kind":"rules","companyId":42}',
      '{"kind":"user","companyId":"abc"}',
      '{"kind":"user","companyId":"abc","userId":""}',
      '{"kind":"user","companyId":"","userId":"u1"}',
    ]) {
      expect(parseEvent(bad), bad).toBeNull();
    }
  });
});

describe('invalidate, with and without other instances', () => {
  it('evicts locally before it announces, so this instance is never the one left stale', () => {
    const cache = createRulesCache();
    const order: string[] = [];
    cache.set('company-1', { minFullDayMinutes: 480 } as never);

    const bus: CacheBus = {
      publish() {
        // Read back INSIDE the publish: if the announcement happened first, this would
        // still see the old entry and the local eviction would be the racy one.
        order.push(cache.has('company-1') ? 'still-cached' : 'evicted');
      },
      async close() {},
    };

    invalidateRules(cache, 'company-1', bus);
    expect(order).toEqual(['evicted']);
  });

  it('announces the company that changed, so other instances drop the right entry', () => {
    const cache = createRulesCache();
    const sent: CacheEvent[] = [];
    invalidateRules(cache, 'company-7', { publish: (e) => sent.push(e), close: async () => {} });
    expect(sent).toEqual([{ kind: 'rules', companyId: 'company-7' }]);
  });

  it('works with no bus at all, which is the single-instance deployment', () => {
    // `localBus` is a real implementation rather than a test stub: every existing call
    // site passes nothing, and one process has nobody to tell.
    const cache = createRulesCache();
    cache.set('company-1', { minFullDayMinutes: 480 } as never);
    expect(() => invalidateRules(cache, 'company-1')).not.toThrow();
    expect(cache.has('company-1')).toBe(false);
    expect(() => localBus.publish({ kind: 'rules', companyId: 'x' })).not.toThrow();
  });

  it('does not let a broken bus fail the write that triggered it', () => {
    /*
     * Every caller is a route that has ALREADY COMMITTED a change. A throw here would
     * turn a successful save into a 500 the owner reads as "it did not save" — and they
     * would then do it again. Losing the announcement costs the other instances their
     * freshness until a TTL expires, which is where this deployment was before Redis.
     */
    const cache = createRulesCache();
    cache.set('company-1', { minFullDayMinutes: 480 } as never);
    const exploding: CacheBus = {
      publish: vi.fn(() => {
        throw new Error('redis is down');
      }),
      close: async () => {},
    };
    expect(() => invalidateRules(cache, 'company-1', exploding)).not.toThrow();
    expect(exploding.publish).toHaveBeenCalledOnce();
    expect(cache.has('company-1')).toBe(false);
  });
});

import Redis from 'ioredis';
import type { FastifyBaseLogger } from 'fastify';

/**
 * Telling the OTHER API instances that something they have cached is stale.
 *
 * WHY THIS EXISTS AT ALL. Both hot caches in this process — `companyCache` and
 * `rulesCache` — hold entries for five minutes and are evicted explicitly when an owner
 * changes something. With one API process that is complete: the process that took the
 * write is the process holding the cache. With two, it is not. An owner PATCHes the rules
 * on instance A, A evicts its own copy, and instance B keeps serving the previous cutoffs
 * and the previous full-day minutes for up to five minutes — deriving real attendance
 * against rules the owner has already changed, with nothing anywhere saying so.
 *
 * A five-minute window of wrong derivation is not a cache-warmth problem, it is somebody's
 * pay. So an eviction has to reach every instance, and the only thing every instance can
 * hear is a channel outside all of them.
 *
 * WHAT IT DELIBERATELY IS NOT: a shared cache. Nothing is READ from Redis here. Each
 * process keeps its own LRU and its own copy, and this carries one short message saying
 * "drop what you have for this company". That keeps two properties the caches were built
 * for and a Redis-backed read-through would lose: the rules cache serves STALE entries on
 * purpose when PostgreSQL is unreachable (`allowStale`, so a punch still derives during an
 * outage — invariant 3), and no request ever waits on a network hop to Redis to answer.
 *
 * It also means a Redis outage degrades to exactly today's behaviour rather than breaking
 * anything: evictions stop crossing between instances, and each cache falls back to its
 * five-minute TTL. Publishing never throws and never blocks the write that triggered it.
 */

/** What one instance tells the others to drop. All are keyed by company (invariant 10). */
export type CacheEvent =
  | { kind: 'rules'; companyId: string }
  | { kind: 'company'; companyId: string }
  /** One person's account status changed — see accountStatus.service. */
  | { kind: 'user'; companyId: string; userId: string };

export interface CacheBus {
  /**
   * Fire-and-forget. The local eviction has already happened by the time this is called,
   * so a failure here costs the OTHER instances their freshness, never this one's
   * correctness — which is why it neither returns a promise nor throws.
   */
  publish(event: CacheEvent): void;
  close(): Promise<void>;
}

/**
 * The single-instance bus: there is nobody to tell.
 *
 * Not a stub for tests — this is the production implementation whenever REDIS_URL is
 * unset, which is the supported single-process deployment. Making "no Redis" a real
 * object rather than a null check keeps every call site free of `bus?.publish(...)`.
 */
export const localBus: CacheBus = {
  publish() {},
  async close() {},
};

/** The channel name. Namespaced so a shared Redis cannot collide with another app. */
const CHANNEL = 'liveattendance:cache';

/**
 * Turns the configured URL into ioredis options.
 *
 * A UNIX SOCKET IS THE EXPECTED FORM on a single box, and ioredis does not parse
 * `redis+unix://` itself — it wants `{ path }`. Handling it here is what lets the env
 * hold one URL-shaped value for both transports instead of two half-used keys.
 */
export function redisOptionsFrom(url: string): { path: string } | { url: string } {
  const path = /^(?:redis\+unix|unix):\/\/(.+)$/.exec(url)?.[1];
  return path ? { path } : { url };
}

function connect(url: string, role: string, log: FastifyBaseLogger): Redis {
  const target = redisOptionsFrom(url);
  const client =
    'path' in target ? new Redis({ path: target.path, ...BASE }) : new Redis(target.url, BASE);

  /*
   * ioredis emits 'error' on every reconnection attempt, and an unhandled 'error' on an
   * EventEmitter throws — which would take the API down because a cache hint could not be
   * delivered. Logged at warn and swallowed: this is a best-effort channel.
   */
  client.on('error', (err) => log.warn({ err, role }, 'redis connection problem'));
  return client;
}

/**
 * `maxRetriesPerRequest: null` and `enableOfflineQueue` matter together.
 *
 * The default queues commands while disconnected and then FAILS them after 20 retries,
 * which turns a Redis blip into rejected promises inside request handlers. Here the
 * commands are cache hints and rate-limit reads: none of them is worth failing a punch
 * over. Retrying forever with the offline queue on means a blip delays a hint rather than
 * erroring, and the rate limiter's own failure mode (below) covers the rest.
 */
const BASE = {
  maxRetriesPerRequest: null,
  enableOfflineQueue: true,
  lazyConnect: false,
  connectTimeout: 5_000,
};

export interface RedisBus {
  bus: CacheBus;
  /** Shared with the rate limiter, which needs a COMMAND connection of its own kind. */
  client: Redis;
}

/**
 * Two connections, because Redis says so: a client in subscriber mode may not issue
 * ordinary commands, so publishing and subscribing cannot share one socket.
 *
 * @param onEvent Applied on EVERY instance including the one that published — evicting an
 *   entry that is already gone is a no-op, and the alternative (tagging messages with a
 *   process id and filtering) is more moving parts than the work it saves.
 */
export function createRedisBus(
  url: string,
  log: FastifyBaseLogger,
  onEvent: (event: CacheEvent) => void,
): RedisBus {
  const client = connect(url, 'commands', log);
  const subscriber = connect(url, 'subscriber', log);

  void subscriber.subscribe(CHANNEL).catch((err: unknown) => {
    log.error({ err }, 'could not subscribe to the cache channel; evictions will not cross instances');
  });

  subscriber.on('message', (channel, payload) => {
    if (channel !== CHANNEL) return;
    const event = parseEvent(payload);
    // A malformed message is dropped rather than thrown: this handler runs outside any
    // request, so a throw here has no error boundary and would be an unhandled rejection.
    if (event) onEvent(event);
  });

  return {
    client,
    bus: {
      publish(event) {
        void client.publish(CHANNEL, JSON.stringify(event)).catch((err: unknown) => {
          log.warn({ err, event }, 'could not announce a cache eviction to other instances');
        });
      },
      async close() {
        await Promise.allSettled([subscriber.quit(), client.quit()]);
      },
    },
  };
}

/** Defensive: this payload arrived over a network from another process. */
export function parseEvent(payload: string): CacheEvent | null {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { kind, companyId, userId } = parsed as {
      kind?: unknown;
      companyId?: unknown;
      userId?: unknown;
    };
    if (typeof companyId !== 'string' || companyId.length === 0) return null;
    if (kind === 'user') {
      if (typeof userId !== 'string' || userId.length === 0) return null;
      return { kind, companyId, userId };
    }
    if (kind !== 'rules' && kind !== 'company') return null;
    return { kind, companyId };
  } catch {
    return null;
  }
}

import fp from 'fastify-plugin';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/**
 * Rate limiting.
 *
 * THE RULE THAT MATTERS (§11, §12.2): IP-keyed limits belong ONLY on unauthenticated
 * routes — login, OTP, join. Everything authenticated is keyed per user.
 *
 * A factory has its whole workforce behind one NAT. An IP-keyed limit on the punch
 * endpoint throttles the eleventh person to arrive at 09:00 and everyone after them,
 * which looks to the customer like the product simply not working during the only
 * fifteen minutes of the day it has to work. Phase 6 adds the per-user punch limiter;
 * this file exists to keep the IP-keyed ones contained to the routes where the caller
 * has no identity yet.
 *
 * The store is in-process. That is correct for the single-VPS deployment in §11 —
 * one API process, one counter. A second API instance would need a shared store, and
 * that is the moment to add one, not before.
 */

async function plugin(fastify: FastifyInstance): Promise<void> {
  await fastify.register(rateLimit, {
    /**
     * ON BY DEFAULT, keyed per user — because the alternative was 66 authenticated
     * routes with no ceiling at all, several of which run multi-month aggregations.
     * With PG_POOL_MAX at 20 and a 10-second statement timeout, one signed-in account
     * looping an expensive report can hold every connection in the pool, and every
     * other tenant waits behind it.
     *
     * Per-route `config.rateLimit` still wins, which is what keeps the tight limits
     * below (and the punch limiter) exactly as they were. This is the floor under the
     * routes nobody remembered to give one.
     *
     * DELIBERATELY GENEROUS. It is a runaway-loop backstop, not a quota: 240/minute is
     * far above any console session and far below what it takes to starve the pool.
     * The statement timeout remains the real defence against a single slow query.
     */
    global: true,
    max: 240,
    timeWindow: 60_000,
    keyGenerator: (req: FastifyRequest) => req.tenant?.userId ?? `ip:${req.ip}`,

    /**
     * 'preHandler', NOT the default 'onRequest' — and without this every per-user
     * limiter in this file is a per-IP one wearing the wrong name.
     *
     * `req.tenant` is populated by the auth preHandler. On 'onRequest' the limiter runs
     * BEFORE that, so `byUser` found no tenant and silently took its `ip:` fallback:
     * the punch limiter, written specifically so a factory behind one NAT is not
     * throttled at 09:00, was keyed by exactly the address it was built to ignore. The
     * fallback hid it — the limits still worked, just on the wrong key.
     *
     * The plugin PUSHES its handler onto a route's existing preHandler array
     * (addRouteRateHook), so ordering is right by construction: `requireApproved` runs,
     * then the limiter reads the tenant it established.
     *
     * The cost is that a rejected request has had its body parsed and its auth resolved
     * before being turned away. Worth it: the routes where cheap early rejection matters
     * most are the unauthenticated ones, and those are IP-keyed either way.
     */
    hook: 'preHandler',
    // Uniform error shape: the envelope is the same as every other error, and the
    // message says what to do next rather than scolding.
    errorResponseBuilder: (_req, context) => ({
      statusCode: 429,
      error: {
        code: 'RATE_LIMITED',
        message: `Too many attempts. Try again in ${Math.ceil(context.ttl / 1000)} seconds.`,
      },
    }),
  });
}

export const rateLimitPlugin = fp(plugin, { name: 'rate-limit', fastify: '5.x' });

/** Keyed by IP. Only ever applied to routes where the caller has no identity yet. */
export const byIp = (max: number, windowMs: number) => ({
  max,
  timeWindow: windowMs,
  keyGenerator: (req: FastifyRequest) => req.ip,
});

/**
 * Keyed by the authenticated user, falling back to IP only if somehow unauthenticated
 * — which should be impossible on a route that uses this, and would be a bug worth
 * limiting rather than letting through.
 */
export const byUser = (max: number, windowMs: number) => ({
  max,
  timeWindow: windowMs,
  keyGenerator: (req: FastifyRequest) => req.tenant?.userId ?? `ip:${req.ip}`,
});

/** §11: the join endpoint is 5 per IP per hour, to blunt company-code enumeration. */
export const JOIN_LIMIT = byIp(5, 60 * 60 * 1000);

/** Login and OTP issuance. The OTP service enforces its own per-email limits too. */
export const LOGIN_LIMIT = byIp(10, 15 * 60 * 1000);
export const OTP_LIMIT = byIp(10, 15 * 60 * 1000);

/** Signup is heavier (argon2 + a provisioning transaction), so it is tighter. */
export const SIGNUP_LIMIT = byIp(5, 60 * 60 * 1000);

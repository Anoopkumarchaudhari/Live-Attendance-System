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
    global: false,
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

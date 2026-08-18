import fp from 'fastify-plugin';
import { LRUCache } from 'lru-cache';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { AppError } from './errorHandler.plugin.js';
import { TokenError, verifyAccessToken } from '../services/token.service.js';
import {
  loadCompany,
  localDateFor,
  type CompanyCache,
  type CompanyContext,
} from '../services/company.service.js';

/**
 * Turns a verified bearer token into req.tenant.
 *
 * INVARIANT 2: tenant context comes only from a verified JWT. Never from a header, a
 * query parameter, or an unverified token. Everything req.tenant carries is either a
 * signed claim or read from the database using one.
 */

declare module 'fastify' {
  interface FastifyRequest {
    company?: CompanyContext;
  }
  interface FastifyInstance {
    requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<void>;
    requireOwner(req: FastifyRequest, reply: FastifyReply): Promise<void>;
    requireApproved(req: FastifyRequest, reply: FastifyReply): Promise<void>;
  }
}

interface Options {
  pool: Pool;
  companyCache: CompanyCache;
  jwtSecret: string;
}

async function plugin(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { pool, companyCache, jwtSecret } = opts;

  /**
   * Last-known user status, keyed by `${companyId}:${userId}` — per-user, never a
   * singleton, for the same reason the company cache is (invariant 10).
   *
   * Exists only so authenticated requests survive a database outage. requireApproved
   * reads `users` on every call, so without this the offline outbox is unreachable:
   * the request that would queue a punch fails before it gets there.
   *
   * A short TTL keeps approval latency low when the database is healthy, which is
   * the case that matters — approvals do not happen during outages.
   */
  const userStatusCache = new LRUCache<string, { status: string; role: string }>({
    max: 5_000,
    ttl: 60_000,
  });

  async function requireAuth(req: FastifyRequest): Promise<void> {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
    }

    let claims;
    try {
      claims = verifyAccessToken(jwtSecret, header.slice('Bearer '.length));
    } catch (e) {
      if (e instanceof TokenError && e.reason === 'expired') {
        // Distinguished from 'invalid' on purpose: the client refreshes on this
        // code, and treating an ordinary 15-minute expiry as a hard failure would
        // sign everyone out every quarter hour.
        throw new AppError(401, 'TOKEN_EXPIRED', 'Your session expired. Signing you back in.');
      }
      throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
    }

    // skipCache: a deactivated company must break its sessions at the NEXT request
    // (Phase 10 DoD). A cached status would keep it alive for up to the cache TTL,
    // which is exactly the window the control exists to close.
    //
    // onStale is the offline path: if PostgreSQL is unreachable, loadCompany serves
    // the cached row rather than throwing, so authenticated requests keep working and
    // punches can still reach the outbox. See the comment in company.service.ts for
    // why that trade is the right way round.
    const company = await loadCompany(pool, companyCache, claims.companyId, {
      skipCache: true,
      onStale: (err) =>
        req.log.warn(
          { err, companyId: claims.companyId },
          'serving cached company status; database unreachable',
        ),
    });
    if (!company || company.status !== 'active') {
      throw new AppError(
        403,
        'COMPANY_INACTIVE',
        'This company account is not active. Contact your administrator.',
      );
    }

    req.company = company;
    req.tenant = {
      companyId: claims.companyId,
      userId: claims.sub,
      role: claims.role,
      // The company's local date, not the server's. Every RLS policy that compares
      // against a day reads this.
      today: localDateFor(company.timezone),
      ...(claims.permissions ? { permissions: claims.permissions } : {}),
    };
  }

  /**
   * WHICH CONSOLE AREA A REQUEST BELONGS TO — `/owner/attendance/x/evidence` ->
   * 'attendance'.
   *
   * The permission list is deliberately the URL segment (see DELEGATE_AREAS), so this
   * is a lookup rather than a table of mappings that could drift from the routes. A
   * path with no second segment, or one nobody has named, returns null and is refused:
   * an area the list has never heard of is not one anybody has been granted.
   */
  function areaOf(url: string): string | null {
    // Query string off first, then the leading /api prefix the app is mounted under.
    const path = (url.split('?')[0] ?? '').replace(/^\/api/, '');
    const match = /^\/owner\/([^/]+)/.exec(path);
    return match?.[1] ?? null;
  }

  /**
   * §3.5 step 4: a pending employee reaches nothing but their own status page, and
   * that must be enforced server-side rather than by hiding routes in the UI.
   *
   * Status is read live rather than carried in the token, so an approval takes effect
   * on the employee's next request instead of after their access token expires.
   */
  async function requireApproved(req: FastifyRequest): Promise<void> {
    // Chained rather than assumed: these are also used individually as preHandlers,
    // so requireApproved cannot rely on requireAuth having already run.
    if (!req.tenant) await requireAuth(req);

    const tenant = req.tenant;
    if (!tenant) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');

    /**
     * A DELEGATE HAS NO ROW IN `users`, deliberately — see 0019. Their equivalent of
     * "approved" is `delegates.is_active`, and it is read live for exactly the reason
     * the user status is: an owner who disables an account expects that to bite on the
     * next request, not whenever a fifteen-minute token happens to expire.
     *
     * Read under `withCompany`, whose 'system' context the `owner_or_system` policy
     * admits. There is no owner in the picture at this point — the caller IS the
     * delegate — so an owner-gated read would refuse the very check being made.
     */
    /**
     * A DELEGATE HAS NO STAFF CONSOLE.
     *
     * `requireApproved` guards every /me/ route, and a delegate has no row in `users` —
     * so "their own attendance" is a question with no answer. Before this those routes
     * returned a cheerful 200 with an empty list, which reads as "you have no
     * attendance recorded" rather than "this is not your console".
     *
     * `requireOwner` does NOT reach this branch: it checks a delegate itself, with
     * `assertDelegateActive` below, precisely so the owner console can admit them while
     * the staff console never does.
     */
    if (tenant.role === 'viewer') {
      throw new AppError(
        403,
        'OWNER_CONSOLE_ONLY',
        'This account can only use the owner console.',
      );
    }

    const cacheKey = `${tenant.companyId}:${tenant.userId}`;

    let status: string | null;
    try {
      status = await fastify.withTenant(tenant, async (client) => {
        const { rows } = await client.query<{ status: string }>(
          `SELECT status FROM users WHERE id = $1`,
          [tenant.userId],
        );
        return rows[0]?.status ?? null;
      });
      if (status) userStatusCache.set(cacheKey, { status, role: tenant.role });
    } catch (err) {
      // Database unreachable. Fall back to what this user was last known to be, so
      // an approved employee can still punch into the outbox during an outage.
      const cached = userStatusCache.get(cacheKey);
      if (!cached) {
        // Never seen this session succeed, so there is nothing to fall back on.
        // Failing closed is correct: authorising an unknown user because the
        // database is down would be a hole, not a graceful degradation.
        throw new AppError(
          503,
          'DATABASE_UNAVAILABLE',
          'We cannot reach our systems right now. Try again in a moment.',
        );
      }
      req.log.warn({ err, userId: tenant.userId }, 'serving cached user status; database unreachable');
      status = cached.status;
    }

    if (status === 'pending') {
      throw new AppError(
        403,
        'APPROVAL_PENDING',
        'Your request to join is still awaiting approval from the company owner.',
      );
    }
    if (status !== 'approved') {
      throw new AppError(403, 'ACCOUNT_NOT_ACTIVE', 'This account is no longer active.');
    }
  }

  /**
   * The owner console, and the one place a delegate is let into it.
   *
   * EVERY /owner ROUTE GOES THROUGH HERE, which is why the check lives here rather than
   * being spread across forty route definitions as a second argument somebody will
   * forget on the forty-first. Two rules, both narrow:
   *
   *   1. A delegate may only READ. Any method other than GET is refused outright — not
   *      "refused unless permitted", refused. They have no write permission to grant.
   *   2. A delegate may only read an area on their list. An unrecognised path is
   *      refused too: a screen nobody has named cannot have been granted.
   *
   * Neither of these is the last line of defence. `app_is_owner()` is false for them at
   * every write policy in the schema, and their transaction is opened READ ONLY, so a
   * mistake here is caught twice more by PostgreSQL. That is deliberate — this function
   * is the one a future edit is most likely to get wrong.
   */
  /**
   * Is this delegate account still switched on?
   *
   * Read LIVE on every request, for the same reason a user's status is: an owner who
   * turns an account off expects that to bite on the next request, not whenever a
   * fifteen-minute token happens to lapse. Which screens they may see travels in the
   * token instead — see the login — because changing scope is not an emergency and
   * disabling an account is.
   *
   * Under `withCompany`, whose 'system' context the `owner_or_system` policy on
   * delegates admits. There is no owner in the picture here: the caller IS the delegate,
   * so an owner-gated read would refuse the very check being made.
   */
  async function assertDelegateActive(tenant: {
    companyId: string;
    userId: string;
  }): Promise<void> {
    const active = await fastify.withCompany(tenant.companyId, async (client) => {
      const { rows } = await client.query<{ is_active: boolean }>(
        `SELECT is_active FROM delegates WHERE id = $1`,
        [tenant.userId],
      );
      return rows[0]?.is_active ?? false;
    });

    if (!active) {
      throw new AppError(
        403,
        'ACCOUNT_NOT_ACTIVE',
        'This account has been turned off. Ask the company owner about it.',
      );
    }
  }

  async function requireOwner(req: FastifyRequest): Promise<void> {
    /*
     * A delegate is resolved and checked HERE rather than through requireApproved,
     * which refuses them outright — the staff console is not theirs. Auth still has to
     * have run, so requireAuth is called directly when it has not.
     */
    if (!req.tenant) await requireAuth(req);

    if (req.tenant?.role === 'viewer') {
      await assertDelegateActive(req.tenant);
    } else {
      await requireApproved(req);
    }
    const tenant = req.tenant;

    if (tenant?.role === 'owner') return;

    if (tenant?.role === 'viewer') {
      if (req.method !== 'GET') {
        throw new AppError(
          403,
          'READ_ONLY_ACCOUNT',
          'This account can view but not change anything. Ask the owner to make this change.',
        );
      }

      /*
       * A bare membership test is enough, and deliberately so.
       *
       * It looks like it should also check the area against DELEGATE_AREAS — `permissions`
       * and `profile` are real /owner/ screens that are not grantable, so a permission list
       * naming one would match a real destination. It cannot happen, and not merely because
       * the write routes validate: `AccessTokenClaims` parses this claim as
       * `z.array(DelegateArea)`, so a token carrying an ungrantable area FAILS VERIFICATION
       * and the session is refused outright at requireAuth. A tampered `delegates.permissions`
       * column therefore produces an account that cannot sign in at all, which is a safer
       * failure than the one a second check here would produce.
       *
       * Left as one test on purpose. A redundant copy of the shared list here is the
       * "second, weaker copy" 0019 warns about, and it would go stale quietly.
       */
      const area = areaOf(req.url);
      if (!area || !tenant.permissions?.includes(area)) {
        throw new AppError(
          403,
          'NOT_PERMITTED',
          'This account has not been given access to that screen.',
        );
      }
      return;
    }

    throw new AppError(403, 'OWNER_ONLY', 'Only the company owner can do that.');
  }

  // Fastify passes (request, reply) to a preHandler; these guards only ever need the
  // request. The wrappers keep the internal signatures honest instead of threading a
  // reply nothing uses.
  fastify.decorate('requireAuth', async (req: FastifyRequest, _reply: FastifyReply) => {
    await requireAuth(req);
  });
  fastify.decorate('requireApproved', async (req: FastifyRequest, _reply: FastifyReply) => {
    await requireApproved(req);
  });
  fastify.decorate('requireOwner', async (req: FastifyRequest, _reply: FastifyReply) => {
    await requireOwner(req);
  });
}

export const authPlugin = fp(plugin, {
  name: 'auth',
  fastify: '5.x',
  dependencies: ['tenant-context'],
});

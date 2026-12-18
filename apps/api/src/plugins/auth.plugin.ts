import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { AppError } from './errorHandler.plugin.js';
import { TokenError, verifyAccessToken } from '../services/token.service.js';
import { decideDelegate, knownAreas } from '../services/delegateAccess.service.js';
import type { TenantContext } from './tenantContext.plugin.js';
import {
  loadCompany,
  localDateFor,
  type CompanyCache,
  type CompanyContext,
} from '../services/company.service.js';
import {
  companyCheckedRecently,
  isTrustedApproval,
  userKey,
  type AccountStatusCache,
} from '../services/accountStatus.service.js';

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
  /** Created by the server so the cache bus can evict it — see accountStatus.service. */
  accountStatus: AccountStatusCache;
  jwtSecret: string;
}

async function plugin(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { pool, companyCache, accountStatus, jwtSecret } = opts;

  /**
   * Last-known user status, keyed by `${companyId}:${userId}` — per-user, never a
   * singleton, for the same reason the company cache is (invariant 10).
   *
   * Two jobs. A fresh 'approved' answer is trusted for thirty seconds, so the hot path
   * does not ask the database on every request (see accountStatus.service for why that
   * stays safe). And during a database outage the last answer is served, so the offline
   * outbox stays reachable: the request that would queue a punch must not fail first.
   */
  const userStatusCache = accountStatus.users;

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

    // Read live unless it was read live in the last thirty seconds. Switching a company
    // off through the app evicts its cached row (invalidateCompany, on every instance),
    // so that still breaks its sessions at the NEXT request (Phase 10 DoD); only a change
    // made straight in the database waits out the window. See accountStatus.service.
    //
    // onStale is the offline path: if PostgreSQL is unreachable, loadCompany serves
    // the cached row rather than throwing, so authenticated requests keep working and
    // punches can still reach the outbox. See the comment in company.service.ts for
    // why that trade is the right way round.
    const checkedRecently = companyCheckedRecently(accountStatus, claims.companyId);
    const company = await loadCompany(pool, companyCache, claims.companyId, {
      skipCache: !checkedRecently,
      onStale: (err) =>
        req.log.warn(
          { err, companyId: claims.companyId },
          'serving cached company status; database unreachable',
        ),
    });
    if (!checkedRecently && company?.status === 'active') {
      accountStatus.companyCheckedAt.set(claims.companyId, Date.now());
    }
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
   * §3.5 step 4: a pending employee reaches nothing but their own status page, and
   * that must be enforced server-side rather than by hiding routes in the UI.
   *
   * Status is read live rather than carried in the token, so an approval takes effect
   * on the employee's next request instead of after their access token expires. Only an
   * 'approved' answer is reused, and only for thirty seconds — see accountStatus.service.
   */
  async function requireApproved(req: FastifyRequest): Promise<void> {
    // Chained rather than assumed: these are also used individually as preHandlers,
    // so requireApproved cannot rely on requireAuth having already run.
    if (!req.tenant) await requireAuth(req);

    const tenant = req.tenant;
    if (!tenant) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');

    /**
     * A DELEGATE HAS NO STAFF CONSOLE.
     *
     * `requireApproved` guards every /me/ route, and a delegate has no row in `users` —
     * so "their own attendance" is a question with no answer. Before this those routes
     * returned a cheerful 200 with an empty list, which reads as "you have no
     * attendance recorded" rather than "this is not your console".
     *
     * `requireOwner` does NOT reach this branch: it checks a delegate itself, with
     * `admitDelegate` below, precisely so the owner console can admit them while the
     * staff console never does.
     */
    if (tenant.role === 'viewer') {
      throw new AppError(
        403,
        'OWNER_CONSOLE_ONLY',
        'This account can only use the owner console.',
      );
    }

    const cacheKey = userKey(tenant.companyId, tenant.userId);
    if (isTrustedApproval(userStatusCache.get(cacheKey))) return;

    let status: string | null;
    try {
      status = await fastify.withTenant(tenant, async (client) => {
        const { rows } = await client.query<{ status: string }>(
          `SELECT status FROM users WHERE id = $1`,
          [tenant.userId],
        );
        return rows[0]?.status ?? null;
      });
      if (status) userStatusCache.set(cacheKey, { status, role: tenant.role, at: Date.now() });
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
   * forget on the forty-first. For a delegate, three rules:
   *
   *   1. The route must be one some screen of theirs uses — looked up route by route in
   *      DELEGATE_ROUTES, never guessed from the URL. An unlisted route is owner-only.
   *   2. A GET needs that screen on their VIEW list. It runs as 'viewer': no owner-gated
   *      policy is satisfied and the transaction is READ ONLY, so a mistake in rule 1 is
   *      caught twice more by PostgreSQL.
   *   3. Anything else needs the screen on their CHANGE list. It then runs with the
   *      owner's authority, and the audit trail names the delegate.
   *
   * The permission lists are read from the delegate's row on THIS request — the same
   * read that checks the account is still switched on — so taking a permission away
   * bites on their very next request. This function is the one a future edit is most
   * likely to get wrong; delegates.test.ts attacks it from every side.
   */
  async function requireOwner(req: FastifyRequest): Promise<void> {
    /*
     * A delegate is resolved and checked HERE rather than through requireApproved,
     * which refuses them outright — the staff console is not theirs. Auth still has to
     * have run, so requireAuth is called directly when it has not.
     */
    if (!req.tenant) await requireAuth(req);

    if (req.tenant?.role === 'viewer') {
      await admitDelegate(req, req.tenant);
      return;
    }

    await requireApproved(req);
    if (req.tenant?.role === 'owner') return;

    throw new AppError(403, 'OWNER_ONLY', 'Only the company owner can do that.');
  }

  /**
   * Is this delegate account still switched on, and what may it do right now?
   *
   * Read LIVE on every request: an owner who turns an account off, or takes a screen
   * away, expects that to bite on the next request, not whenever a fifteen-minute token
   * happens to lapse.
   *
   * Under `withCompany`, whose 'system' context the `owner_or_system` policy on
   * delegates admits. There is no owner in the picture here: the caller IS the delegate,
   * so an owner-gated read would refuse the very check being made. The owner's user id
   * comes from owner_directory (one row per company, 0004) in the same round trip — it
   * is what a change runs as, should this request be one.
   */
  async function loadDelegate(tenant: TenantContext) {
    const row = await fastify.withCompany(tenant.companyId, async (client) => {
      const { rows } = await client.query<{
        name: string;
        is_active: boolean;
        permissions: string[];
        write_permissions: string[];
        owner_id: string | null;
      }>(
        `SELECT d.name, d.is_active, d.permissions, d.write_permissions,
                (SELECT o.user_id FROM owner_directory o
                  WHERE o.company_id = d.company_id) AS owner_id
           FROM delegates d
          WHERE d.id = $1`,
        [tenant.userId],
      );
      return rows[0] ?? null;
    });

    if (!row?.is_active) {
      throw new AppError(
        403,
        'ACCOUNT_NOT_ACTIVE',
        'This account has been turned off. Ask the company owner about it.',
      );
    }

    /*
     * ONLY AREAS THAT EXIST, and that is not decoration now. The column is not validated
     * against an enum (0019), and the token used to be what filtered it — a token naming
     * an ungrantable area failed verification. The lists no longer come from the token,
     * so the same filter is applied here: `permissions` or `profile` written into the
     * column by hand grants nothing.
     */
    return {
      name: row.name,
      permissions: knownAreas(row.permissions),
      writePermissions: knownAreas(row.write_permissions),
      ownerId: row.owner_id,
    };
  }

  async function admitDelegate(req: FastifyRequest, tenant: TenantContext): Promise<void> {
    const delegate = await loadDelegate(tenant);
    const decision = decideDelegate(req.method, req.routeOptions.url, req.params, delegate);

    if (!decision.allowed) {
      throw decision.code === 'READ_ONLY_ACCOUNT'
        ? new AppError(
            403,
            'READ_ONLY_ACCOUNT',
            'This account can view this screen but not change it. Ask the owner to give ' +
              'you change access to it on their Permissions screen.',
          )
        : new AppError(
            403,
            'NOT_PERMITTED',
            'This account has not been given access to that screen.',
          );
    }

    if (!decision.change) {
      // A read: stays 'viewer', READ ONLY, with the lists as they stand right now.
      req.tenant = { ...tenant, permissions: delegate.permissions };
      return;
    }

    if (!delegate.ownerId) {
      // A company with no owner on record has nobody whose authority a change could run
      // under. Not reachable through the product; refused rather than guessed at.
      throw new AppError(403, 'NOT_PERMITTED', 'This change can only be made by the owner.');
    }

    /*
     * A CHANGE, ADMITTED: from here the request is the owner's, made by this delegate.
     *
     * Every route below reads `req.tenant`, so swapping it is what makes forty write
     * routes work for a delegate without one of them being edited — and what keeps the
     * owner's own safeguards in force, since those compare against the owner's id
     * (deactivating "yourself" is still refused when the target is the owner).
     * `delegate` travels with it: it is what names them in the audit trail.
     */
    req.tenant = {
      companyId: tenant.companyId,
      userId: delegate.ownerId,
      role: 'owner',
      today: tenant.today,
      delegate: { id: tenant.userId, name: delegate.name },
    };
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

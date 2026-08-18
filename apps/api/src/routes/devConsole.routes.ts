import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Pool } from 'pg';

import { AppError } from '../plugins/errorHandler.plugin.js';
import type { Env } from '../env.js';
import { byIp } from '../plugins/rateLimit.plugin.js';
import { burnPasswordVerification, verifyPassword } from '../services/crypto.service.js';
import { verifyTotp } from '../services/totp.service.js';
import {
  SESSION_IDLE_MS,
  createConsoleSessions,
  parseAllowlist,
  safeEqual,
} from '../services/devConsole.service.js';
import { invalidateCompany, type CompanyCache } from '../services/company.service.js';
import { writeAudit } from '../services/audit.service.js';
import type { CacheBus } from '../services/cacheBus.js';

/**
 * The developer console API — CLAUDE.md Phase 10.
 *
 * THE ONE CROSS-TENANT SURFACE IN THE PRODUCT. Every other authenticated route in this
 * codebase resolves a company from a signed token and is bounded by RLS underneath;
 * these routes are bounded by nothing of the sort, because listing every tenant is what
 * they are for. That inverts where the safety comes from, and it is worth being blunt
 * about what replaces it:
 *
 *   READS  go through a pool connected as `liveattendance_ro`, which has no GRANT on
 *          attendance, punches or compensation. A handler that asked for them would get
 *          42501, not rows. This is the guarantee; the handlers are not.
 *   WRITES are three statements on `companies` and nothing else, on the app pool,
 *          each one audited.
 *
 * ON THE HIDDEN PATH. It is a filter, not a control — it keeps this out of scanner logs
 * and opportunistic crawls. A wrong segment gets a 404 from Fastify's own router rather
 * than a 403, because a 403 would confirm the route family exists and turn the secret
 * into something worth guessing. Everything real is in the four layers behind it:
 * argon2, TOTP, the optional allow-list, and a lockout.
 *
 * AN HONEST NOTE, carried over from the spec. Under the v1 bring-your-own-database model
 * the console architecturally COULD NOT read tenant records. It can now. The guarantee
 * is access control rather than architecture — so the privacy policy has to describe
 * what this can actually see, and what it can see is: company names, owner names and
 * emails, headcounts, daily punch COUNTS, and a change log with pay redacted.
 */

interface Options {
  /**
   * The other API instances, so an eviction here reaches them too.
   *
   * Every route below that invalidates a cache is a route an owner just changed
   * something on — rules, the geofence, a company's status. With one instance the
   * local eviction is the whole story; with two, the other one keeps serving the old
   * value for up to five minutes. See services/cacheBus.ts.
   */
  cacheBus: CacheBus;

  /** Connected as `liveattendance_ro`. Every read below uses this and only this. */
  consolePool: Pool;
  companyCache: CompanyCache;
  env: Env;
}

const LoginRequest = z.object({
  username: z.string().min(1).max(200),
  password: z.string().min(1).max(400),
  /** Six digits from the authenticator. Trimmed of the space some apps display. */
  code: z.string().trim().min(6).max(10),
});

const StatusRequest = z.object({
  status: z.enum(['active', 'inactive']),
});

const DeleteRequest = z.object({
  /**
   * The company's name, typed by hand.
   *
   * A confirmation checkbox is a reflex; retyping "Sharma Textiles" is not. This is the
   * only irreversible-looking action in the console, and it is reached from a table row
   * next to two buttons that are not.
   */
  confirmName: z.string().min(1).max(300),
});

/** The console's own cookie. Scoped to the console path, so it is sent nowhere else. */
const CONSOLE_COOKIE = 'la_ctrl';

/** Ten attempts per IP per 15 minutes, on top of the per-address lockout. */
const CONSOLE_LOGIN_LIMIT = byIp(10, 15 * 60 * 1000);

/** How many days of activity the graph shows by default. */
const DEFAULT_ACTIVITY_DAYS = 30;
const MAX_ACTIVITY_DAYS = 180;

export async function devConsoleRoutes(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { consolePool, companyCache, env, cacheBus } = opts;

  const sessions = createConsoleSessions();
  const isAllowedIp = parseAllowlist(env.DEV_CONSOLE_IP_ALLOWLIST);
  const isProduction = env.NODE_ENV === 'production';

  /**
   * Every route hangs off the secret segment.
   *
   * Built once from env rather than matched with a wildcard and compared in a handler.
   * A `/ctrl/:secret/companies` route with the check inside would answer a wrong secret
   * from the handler — which means the route exists, responds, and can be timed. Baking
   * it into the path makes a wrong guess miss Fastify's radix tree entirely, and the
   * 404 is produced by the router before any code of ours runs.
   */
  const base = `/ctrl/${env.DEV_CONSOLE_PATH}`;

  const cookieOptions = {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'strict' as const,
    // Narrower than the refresh cookie's '/api/auth'. There is no reason for this to
    // travel with a punch, and a cookie that is never sent cannot be stolen from a
    // request that had no business carrying it.
    path: `/api${base}`,
    maxAge: Math.floor(SESSION_IDLE_MS / 1000),
  };

  /**
   * `noindex` on every response, belt and braces with robots.txt.
   *
   * robots.txt is a request; `X-Robots-Tag` is honoured by the crawlers that matter even
   * when a page is reached by a link somebody pasted somewhere public. Applied to the
   * whole console including its error responses — a 404 from this path that got indexed
   * would advertise the path.
   */
  fastify.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith(`/api${base}`)) {
      void reply.header('X-Robots-Tag', 'noindex, nofollow, noarchive');
    }
  });

  /** The signed-in check for every route below the login. */
  function requireConsole(req: FastifyRequest): void {
    const token = req.cookies[CONSOLE_COOKIE];
    if (!token || !sessions.touch(token, req.ip)) {
      throw new AppError(401, 'CONSOLE_NOT_AUTHENTICATED', 'Sign in to the console to continue.');
    }
  }

  const guarded = { preHandler: async (req: FastifyRequest) => requireConsole(req) };

  // -------------------------------------------------------------------------
  // Sign in
  // -------------------------------------------------------------------------

  /**
   * Four layers, checked in the order that costs least and leaks least.
   *
   * THE ALLOW-LIST IS FIRST because it is free and it is the only one that can be
   * decided without touching the credentials at all. THE LOCKOUT IS SECOND so a locked
   * address does not get to spend a 100ms argon2 verification per attempt — otherwise
   * the lockout protects the password but not the CPU.
   *
   * ONE MESSAGE FOR EVERY FAILURE, and the argon2 work is spent even when the username
   * is wrong (`burnPasswordVerification`). Distinguishing "no such user" from "wrong
   * password" — in the text OR in the response time — tells somebody which half of the
   * credential they have already got right.
   */
  fastify.post(
    `${base}/login`,
    { config: { rateLimit: CONSOLE_LOGIN_LIMIT } },
    async (req, reply) => {
      if (!isAllowedIp(req.ip)) {
        /*
         * LOGGED WITH THE ADDRESS, because this refusal is otherwise undiagnosable.
         *
         * The caller is told nothing — 404, as though the route were not here — which is
         * the point: an address that is not on the list should not learn what it failed
         * to reach. But that leaves the operator staring at "Not found." with no way to
         * discover which address was actually seen, and behind a reverse proxy that is
         * very often not the one they put on the list. The answer belongs in the log,
         * where only they can read it.
         */
        req.log.warn(
          { ip: req.ip, allowlist: env.DEV_CONSOLE_IP_ALLOWLIST },
          'developer console refused: address not on DEV_CONSOLE_IP_ALLOWLIST',
        );
        // 404, not 403. An address that is not on the list should learn nothing about
        // what it failed to reach — as far as it is concerned this route is not here.
        throw new AppError(404, 'NOT_FOUND', 'Not found.');
      }

      const waitMs = sessions.lockedFor(req.ip);
      if (waitMs > 0) {
        throw new AppError(
          429,
          'CONSOLE_LOCKED',
          `Too many failed attempts. Try again in ${Math.ceil(waitMs / 60_000)} minutes.`,
        );
      }

      const body = LoginRequest.parse(req.body);
      const refuse = () => {
        sessions.recordFailure(req.ip);
        req.log.warn({ ip: req.ip }, 'developer console sign-in refused');
        return new AppError(401, 'CONSOLE_REJECTED', 'Those details were not accepted.');
      };

      if (!safeEqual(body.username, env.DEV_CONSOLE_USERNAME)) {
        // Spend the same argon2 time the real path would, so a wrong username is not
        // measurably faster to reject than a wrong password.
        await burnPasswordVerification();
        throw refuse();
      }

      if (!(await verifyPassword(env.DEV_CONSOLE_PASSWORD_HASH, body.password))) {
        throw refuse();
      }

      /*
       * The second factor is verified AFTER the password, and a failure here is counted
       * the same way. Checking the code first would turn this into an oracle for valid
       * codes that needs no password at all.
       */
      if (!verifyTotp(env.DEV_CONSOLE_TOTP_SECRET, body.code)) {
        throw refuse();
      }

      sessions.clearFailures(req.ip);
      const token = sessions.issue(req.ip);
      req.log.warn({ ip: req.ip }, 'developer console sign-in succeeded');

      void reply.setCookie(CONSOLE_COOKIE, token, cookieOptions);
      return { ok: true, idleTimeoutSeconds: Math.floor(SESSION_IDLE_MS / 1000) };
    },
  );

  fastify.post(`${base}/logout`, async (req, reply) => {
    const token = req.cookies[CONSOLE_COOKIE];
    if (token) sessions.revoke(token);
    void reply.clearCookie(CONSOLE_COOKIE, cookieOptions);
    return { ok: true };
  });

  /** "Is this browser still signed in?" — what the console page asks on load. */
  fastify.get(`${base}/session`, guarded, async () => ({
    ok: true,
    idleTimeoutSeconds: Math.floor(SESSION_IDLE_MS / 1000),
  }));

  // -------------------------------------------------------------------------
  // Reads — all through the read-only pool
  // -------------------------------------------------------------------------

  /**
   * The tenant table.
   *
   * ONE QUERY, and the join is what makes it possible: `companies` is outside RLS (0001
   * says why — it is what the policy predicate resolves against), and `users` is visible
   * to this role through the `console_reads` policy added in 0022. Without that policy
   * the counts would all be zero and the owner column blank, which is the failure mode
   * worth naming because it looks like data rather than like an error.
   *
   * `deleted` companies are included and marked. Hiding them would make a soft delete
   * indistinguishable from a hard one from in here, and the whole point of it being soft
   * is that somebody can see what happened and put it back.
   */
  fastify.get(`${base}/companies`, guarded, async () => {
    const { rows } = await consolePool.query(
      `SELECT c.id,
              c.name,
              c.company_code,
              c.status,
              c.timezone,
              c.created_at,
              c.logo_key,
              o.name  AS owner_name,
              o.email AS owner_email,
              count(u.id) FILTER (WHERE u.status = 'approved' AND u.role = 'employee')
                AS employee_count,
              count(u.id) FILTER (WHERE u.status = 'pending') AS pending_count
         FROM companies c
         -- The owner row, and there is exactly one: 0001 carries a partial unique index
         -- on (company_id) WHERE role = 'owner'.
         LEFT JOIN users o ON o.company_id = c.id AND o.role = 'owner'
         LEFT JOIN users u ON u.company_id = c.id
        GROUP BY c.id, o.name, o.email
        ORDER BY c.created_at DESC`,
    );

    return {
      companies: rows.map((row) => ({
        id: row.id,
        name: row.name,
        companyCode: row.company_code,
        status: row.status,
        timezone: row.timezone,
        createdAt: new Date(row.created_at).toISOString(),
        hasLogo: row.logo_key !== null,
        ownerName: row.owner_name,
        ownerEmail: row.owner_email,
        employeeCount: Number(row.employee_count),
        pendingCount: Number(row.pending_count),
      })),
    };
  });

  /**
   * The activity graph — check-ins and check-outs per day, across every tenant.
   *
   * Read from `activity_daily`, which the rollup job maintains. NOT from `punches`: this
   * role has no grant on that table and must not get one, so a chart is drawn from
   * counts that were aggregated under a proper per-company context. See 0022 for why
   * this is a table rather than the materialised view the spec described.
   *
   * `computedAt` travels with it so the UI can say how old the numbers are. A graph that
   * silently stopped updating an hour after the job started failing is worse than one
   * that admits it.
   */
  fastify.get(`${base}/activity`, guarded, async (req) => {
    const { days } = req.query as { days?: string };
    const window = Math.min(
      MAX_ACTIVITY_DAYS,
      Math.max(1, /^\d+$/.test(days ?? '') ? Number(days) : DEFAULT_ACTIVITY_DAYS),
    );

    const { rows } = await consolePool.query(
      `SELECT a.day::text AS day,
              sum(a.check_ins)  AS check_ins,
              sum(a.check_outs) AS check_outs,
              count(*) AS companies,
              max(a.computed_at) AS computed_at
         FROM activity_daily a
        WHERE a.day > (CURRENT_DATE - $1::int)
        GROUP BY a.day
        ORDER BY a.day`,
      [window],
    );

    return {
      days: window,
      series: rows.map((row) => ({
        day: row.day,
        checkIns: Number(row.check_ins),
        checkOuts: Number(row.check_outs),
        companies: Number(row.companies),
      })),
      computedAt: rows.length > 0 ? new Date(rows[rows.length - 1].computed_at).toISOString() : null,
    };
  });

  /**
   * The change log, across every tenant, WITHOUT the pay.
   *
   * `before` and `after` are not selected here and could not be: 0022's column grant
   * makes them unreadable to this role, so a `SELECT *` would fail rather than leak.
   * Compensation rows are filtered out at the policy layer as well. Both are deliberate
   * duplication — see 0022 for which one catches which mistake.
   *
   * So this answers WHO did WHAT and WHEN, and never HOW MUCH.
   */
  fastify.get(`${base}/audit`, guarded, async (req) => {
    const { limit, companyId } = req.query as { limit?: string; companyId?: string };
    const take = Math.min(500, Math.max(1, /^\d+$/.test(limit ?? '') ? Number(limit) : 100));

    const { rows } = await consolePool.query(
      `SELECT a.id, a.company_id, c.name AS company_name,
              a.actor_name, a.actor_role, a.action, a.entity, a.entity_id,
              host(a.ip) AS ip, a.at
         FROM audit_log a
         JOIN companies c ON c.id = a.company_id
        WHERE ($2::uuid IS NULL OR a.company_id = $2::uuid)
        ORDER BY a.at DESC
        LIMIT $1`,
      [take, /^[0-9a-f-]{36}$/i.test(companyId ?? '') ? companyId : null],
    );

    return {
      entries: rows.map((row) => ({
        id: String(row.id),
        companyId: row.company_id,
        companyName: row.company_name,
        actorName: row.actor_name,
        actorRole: row.actor_role,
        action: row.action,
        entity: row.entity,
        entityId: row.entity_id,
        ip: row.ip,
        at: new Date(row.at).toISOString(),
      })),
    };
  });

  // -------------------------------------------------------------------------
  // Writes — three statements, on `companies`, and nothing else
  // -------------------------------------------------------------------------

  /**
   * Records a console action against the company it was done to.
   *
   * `actor_id` and `actor_role` are NULL, and that is the truthful entry rather than a
   * gap: the developer is not a user of this company and inventing one would put a
   * fabricated name in an append-only log. `actor_name` says plainly what did it, and
   * the IP is recorded — which for these three actions is the part worth having.
   *
   * Written under `withCompany`, whose 'system' context satisfies `tenant_isolation` on
   * audit_log. The console pool cannot be used: it is read-only and has no grant here.
   */
  async function recordConsoleAction(
    req: FastifyRequest,
    companyId: string,
    action: string,
    after: Record<string, unknown>,
  ): Promise<void> {
    await fastify.withCompany(companyId, (client) =>
      writeAudit(client, companyId, {
        actorId: null,
        actorName: `developer console (${env.DEV_CONSOLE_USERNAME})`,
        actorRole: null,
        action,
        entity: 'companies',
        entityId: companyId,
        after,
        ip: req.ip,
        userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
      }),
    );
  }

  /**
   * Reads a company through the APP pool, for the write paths.
   *
   * The console pool could read `companies` too, but a write must be decided from the row
   * the write will actually see — and mixing a read on one connection with a write on
   * another is how a check passes against a row that has since changed.
   */
  async function loadCompanyRow(id: string) {
    const { rows } = await fastify.withCompany(id, (client) =>
      client.query<{ id: string; name: string; status: string }>(
        `SELECT id, name, status FROM companies WHERE id = $1`,
        [id],
      ),
    );
    const row = rows[0];
    if (!row) throw new AppError(404, 'NOT_FOUND', 'No such company.');
    return row;
  }

  /**
   * Activate or deactivate.
   *
   * DEACTIVATION BREAKS THE COMPANY'S SESSIONS AT THE NEXT REQUEST, which is the Phase 10
   * Definition of Done and is already true without anything being added here:
   * `requireAuth` re-reads the company on every single request with `skipCache: true` and
   * refuses anything that is not 'active'. The cache invalidation below is what closes
   * the remaining gap — `loadCompany` would otherwise serve the stale row to any request
   * that arrives while the previous entry is still warm.
   */
  fastify.post(`${base}/companies/:id/status`, guarded, async (req) => {
    const { id } = req.params as { id: string };
    const body = StatusRequest.parse(req.body);
    const existing = await loadCompanyRow(id);

    if (existing.status === 'deleted') {
      throw new AppError(
        409,
        'COMPANY_DELETED',
        'This company has been deleted. Restore it before changing its status.',
      );
    }

    await fastify.withCompany(id, (client) =>
      client.query(`UPDATE companies SET status = $2::company_status, updated_at = now() WHERE id = $1`, [
        id,
        body.status,
      ]),
    );

    invalidateCompany(companyCache, id, cacheBus);
    await recordConsoleAction(req, id, `console.company.${body.status}`, {
      from: existing.status,
      to: body.status,
    });

    req.log.warn({ ip: req.ip, companyId: id, status: body.status }, 'developer console changed company status');
    return { ok: true, status: body.status };
  });

  /**
   * Soft delete — `status = 'deleted'`, and nothing is dropped.
   *
   * NO ROW IS REMOVED ANYWHERE. `companies` cascades to users, attendance, punches,
   * payroll and the audit log, so a hard delete here would erase the wage records of
   * everybody who ever worked there — which is not a decision a console button gets to
   * make, and in several jurisdictions is not a decision anybody gets to make. The enum
   * already carried 'deleted' for exactly this.
   *
   * The effect on people using the app is identical to deactivation: `requireAuth`
   * refuses any status that is not 'active', at the next request.
   */
  fastify.delete(`${base}/companies/:id`, guarded, async (req) => {
    const { id } = req.params as { id: string };
    const body = DeleteRequest.parse(req.body);
    const existing = await loadCompanyRow(id);

    /*
     * Compared case-insensitively and trimmed, because the point is to make somebody
     * read the row they are about to act on — not to test their typing. A trailing space
     * from a copy-paste refusing the operation would teach people to paste, which is
     * exactly the reflex this guards against.
     */
    if (body.confirmName.trim().toLowerCase() !== existing.name.trim().toLowerCase()) {
      throw new AppError(
        400,
        'CONFIRMATION_MISMATCH',
        `Type the company name exactly — "${existing.name}" — to confirm.`,
      );
    }

    await fastify.withCompany(id, (client) =>
      client.query(`UPDATE companies SET status = 'deleted', updated_at = now() WHERE id = $1`, [id]),
    );

    invalidateCompany(companyCache, id, cacheBus);
    await recordConsoleAction(req, id, 'console.company.delete', {
      from: existing.status,
      to: 'deleted',
      name: existing.name,
    });

    req.log.warn({ ip: req.ip, companyId: id }, 'developer console soft-deleted a company');
    return { ok: true, status: 'deleted' };
  });
}

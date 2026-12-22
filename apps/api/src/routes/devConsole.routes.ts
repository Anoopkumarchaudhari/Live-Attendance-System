import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Pool } from 'pg';
import type { Database as Db } from 'better-sqlite3';
import type Redis from 'ioredis';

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
import { deviceLabel } from '../services/device.service.js';
import type { CacheBus } from '../services/cacheBus.js';
import type { Metrics } from '../services/metrics.service.js';
import { failedCount, pendingCount, readSyncState } from '../offline/sqlite.js';
import type { AppReleases } from '../services/appReleases.service.js';
import {
  AppPlatform,
  PublishAppReleaseRequest,
  SetMinimumVersionRequest,
} from '@liveattendance/shared';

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
 * emails, headcounts, daily punch COUNTS, a change log with pay redacted — and, since
 * 0032, which employees had a punch FLAGGED as suspicious and on which day. That last
 * one names people, which nothing else here does; see the two routes that read it.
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

  /**
   * Connected as `liveattendance_ro`. Every read below uses this and only this — with one
   * named exception, `pool` beneath it.
   */
  consolePool: Pool;
  /**
   * THE APP'S OWN POOL, for the monitoring panel's liveness ping and for nothing else.
   *
   * It is worth being explicit about why this does not weaken the guarantee at the top of
   * this file. That guarantee is that a handler here CANNOT read attendance, punches or
   * pay, and it is enforced by the read-only role rather than by the handlers. This
   * connection is not bounded that way — so the one query issued through it is
   * `SELECT 1`, and the reason it has to be this pool is that the question is literally
   * "can the API reach its database". Asked through the console's role it would answer for
   * a connection the product does not use.
   */
  pool: Pool;
  /** The SQLite outbox, read for depth and last-sync — the same numbers /health reports. */
  outbox: Db;
  /** Present only on a multi-instance deployment; reported so a dead one is visible. */
  redis?: Redis | undefined;
  /** 5xx counts since boot. Absent in tests, and the panel says so rather than showing 0. */
  metrics?: Metrics | undefined;
  companyCache: CompanyCache;
  env: Env;
  /** The Vision app's releases (0045): the App releases page. */
  appReleases: AppReleases;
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

/** The `?days=` window — shared by the activity graph and the suspicious-punch report. */
function windowDays(raw: string | undefined): number {
  return Math.min(
    MAX_ACTIVITY_DAYS,
    Math.max(1, /^\d+$/.test(raw ?? '') ? Number(raw) : DEFAULT_ACTIVITY_DAYS),
  );
}

export async function devConsoleRoutes(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { consolePool, pool, outbox, redis, metrics, companyCache, env, cacheBus, appReleases } =
    opts;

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


  /**
   * EVERYTHING THAT SAYS WHETHER THIS DEPLOYMENT IS HEALTHY, in one request.
   *
   * WHY IT IS HERE AND NOT AT /api/health. That endpoint is unauthenticated by design —
   * it is what an uptime pinger calls every five minutes — so it can only ever carry
   * what is safe to publish: is the database up, how deep is the outbox. Everything an
   * operator actually wants next is the kind of thing a public endpoint must not say:
   * which optional services are configured, how many companies exist, what the process
   * has been failing at, how big the database has grown. Behind the console's four gates
   * those are exactly the right things to show.
   *
   * FIVE THINGS, and each one is a question somebody arrives with:
   *
   *   service   Is it up, and is anything backing up?          (the /health answers)
   *   process   How long has it been up, on what, how heavy?
   *   database  How big is it getting, how busy is it?
   *   jobs      Are the six nightly jobs still running?         (0026)
   *   errors    What has been failing, and how often?           (metrics.service)
   *
   * WHAT IT DELIBERATELY DOES NOT CARRY. No tenant is named anywhere in it. The job rows
   * hold counts, the error counter holds route PATTERNS, and the database section holds
   * sizes — so this route stays inside the same promise the rest of the console makes,
   * which is that it can see the shape of the deployment and nothing about a person.
   */
  fastify.get(`${base}/monitoring`, guarded, async () => {
    /*
     * The app pool, not the console's read-only one, and only for the liveness ping. The
     * question here is literally "can the API reach its database" — asking it through a
     * different role and a different pool would answer for a connection the product does
     * not use.
     */
    let database = false;
    try {
      await pool.query('SELECT 1');
      database = true;
    } catch {
      database = false;
    }

    let redisState: 'unused' | 'up' | 'down' = 'unused';
    if (redis) {
      try {
        await redis.ping();
        redisState = 'up';
      } catch {
        redisState = 'down';
      }
    }

    const sync = readSyncState(outbox);

    /*
     * SIZE AND ACTIVITY, both read through the console's role and both allowed to fail.
     *
     * `pg_database_size` needs only CONNECT, and `pg_stat_activity` returns every backend
     * to any role — with other sessions' query TEXT hidden unless the caller is
     * pg_monitor, which is precisely the split wanted here: a count of connections is an
     * operational fact, the statements they are running are other tenants' business.
     *
     * Wrapped because a future hardening of that role should degrade this panel rather
     * than break the page it is on.
     */
    let dbSizeBytes: number | null = null;
    let connections: number | null = null;
    try {
      const { rows } = await consolePool.query<{ size: string; conns: string }>(
        `SELECT pg_database_size(current_database())::text AS size,
                (SELECT count(*) FROM pg_stat_activity
                  WHERE datname = current_database())::text AS conns`,
      );
      dbSizeBytes = Number(rows[0]?.size ?? 0);
      connections = Number(rows[0]?.conns ?? 0);
    } catch {
      /* Left null; the panel says "unavailable" rather than showing a zero. */
    }

    /*
     * THE LAST RUN OF EACH JOB, plus its last FAILURE, which are rarely the same row and
     * both matter. "markAbsent succeeded twenty minutes ago" is reassuring right up until
     * you learn it failed every night for the previous week — a green light with no memory
     * is how an intermittent fault stays invisible.
     *
     * DISTINCT ON is the cheap way to say "the newest row per job" against the
     * (job, started_at DESC) index from 0026.
     */
    let jobs: unknown[] = [];
    try {
      const { rows } = await consolePool.query(
        `WITH latest AS (
           SELECT DISTINCT ON (job) job, started_at, finished_at, ok, duration_ms, detail, error
             FROM job_runs
            ORDER BY job, started_at DESC
         ),
         failures AS (
           SELECT DISTINCT ON (job) job, started_at AS failed_at, error AS failed_error
             FROM job_runs
            WHERE ok IS FALSE
            ORDER BY job, started_at DESC
         ),
         counts AS (
           SELECT job,
                  count(*) FILTER (WHERE ok IS TRUE)  AS ok_runs,
                  count(*) FILTER (WHERE ok IS FALSE) AS failed_runs
             FROM job_runs
            WHERE started_at > now() - interval '7 days'
            GROUP BY job
         )
         SELECT l.*, f.failed_at, f.failed_error,
                COALESCE(c.ok_runs, 0) AS ok_runs, COALESCE(c.failed_runs, 0) AS failed_runs
           FROM latest l
           LEFT JOIN failures f ON f.job = l.job
           LEFT JOIN counts   c ON c.job = l.job
          ORDER BY l.job`,
      );
      jobs = rows.map((row) => ({
        job: row.job as string,
        startedAt: new Date(row.started_at).toISOString(),
        finishedAt: row.finished_at ? new Date(row.finished_at).toISOString() : null,
        /** null while a run is in flight — and for one that started and never returned. */
        ok: row.ok as boolean | null,
        durationMs: row.duration_ms as number | null,
        detail: row.detail as unknown,
        error: row.error as string | null,
        lastFailureAt: row.failed_at ? new Date(row.failed_at).toISOString() : null,
        lastFailureError: row.failed_error as string | null,
        okRuns7d: Number(row.ok_runs),
        failedRuns7d: Number(row.failed_runs),
      }));
    } catch {
      /* The table arrives with 0026; an un-migrated deployment shows an empty list. */
    }

    /*
     * WHICH OPTIONAL PARTS ARE SWITCHED ON — booleans only, never the values.
     *
     * Every one of these is a thing that is silently absent rather than broken when it is
     * not configured, which is the worst kind of missing: alerting that goes nowhere,
     * push that never sends, a storage bucket that swallows every selfie. There is no way
     * to notice any of them from the outside, and this is the one screen where somebody
     * would think to look.
     *
     * A webhook URL is a credential. What crosses here is whether one is set.
     *
     * ONLY THE GENUINELY OPTIONAL ONES. Storage and SMTP are `required()` in env.ts, so a
     * deployment without them does not boot — a row that is always green reports nothing
     * and teaches somebody to skim the ones that matter.
     */
    const configured = {
      alerts: env.ALERT_WEBHOOK_URL !== '',
      push: env.VAPID_PUBLIC_KEY !== '' && env.VAPID_PRIVATE_KEY !== '',
      redis: Boolean(env.REDIS_URL),
    };

    const memory = process.memoryUsage();

    return {
      /** Stamped so a panel left open overnight cannot be read as current. */
      readAt: new Date().toISOString(),
      service: {
        database,
        redis: redisState,
        instances: env.API_INSTANCES,
        outboxDepth: pendingCount(outbox),
        failed: failedCount(outbox),
        lastSyncAt: sync.last_success_at ? new Date(sync.last_success_at).toISOString() : null,
        consecutiveFailures: sync.consecutive_failures,
        lastError: sync.last_error,
      },
      process: {
        uptimeSeconds: Math.floor(process.uptime()),
        startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
        nodeVersion: process.version,
        environment: env.NODE_ENV,
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
      },
      database: { sizeBytes: dbSizeBytes, connections },
      jobs,
      errors: metrics ? metrics.serverErrors() : null,
      configured,
    };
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
   * ONE COMPANY, in the three parts a support question actually arrives in.
   *
   *   information  Who they are, when they registered, how many people, what state.
   *   rules        Why their attendance behaves the way it does. Almost every "why is it
   *                doing that" resolves to a cutoff, a working-hours setting or the fence.
   *   employees    The roster: who is on it, in what role, in what state.
   *
   * SCOPED BY THE HANDLER, NOT BY RLS, and that is worth being blunt about. Every other
   * authenticated route in this product is bounded by a policy that cannot be argued with;
   * this console's role sees every tenant by design (0022), so `WHERE company_id = $1` is
   * the whole of the scoping here. The protection that has not moved is WHICH COLUMNS
   * exist to be read at all — a careless join in this handler still cannot reach
   * attendance, punches or pay, because the grant does not exist (0002, 0027).
   *
   * THREE QUERIES RATHER THAN ONE JOIN. A company with no rules row and a company with no
   * staff are both real states — the first is a provisioning failure worth seeing — and a
   * join would render them as the same empty result.
   */
  fastify.get(`${base}/companies/:id`, guarded, async (req) => {
    const { id } = req.params as { id: string };
    /*
     * Checked as a uuid before it reaches a query. Not defence against injection — these
     * are parameterised — but against a malformed segment arriving as a 22P02 from the
     * driver, which the error handler can only render as a 500. A wrong id is a 404.
     */
    if (!z.string().uuid().safeParse(id).success) {
      throw new AppError(404, 'NOT_FOUND', 'No such company.');
    }

    const { rows: found } = await consolePool.query(
      `SELECT c.id, c.name, c.company_code, c.status, c.timezone, c.created_at, c.logo_key,
              o.id AS owner_id, o.name AS owner_name, o.email AS owner_email,
              count(u.id) FILTER (WHERE u.status = 'approved' AND u.role = 'employee')
                AS employee_count,
              count(u.id) FILTER (WHERE u.status = 'pending')  AS pending_count,
              count(u.id) FILTER (WHERE u.status = 'inactive') AS inactive_count,
              count(u.id) FILTER (WHERE u.status = 'deleted')  AS removed_count
         FROM companies c
         LEFT JOIN users o ON o.company_id = c.id AND o.role = 'owner'
         LEFT JOIN users u ON u.company_id = c.id
        WHERE c.id = $1
        GROUP BY c.id, o.id, o.name, o.email`,
      [id],
    );
    const row = found[0];
    if (!row) throw new AppError(404, 'NOT_FOUND', 'No such company.');

    /*
     * A COMPANY WITH NO RULES ROW IS A REAL AND BROKEN STATE. Provisioning writes one at
     * signup, so its absence means the signup half-completed — and every screen in that
     * company's console is throwing RULES_MISSING. Returning null rather than defaults is
     * what lets the panel say so instead of showing somebody a plausible 09:00.
     */
    const { rows: rulesRows } = await consolePool.query(
      `SELECT week_off_days, workday_start::text, half_day_after::text, absent_after::text,
              min_full_day_minutes, min_half_day_minutes,
              geofence_label, geofence_lat, geofence_lng, geofence_radius_m, geofence_strict,
              require_face_punch, emp_id_prefix, emp_id_start, emp_id_next,
              default_pf_percent, default_allowance, paid_leave_per_month, auto_absent_hour,
              night_cutoff::text, overtime_after_minutes, overtime_cap_minutes,
              overtime_needs_approval, checkout_reminder_minutes, updated_at
         FROM attendance_rules WHERE company_id = $1`,
      [id],
    );
    const rules = rulesRows[0];

    /*
     * THE ROSTER, AND ONLY WHAT THE GRANT ALLOWS. Seven columns from 0002 plus the
     * employee code from 0027 — no joining date, no department, no phone number, and
     * nothing about what anybody worked or was paid. Naming them rather than `SELECT *`
     * is not style: `SELECT *` on this table FAILS for this role, which is the design.
     */
    const { rows: staff } = await consolePool.query(
      `SELECT id, name, email, employee_code, role, status, created_at
         FROM users
        WHERE company_id = $1
        ORDER BY role DESC, employee_code NULLS LAST, name`,
      [id],
    );

    return {
      company: {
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
        inactiveCount: Number(row.inactive_count),
        removedCount: Number(row.removed_count),
      },
      rules: rules
        ? {
            weekOffDays: rules.week_off_days as number[],
            workdayStart: (rules.workday_start as string).slice(0, 5),
            halfDayAfter: (rules.half_day_after as string).slice(0, 5),
            absentAfter: (rules.absent_after as string).slice(0, 5),
            minFullDayMinutes: rules.min_full_day_minutes as number,
            minHalfDayMinutes: rules.min_half_day_minutes as number,
            geofence: {
              label: rules.geofence_label as string | null,
              /*
               * The office location, as the company set it. It is theirs rather than
               * anybody's — a fence is a place of work, and it is the answer to "our staff
               * cannot check in", which is the second most common thing this console is
               * opened for.
               */
              lat: rules.geofence_lat === null ? null : Number(rules.geofence_lat),
              lng: rules.geofence_lng === null ? null : Number(rules.geofence_lng),
              radiusM: rules.geofence_radius_m as number,
              strict: rules.geofence_strict as boolean,
            },
            requireFacePunch: rules.require_face_punch as boolean,
            empIdPrefix: rules.emp_id_prefix as string,
            empIdStart: rules.emp_id_start as number,
            empIdNext: rules.emp_id_next as number,
            defaultPfPercent: rules.default_pf_percent as string,
            defaultAllowance: rules.default_allowance as string,
            paidLeavePerMonth: Number(rules.paid_leave_per_month),
            autoAbsentHour: rules.auto_absent_hour as number,
            nightCutoff: (rules.night_cutoff as string).slice(0, 5),
            overtimeAfterMinutes: rules.overtime_after_minutes as number,
            overtimeCapMinutes: rules.overtime_cap_minutes as number,
            overtimeNeedsApproval: rules.overtime_needs_approval as boolean,
            checkoutReminderMinutes: rules.checkout_reminder_minutes as number,
            updatedAt: new Date(rules.updated_at).toISOString(),
          }
        : null,
      employees: staff.map((person) => ({
        id: person.id,
        name: person.name,
        email: person.email,
        employeeCode: person.employee_code,
        role: person.role,
        status: person.status,
        createdAt: new Date(person.created_at).toISOString(),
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
    const window = windowDays((req.query as { days?: string }).days);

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

  /**
   * SUSPICIOUS PUNCHES — which companies have them, and how many.
   *
   * A punch is flagged when the phone it came from also recorded attendance for a
   * different account on the same working day (0032). This is the top of that report:
   * one row per company that has any, most first. A company with none is absent rather
   * than listed with a zero — the question this answers is "where should I look".
   *
   * READ FROM `suspicious_punches`, NOT FROM `punches`. This role still has no grant on
   * the punch log and this route does not need one: the flag table was built to be
   * opened to the console column by column, and the columns it was given hold no time
   * of day and no location.
   *
   * Four numbers per company, because the count alone misleads. Forty flagged punches
   * from two people on one phone is a shared handset; forty from fifteen people across
   * six phones is something an owner should be rung about.
   */
  fastify.get(`${base}/suspicious`, guarded, async (req) => {
    const days = windowDays((req.query as { days?: string }).days);

    const { rows } = await consolePool.query(
      `SELECT c.id, c.name, c.company_code, c.status,
              count(*)                       AS punches,
              count(DISTINCT s.user_id)      AS employees,
              count(DISTINCT s.device_hash)  AS devices,
              max(s.work_date)::text         AS last_date
         FROM suspicious_punches s
         JOIN companies c ON c.id = s.company_id
        WHERE s.work_date > (CURRENT_DATE - $1::int)
        GROUP BY c.id, c.name, c.company_code, c.status
        ORDER BY count(*) DESC, c.name`,
      [days],
    );

    const companies = rows.map((row) => ({
      id: row.id as string,
      name: row.name as string,
      companyCode: row.company_code as string,
      status: row.status as string,
      suspiciousPunches: Number(row.punches),
      employees: Number(row.employees),
      devices: Number(row.devices),
      lastDate: row.last_date as string,
    }));

    return {
      days,
      total: companies.reduce((sum, company) => sum + company.suspiciousPunches, 0),
      companies,
    };
  });

  /**
   * ONE COMPANY'S SUSPICIOUS PUNCHES — who, how often, and with whom.
   *
   * THE ONE PLACE THIS CONSOLE NAMES A PERSON IN CONNECTION WITH THEIR ATTENDANCE, and
   * it is worth being exact about what crosses. For each employee: how many of their
   * punches were flagged, across how many days and phones, and whose accounts shared
   * those phones. NOT when in the day they punched and NOT where — `punched_at` is not
   * in the column grant, so a query asking for it fails with 42501 rather than answering.
   *
   * SCOPED BY THE HANDLER, like the company detail above: this role sees every tenant,
   * so `WHERE company_id = $1` is the whole of the scoping.
   *
   * `incidents` IS THE SAME ROWS GROUPED THE OTHER WAY — by day and phone — because the
   * per-employee table cannot show the thing that makes a case: that the same three
   * names turn up on the same handset every morning.
   */
  fastify.get(`${base}/suspicious/:id`, guarded, async (req) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) {
      throw new AppError(404, 'NOT_FOUND', 'No such company.');
    }
    const days = windowDays((req.query as { days?: string }).days);

    const { rows: found } = await consolePool.query(
      `SELECT id, name, company_code, status, timezone FROM companies WHERE id = $1`,
      [id],
    );
    const company = found[0];
    if (!company) throw new AppError(404, 'NOT_FOUND', 'No such company.');

    const { rows: people } = await consolePool.query(
      `SELECT u.id, u.name, u.email, u.employee_code, u.role, u.status,
              count(*)                      AS punches,
              count(DISTINCT s.work_date)   AS days,
              count(DISTINCT s.device_hash) AS devices,
              max(s.work_date)::text        AS last_date
         FROM suspicious_punches s
         JOIN users u ON u.id = s.user_id
        WHERE s.company_id = $1 AND s.work_date > (CURRENT_DATE - $2::int)
        GROUP BY u.id, u.name, u.email, u.employee_code, u.role, u.status
        ORDER BY count(*) DESC, u.name`,
      [id, days],
    );

    /*
     * Bounded, because it is a list of days and a busy shared kiosk could fill a screen
     * nobody reads to the end of. The per-employee totals above are computed over the
     * whole window regardless — the cap trims the detail, never the counts.
     */
    const { rows: grouped } = await consolePool.query(
      `SELECT s.work_date::text AS work_date, s.device_hash, s.user_id,
              u.name, u.employee_code, count(*) AS punches
         FROM suspicious_punches s
         JOIN users u ON u.id = s.user_id
        WHERE s.company_id = $1 AND s.work_date > (CURRENT_DATE - $2::int)
        GROUP BY s.work_date, s.device_hash, s.user_id, u.name, u.employee_code
        ORDER BY s.work_date DESC, s.device_hash, u.name
        LIMIT 1000`,
      [id, days],
    );

    interface Incident {
      workDate: string;
      device: string;
      people: { userId: string; name: string; employeeCode: string | null; punches: number }[];
    }
    const incidents = new Map<string, Incident>();
    for (const row of grouped) {
      const key = `${row.work_date}:${row.device_hash}`;
      const incident = incidents.get(key) ?? {
        workDate: row.work_date as string,
        // The short tag, never the stored hash: enough to tell two phones apart on a
        // screen, and nothing that could be matched against anything else.
        device: deviceLabel(row.device_hash as string),
        people: [],
      };
      incident.people.push({
        userId: row.user_id as string,
        name: row.name as string,
        employeeCode: row.employee_code as string | null,
        punches: Number(row.punches),
      });
      incidents.set(key, incident);
    }

    // Who each person shared a phone with, across every incident in the window.
    const sharedWith = new Map<string, Set<string>>();
    for (const incident of incidents.values()) {
      for (const person of incident.people) {
        const names = sharedWith.get(person.userId) ?? new Set<string>();
        for (const other of incident.people) {
          if (other.userId !== person.userId) names.add(other.name);
        }
        sharedWith.set(person.userId, names);
      }
    }

    const employees = people.map((row) => ({
      id: row.id as string,
      name: row.name as string,
      email: row.email as string,
      employeeCode: row.employee_code as string | null,
      role: row.role as string,
      status: row.status as string,
      suspiciousPunches: Number(row.punches),
      days: Number(row.days),
      devices: Number(row.devices),
      lastDate: row.last_date as string,
      sharedWith: [...(sharedWith.get(row.id as string) ?? [])].sort(),
    }));

    return {
      days,
      company: {
        id: company.id as string,
        name: company.name as string,
        companyCode: company.company_code as string,
        status: company.status as string,
        timezone: company.timezone as string,
      },
      total: employees.reduce((sum, person) => sum + person.suspiciousPunches, 0),
      employees,
      incidents: [...incidents.values()],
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

  // -------------------------------------------------------------------------
  // The Vision app's releases — apps/mobile/DEVELOPMENT.md, phase 2
  // -------------------------------------------------------------------------

  /*
   * PLATFORM-WIDE, not a tenant's: a release is the same for every company, so these
   * write no company's audit log. Each change is logged at warn instead, like the
   * console's other writes, so it is in the journal with the address it came from.
   */

  fastify.get(`${base}/app-releases`, guarded, async () => ({
    platforms: await appReleases.summary(),
  }));

  fastify.post(`${base}/app-releases`, guarded, async (req, reply) => {
    const body = PublishAppReleaseRequest.parse(req.body);
    const release = await appReleases.publish(body);
    req.log.warn(
      { ip: req.ip, platform: release.platform, versionCode: release.versionCode },
      'developer console published an app release',
    );
    return reply.status(201).send({ release });
  });

  fastify.post(`${base}/app-releases/:id/withdraw`, guarded, async (req) => {
    const { id } = req.params as { id: string };
    const release = await appReleases.withdraw(id);
    req.log.warn(
      { ip: req.ip, platform: release.platform, versionCode: release.versionCode },
      'developer console withdrew an app release',
    );
    return { release };
  });

  fastify.put(`${base}/app-platforms/:platform/minimum`, guarded, async (req) => {
    const platform = AppPlatform.parse((req.params as { platform: string }).platform);
    const { minimumVersionCode } = SetMinimumVersionRequest.parse(req.body);
    await appReleases.setMinimum(platform, minimumVersionCode);
    req.log.warn(
      { ip: req.ip, platform, minimumVersionCode },
      'developer console changed the minimum app version',
    );
    return { ok: true, platform, minimumVersionCode };
  });
}

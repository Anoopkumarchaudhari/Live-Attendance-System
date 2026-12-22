import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import cookie from '@fastify/cookie';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import type { Database as Db } from 'better-sqlite3';

import { loadEnv, type Env } from './env.js';
import { createConsolePool, createPool } from './db/pool.js';
import { assertRls } from './db/assertRls.js';
import { errorHandlerPlugin } from './plugins/errorHandler.plugin.js';
import { tenantContextPlugin } from './plugins/tenantContext.plugin.js';
import { authPlugin } from './plugins/auth.plugin.js';
import { rateLimitPlugin } from './plugins/rateLimit.plugin.js';
import { createCompanyCache } from './services/company.service.js';
import { createMailer, type Mailer } from './services/mail.service.js';
import { createPush } from './services/push.service.js';
import { createLive, withLive } from './services/live.service.js';
import { createDevices } from './services/device.service.js';
import { createMetrics } from './services/metrics.service.js';
import { createJobRuns } from './services/jobRuns.service.js';
import { createRulesCache } from './services/rules.service.js';
import { createRedisBus, localBus } from './services/cacheBus.js';
import { createAccountStatusCache, forgetAccount } from './services/accountStatus.service.js';
import { createWebhookAlerter, silentAlerter } from './services/alert.service.js';
import { createStorage, type Storage } from './services/storage.service.js';
import { startScheduler } from './jobs/scheduler.js';
import { authRoutes } from './routes/auth.routes.js';
import { onboardingRoutes } from './routes/onboarding.routes.js';
import { attendanceRoutes } from './routes/attendance.routes.js';
import { syncRoutes } from './routes/sync.routes.js';
import { ownerRoutes } from './routes/owner.routes.js';
import { officeWifiRoutes } from './routes/officeWifi.routes.js';
import { subscriptionRoutes } from './routes/subscriptions.routes.js';
import { employeeRoutes } from './routes/employee.routes.js';
import { pushRoutes } from './routes/push.routes.js';
import { liveRoutes } from './routes/live.routes.js';
import { devConsoleRoutes } from './routes/devConsole.routes.js';
import { appRoutes } from './routes/app.routes.js';
import { createAppReleases } from './services/appReleases.service.js';
import { openOutbox } from './offline/sqlite.js';
import { WriteRouter } from './offline/writeRouter.js';

export interface BuildResult {
  app: FastifyInstance;
  pool: Pool;
  /** The API's SQLite handle, so tests can inspect the outbox directly. */
  outbox: Db;
}

export interface BuildOverrides {
  /**
   * Substituted by the integration harness so tests can read the OTP that would
   * have been emailed. Injecting it here beats reaching into the log stream: the
   * seam is explicit, and nothing about the production path changes shape to
   * accommodate the test.
   */
  mailer?: Mailer;
  /** ':memory:' in tests, so each run starts with an empty outbox. */
  outboxPath?: string;
  /**
   * Substituted in tests so the photo pipeline can be exercised without MinIO. The
   * key-generation and prefix-verification logic is the part worth testing, and it is
   * pure — the S3 client only signs and stores.
   */
  storage?: Storage;
}


export async function buildServer(env: Env, overrides: BuildOverrides = {}): Promise<BuildResult> {
  const app = Fastify({
    logger: {
      level: env.NODE_ENV === 'production' ? 'info' : 'debug',
      // Structured logs carry a request id and (once auth lands) a company id.
      // Never a password, token, or decrypted field.
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
          '*.password',
          '*.passwordHash',
          '*.code',
          '*.aadhaar',
        ],
        censor: '[redacted]',
      },
    },
    // Not `true`. See the TRUST_PROXY note in env.ts — trusting every hop hands
    // `req.ip` to whoever writes the X-Forwarded-For header, and every IP-keyed
    // control in this codebase (rate limits, the console allow-list, its lockout)
    // is only as good as that value.
    trustProxy: env.TRUST_PROXY,
  });

  const pool = createPool(env, (err) =>
    app.log.warn({ err }, 'idle database client errored; pool will replace it'),
  );

  /**
   * The developer console's own connection, as `liveattendance_ro`.
   *
   * A SECOND POOL RATHER THAN A SECOND CODE PATH. What stops the console reading
   * attendance is that this role has no GRANT on it — so the guarantee holds even if a
   * console route is written carelessly, which is the only kind of guarantee worth having
   * on a surface with no tenant boundary behind it.
   *
   * Created unconditionally, and connecting lazily: `pg` opens nothing until the first
   * query, so a deployment that never opens the console never opens a connection.
   */
  const consolePool = createConsolePool(env, (err) =>
    app.log.warn({ err }, 'idle console database client errored; pool will replace it'),
  );

  /*
   * The alert sink, before anything that can throw is registered. Unset webhook means
   * `silentAlerter`, which is a real implementation rather than a null check — see
   * alert.service.ts, and the same argument `localBus` makes for Redis.
   */
  /**
   * 5xx counts since boot, for the console's monitoring panel.
   *
   * Created here and handed to the two places that need it — the error handler that
   * increments it and the console route that reads it — rather than reached through a
   * module singleton, for the reason §6.7 gives about the rules cache: shared mutable
   * state nobody passes is state nobody can see the lifetime of.
   */
  const metrics = createMetrics();

  const alerter = env.ALERT_WEBHOOK_URL
    ? createWebhookAlerter(env.ALERT_WEBHOOK_URL, env.NODE_ENV, app.log)
    : silentAlerter;

  await app.register(errorHandlerPlugin, { alerter, metrics });
  await app.register(helmet, { contentSecurityPolicy: env.NODE_ENV === 'production' });
  await app.register(cors, {
    origin: env.WEB_ORIGIN,
    credentials: true,
    // The plugin's default is GET,HEAD,POST — which makes the browser veto every
    // PATCH/PUT/DELETE at preflight. The signup review step PATCHes, so its absence
    // here surfaced as "could not reach the server" on an API that was up.
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });
  await app.register(cookie);
  // Created here and passed down, never module scope. A per-company cache reachable
  // from module scope is invariant 10's failure mode: company B judged by company
  // A's row, silently.
  const companyCache = createCompanyCache();
  // §6.7: an LRU keyed by company_id, created here and passed down. A module-level
  // singleton would judge one company by another's cutoffs, silently.
  const rulesCache = createRulesCache();
  // Who is still allowed in, remembered for thirty seconds — see accountStatus.service.
  const accountStatus = createAccountStatusCache();

  /**
   * REDIS, AND ONLY WHEN THERE IS MORE THAN ONE OF THIS PROCESS.
   *
   * Two things stop being true the moment a second API instance exists, and both are
   * silent: rate-limit counters are per-process, so the login ceiling doubles behind a
   * round-robin; and a cache eviction reaches only the instance that took the write, so
   * the other serves the previous rules for up to five minutes and derives real
   * attendance against them. See cacheBus.ts.
   *
   * Unset is the supported single-instance mode, not a degraded one — `localBus` is a
   * real implementation, and the in-process rate-limit store is exactly correct for one
   * counter. `loadEnv` refuses the dangerous middle case before we get here.
   *
   * The caches are evicted here rather than replaced: nothing is READ from Redis, so a
   * Redis outage costs cross-instance freshness and nothing else.
   */
  const redis = env.REDIS_URL
    ? createRedisBus(env.REDIS_URL, app.log, (event) => {
        if (event.kind === 'rules') rulesCache.delete(event.companyId);
        else if (event.kind === 'user') forgetAccount(accountStatus, event.companyId, event.userId);
        else companyCache.delete(event.companyId);
      })
    : null;
  const cacheBus = redis?.bus ?? localBus;

  await app.register(rateLimitPlugin, redis ? { redis: redis.client } : {});
  await app.register(tenantContextPlugin, {
    pool,
    statementTimeoutMs: env.PG_STATEMENT_TIMEOUT_MS,
  });

  const storage = overrides.storage ?? createStorage(env);
  const mailer = overrides.mailer ?? createMailer(env, (msg) => app.log.info(msg));

  /**
   * Created here beside the mailer, and given `withCompany` rather than the pool.
   *
   * A send reads the RECIPIENT's devices while the request being served belongs to
   * somebody else — the employee who filed the leave, not the owner being told about it
   * — and prunes rows for people who are making no request at all. `withCompany` is the
   * 'system' context that exists for exactly that (0006), and it is already decorated
   * onto the instance by the time this line runs.
   *
   * Not in `overrides`: unlike the mailer, there is nothing here a test needs to read
   * back. With no VAPID keypair configured — which is the case in every test — this is
   * already an inert object that logs and returns.
   */
  /**
   * The live channel — what tells a console that is OPEN, as push tells a phone that is
   * not. See live.service.ts.
   *
   * It holds one database connection of its own, outside the pool, for as long as the
   * process runs: LISTEN belongs to a session, and a pooled client is handed to somebody
   * else after every query.
   */
  const live = createLive({
    pool,
    // Blank unless DATABASE_URL is a pooler — see LIVE_DATABASE_URL in env.ts.
    connectionString: env.LIVE_DATABASE_URL || env.DATABASE_URL,
    log: (message, meta) => app.log.warn(meta ?? {}, message),
  });

  /*
   * WRAPPED, so every `push.notify` in the route files below also reaches the open
   * consoles — none of those call sites knows this channel exists, and a new one cannot
   * be written that buzzes a phone and forgets the screen.
   */
  const push = withLive(
    createPush(env, {
      withCompany: (companyId, fn) => app.withCompany(companyId, fn),
      log: (message, meta) => app.log.info(meta ?? {}, message),
    }),
    live,
  );

  await app.register(authPlugin, {
    pool,
    companyCache,
    accountStatus,
    jwtSecret: env.JWT_SECRET,
  });

  // The API's own SQLite handle. The sync worker opens its own, in its own process —
  // WAL is what lets both hold the file at once without the reader blocking the
  // writer.
  const outbox = overrides.outboxPath
    ? openOutbox(overrides.outboxPath)
    : openOutbox(env.SQLITE_PATH);
  const writeRouter = new WriteRouter(
    outbox,
    pool,
    (message, err) => app.log.debug({ err }, message),
    // The shared-device alert a flushed punch can raise (0032). `notifyOwner` never
    // rejects — see push.service.ts — so the `void` discards nothing that could matter.
    (companyId, message) => void push.notifyOwner(companyId, message),
  );

  /**
   * Which browser a request came from — the signed `la_device` cookie (0032).
   *
   * One instance, handed to the two places that need it: the sign-in that records the
   * device against a session, and the punch that records it against attendance. Both
   * must agree on the signing key, which is the reason it is built once here rather
   * than derived separately in each route file.
   */
  const devices = createDevices(env.JWT_SECRET, env.NODE_ENV === 'production');

  /** The Vision app's releases and "Update now" (0045). Shared by the app and the console. */
  const appReleases = createAppReleases(pool, env.JWT_SECRET, {
    requireHttps: env.NODE_ENV === 'production',
    log: (message, err) => app.log.warn({ err }, message),
  });

  await app.register(
    async (instance) => {
      // First, so its response hooks cover every route registered after it.
      await appRoutes(instance, { appReleases, devices });
      await authRoutes(instance, { pool, env, mailer, companyCache, storage, devices, push });
      await onboardingRoutes(instance, { pool, env, mailer, push, companyCache });
      await attendanceRoutes(instance, {
        writeRouter,
        rulesCache,
        storage,
        env,
        devices,
        cacheBus,
      });
      await syncRoutes(instance, {
        db: outbox,
        pool,
        instanceCount: env.API_INSTANCES,
        ...(redis ? { redis: redis.client } : {}),
      });
      await officeWifiRoutes(instance, { rulesCache, cacheBus });
      await ownerRoutes(instance, {
        rulesCache,
        companyCache,
        accountStatus,
        storage,
        push,
        env,
        cacheBus,
        live,
        writeRouter,
        devices,
      });
      await subscriptionRoutes(instance, { env });
      await employeeRoutes(instance, { rulesCache, storage, push, env });
      await pushRoutes(instance, { push });
      await liveRoutes(instance, { hub: live.hub });
      await devConsoleRoutes(instance, {
        consolePool,
        // The monitoring panel's liveness ping, outbox depth and Redis state — see the
        // note on `pool` in that file for why the read-only role cannot answer these.
        pool,
        outbox,
        redis: redis?.client,
        metrics,
        companyCache,
        env,
        cacheBus,
        appReleases,
      });
    },
    { prefix: '/api' },
  );

  /**
   * Nightly jobs run in this process (unlike the sync worker, which must not).
   *
   * Off under NODE_ENV=test: cron timers would outlive each test file and keep the
   * process alive, and the jobs are driven directly by their own tests anyway.
   */
  const scheduler =
    env.NODE_ENV === 'test'
      ? null
      : startScheduler({
          pool,
          rulesCache,
          storage,
          // Every run written down, so a job that has been failing for a week is visible
          // on the console's monitoring panel rather than only in the journal.
          jobRuns: createJobRuns(pool, (message, meta) => app.log.warn(meta ?? {}, message)),
          // The nightly sweep is the one job that talks to people — "still at work?" to
          // an employee, and the count of unfinished days to the owner.
          push,
          log: (message, meta) => app.log.info(meta ?? {}, message),
        });

  app.addHook('onClose', async () => {
    // Before the pool below: these are the only sockets that outlive a request.
    await redis?.bus.close();
    await live.close();
    scheduler?.stop();
    outbox.close();
    await pool.end();
    await consolePool.end();
  });

  return { app, pool, outbox };
}

async function main(): Promise<void> {
  const env = loadEnv();
  const { app, pool } = await buildServer(env);

  // Before listening, not after. A process that accepts traffic while isolation is
  // broken has already leaked by the time anyone reads the log line.
  await assertRls(pool);

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  /**
   * On reload, tsx watch starts the replacement before the old process has released
   * the port — on Windows that race reliably kills the new process with EADDRINUSE
   * and leaves the API serving stale code (or nothing). Retrying for a few seconds
   * lets the old listener finish dying instead of losing the reload to it.
   */
  for (let attempt = 1; ; attempt++) {
    try {
      await app.listen({ port: env.API_PORT, host: '0.0.0.0' });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE' && attempt < 20) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }
      throw err;
    }
  }
}

// Only run when executed directly, so tests can import buildServer without listening.
// String-comparing paths breaks on Windows separators; pathToFileURL normalises both.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((err) => {
    process.stderr.write(`Failed to start: ${(err as Error).message}\n`);
    process.exit(1);
  });
}

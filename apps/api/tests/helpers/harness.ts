import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { Client, Pool } from 'pg';
import type { Database as Db } from 'better-sqlite3';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';

import { buildServer } from '../../src/server.js';
import { loadEnv, type Env } from '../../src/env.js';
import { freePort, waitForPostgres } from './postgres.js';

/**
 * Boots a real postgres:16, applies every migration, and builds the actual Fastify
 * app against it. Routes are exercised through app.inject(), so the plugin chain,
 * the error envelope and the RLS transactions are all the real ones — the only thing
 * mocked is the network socket.
 */

const MIGRATIONS_DIR = join(__dirname, '..', '..', 'migrations');
const APP_PASSWORD = 'app_test_password';
const RO_PASSWORD = 'ro_test_password';

/**
 * Real developer-console credentials for the tests.
 *
 * THE HASH IS PRECOMPUTED AND CHECKED IN, deliberately. Hashing 'console-test-password'
 * at the production argon2 parameters costs ~100ms, and startHarness runs once per test
 * FILE — so generating it would add a second and a half to the suite to arrive at a
 * value that is identical every time. It is a fixture for a password that is printed
 * three lines below it; there is nothing here to protect.
 *
 * The TOTP secret is real base32, so tests generate genuine codes through the same
 * `codeForStep` the login verifies with. A stubbed second factor would test nothing.
 */
export const CONSOLE = {
  path: '0123456789abcdef',
  username: 'root',
  password: 'console-test-password',
  passwordHash:
    '$argon2id$v=19$m=65536,t=3,p=1$axSI/vlWiujybmkuCe2AMA$sfu2ag+jG+YHIPnt2dasa+DL+Hl37zxdNghdR/ib/Sg',
  totpSecret: 'FBDFGVPQWCSM5PG2R2UL4WAV7L357JWH',
} as const;

export interface Harness {
  app: FastifyInstance;
  pool: Pool;
  superuser: Client;
  env: Env;
  /** The API's SQLite outbox, for asserting on queued work directly. */
  outbox: Db;
  /** Stops and restarts the PostgreSQL container, keeping the same host port. */
  stopDatabase(): Promise<void>;
  startDatabase(): Promise<void>;
  /** Captures every message the mailer would have sent, so tests can read OTPs. */
  sentMail: { to: string; subject: string; text: string }[];
  /**
   * app.inject() with a distinct source IP per call.
   *
   * The IP rate limiter is real and registered, and inject() otherwise reports every
   * request as 127.0.0.1 — so a suite of 20 login attempts trips LOGIN_LIMIT and
   * every later test fails with 429 for reasons that have nothing to do with what it
   * is testing. Varying the IP isolates each call the way separate users would be.
   *
   * Pass `remoteAddress` explicitly to share one, which is how the limiter itself
   * gets tested.
   */
  inject: FastifyInstance['inject'];
  stop(): Promise<void>;
}

export async function startHarness(): Promise<Harness> {
  // A FIXED host port, not a dynamic one — the mapping is not stable across a
  // stop/restart, and the Phase 4 DoD is specifically about stopping and restarting
  // the database. See helpers/postgres.ts.
  const hostPort = await freePort();

  const container: StartedTestContainer = await new GenericContainer('postgres:16')
    .withEnvironment({ POSTGRES_PASSWORD: 'postgres', POSTGRES_DB: 'liveattendance' })
    .withExposedPorts({ container: 5432, host: hostPort })
    .withWaitStrategy(Wait.forListeningPorts())
    .start();

  const base = {
    host: container.getHost(),
    port: container.getMappedPort(5432),
    database: 'liveattendance',
  };

  const superuserConfig = { ...base, user: 'postgres', password: 'postgres' };
  await waitForPostgres(superuserConfig);

  // Mutable because stopping the container kills this connection; startDatabase
  // replaces it. Exposed through a getter below so callers always see the live one.
  let superuser = new Client(superuserConfig);
  await superuser.connect();

  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    await superuser.query(await readFile(join(MIGRATIONS_DIR, f), 'utf8'));
  }
  await superuser.query(`ALTER ROLE liveattendance_app PASSWORD '${APP_PASSWORD}'`);
  // The console role, and the attributes bootstrap.sql would normally strip. Without
  // NOBYPASSRLS the console's policies would be bypassed and the tests asserting what it
  // cannot see would pass for the wrong reason.
  await superuser.query(`ALTER ROLE liveattendance_ro PASSWORD '${RO_PASSWORD}'`);
  await superuser.query(`ALTER ROLE liveattendance_ro NOSUPERUSER NOBYPASSRLS`);
  await superuser.query(`GRANT CONNECT ON DATABASE liveattendance TO liveattendance_ro`);
  await superuser.query(`
    DO $$ DECLARE t text;
    BEGIN
      FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public'
      LOOP EXECUTE format('ALTER TABLE %I OWNER TO liveattendance_owner', t); END LOOP;
    END $$;
  `);

  const databaseUrl = `postgres://liveattendance_app:${APP_PASSWORD}@${base.host}:${base.port}/liveattendance`;
  const consoleUrl = `postgres://liveattendance_ro:${RO_PASSWORD}@${base.host}:${base.port}/liveattendance`;

  const env = loadEnv({
    NODE_ENV: 'test',
    API_PORT: '4000',
    WEB_ORIGIN: 'http://localhost:3000',
    DATABASE_URL: databaseUrl,
    MIGRATION_DATABASE_URL: databaseUrl,
    PG_POOL_MAX: '10',
    PG_STATEMENT_TIMEOUT_MS: '10000',
    SQLITE_PATH: './.data/test-outbox.db',
    JWT_SECRET: 'j'.repeat(64),
    OTP_PEPPER: 'p'.repeat(32),
    FIELD_ENCRYPTION_KEY: 'a'.repeat(64),
    SMTP_HOST: 'localhost',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: '',
    SMTP_PASSWORD: '',
    SMTP_FROM: 'LiveAttendance <no-reply@example.test>',
    /*
     * A REAL, THROWAWAY VAPID KEYPAIR — generated once for this file and committed,
     * because it authorises nothing. A VAPID public key is handed to Google and Apple by
     * every browser that subscribes, and the private half only signs requests to push
     * services that have never been told about it.
     *
     * Present rather than blank so the push code path is EXERCISED. With these unset the
     * sender short-circuits to a log line, and every test touching a leave request or an
     * approval would be proving the disabled branch works. `setVapidDetails` also
     * validates the pair, so a placeholder string would throw at boot.
     *
     * No test ever reaches a real push service: a send needs a subscription row, and the
     * only rows any suite creates carry endpoints on hosts that do not resolve. The
     * sender swallows the resulting failure by design — see push.service.ts.
     */
    VAPID_PUBLIC_KEY:
      'BEi0r1-frIkL2BpPv0lI-We_YDMy_KpKf4lWv1yyFBzTr00U9y5T764PZZd-CtkuNI42jpY310xPO6fGzZ-NZNM',
    VAPID_PRIVATE_KEY: '_LMz-p4Ti7kWx-fF3q6lYOX5V-C2SqWja0Rtf28yVXI',
    VAPID_SUBJECT: 'mailto:test@example.test',
    DEV_CONSOLE_PATH: CONSOLE.path,
    DEV_CONSOLE_USERNAME: CONSOLE.username,
    DEV_CONSOLE_PASSWORD_HASH: CONSOLE.passwordHash,
    DEV_CONSOLE_TOTP_SECRET: CONSOLE.totpSecret,
    DEV_CONSOLE_IP_ALLOWLIST: '',
    /*
     * The console pool connects as `liveattendance_ro`, whose narrow grants ARE the
     * feature under test — pointing this at the app's URL would make every "the console
     * cannot read attendance" assertion vacuously pass.
     */
    DEV_CONSOLE_DATABASE_URL: consoleUrl,
    S3_ENDPOINT: 'http://127.0.0.1:9000',
    S3_BUCKET: 'test',
    S3_ACCESS_KEY_ID: 'x',
    S3_SECRET_ACCESS_KEY: 'x',
    S3_REGION: 'auto',
    DEFAULT_TIMEZONE: 'Asia/Kolkata',
  } as NodeJS.ProcessEnv);

  // A collecting mailer instead of a real transport. Tests read the OTP from here,
  // which is the only way to drive a flow whose whole point is that the code travels
  // out of band.
  const sentMail: Harness['sentMail'] = [];
  const { app, pool, outbox } = await buildServer(env, {
    // In-memory: each run starts with an empty outbox, and nothing is left on disk
    // for the next run to inherit.
    outboxPath: ':memory:',
    mailer: {
      async send({ to, subject, text }) {
        sentMail.push({ to, subject, text });
      },
    },
  });

  await app.ready();

  // 10.x.y.z, walked forward per call. Deterministic, and far outside any range a
  // real deployment would see.
  let ipSeed = 0;
  const nextIp = () => {
    ipSeed += 1;
    return `10.${(ipSeed >> 16) & 0xff}.${(ipSeed >> 8) & 0xff}.${ipSeed & 0xff}`;
  };

  const inject: FastifyInstance['inject'] = ((opts: Record<string, unknown>) =>
    app.inject({ remoteAddress: nextIp(), ...opts })) as FastifyInstance['inject'];

  return {
    app,
    pool,
    // A getter, not a snapshot: stopDatabase kills the client and startDatabase
    // replaces it, so a captured reference would be a closed connection.
    get superuser() {
      return superuser;
    },
    env,
    sentMail,
    inject,
    outbox,

    /**
     * Really stops PostgreSQL rather than simulating it.
     *
     * The Phase 4 DoD says "stop the Postgres container", and the failure modes that
     * matter — pool connect timeouts, half-open sockets, ECONNREFUSED — are ones a
     * stubbed error cannot reproduce faithfully.
     */
    async stopDatabase() {
      await superuser.end().catch(() => {});
      await container.stop({ remove: false });
    },

    async startDatabase() {
      await container.restart();
      await waitForPostgres(superuserConfig);
      // Reconnect the out-of-band superuser client the tests assert with; the old one
      // died with the container.
      const reconnected = new Client(superuserConfig);
      await reconnected.connect();
      superuser = reconnected;
    },

    async stop() {
      await app.close();
      await superuser.end().catch(() => {});
      await container.stop().catch(() => {});
    },
  };
}

/** Pulls the 6-digit code out of the most recent message to an address. */
export function latestOtpFor(harness: Harness, email: string): string {
  // noUncheckedIndexedAccess is on, so the element is string | undefined.
  for (let i = harness.sentMail.length - 1; i >= 0; i--) {
    const mail = harness.sentMail[i];
    if (!mail || mail.to.toLowerCase() !== email.toLowerCase()) continue;
    const code = /\b(\d{6})\b/.exec(mail.text)?.[1];
    if (code) return code;
  }
  throw new Error(`No OTP was sent to ${email}. Sent so far: ${harness.sentMail.length}`);
}

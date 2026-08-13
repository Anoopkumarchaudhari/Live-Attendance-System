import pg from 'pg';
import type { Env } from '../env.js';

const { Pool, types } = pg;

/**
 * NUMERIC arrives as a JS number by default, which silently destroys money.
 * 21938.71 is not representable in IEEE 754. Keep it a string all the way to
 * decimal.js.
 */
types.setTypeParser(1700, (v) => v);
/** int8 (bigserial, count(*)) likewise overflows Number beyond 2^53. */
types.setTypeParser(20, (v) => v);
/** `date` must stay a plain 'YYYY-MM-DD' day key, not become a local-midnight Date. */
types.setTypeParser(1082, (v) => v);

export function createPool(env: Env, onError?: (err: Error) => void): pg.Pool {
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: env.PG_POOL_MAX,
    // A statement_timeout is also set per transaction in withTenant; this is the
    // backstop for anything that runs outside one.
    statement_timeout: env.PG_STATEMENT_TIMEOUT_MS,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: 'liveattendance-api',
  });

  // Not optional. node-postgres emits 'error' on IDLE clients when the server goes
  // away — a restart, a failover, an admin shutdown (57P01). An 'error' event with no
  // listener is an unhandled EventEmitter error, which terminates the process.
  //
  // So without this handler, restarting PostgreSQL kills the API — during precisely
  // the outage the offline outbox exists to survive. pg removes the dead client from
  // the pool by itself; all this has to do is not crash.
  pool.on('error', (err) => {
    onError?.(err);
  });

  return pool;
}

/**
 * The developer console's own pool, connecting as `liveattendance_ro`.
 *
 * A SEPARATE POOL IS THE POINT, not an implementation detail. What stops the console
 * reading somebody's attendance is not a WHERE clause in a route — it is that this
 * connection has no GRANT on `attendance`, `punches` or `compensation`, so the query
 * fails with 42501 whatever the route asks for. Sharing the API's pool would move that
 * guarantee from the database into the handlers, where it would last until the first
 * person who added a convenient join.
 *
 * TINY, AND WITH A SHORT TIMEOUT. One person uses this console occasionally; two
 * connections is generous. Capping it means a runaway console query cannot starve the
 * pool that punches in a factory's morning shift.
 */
export function createConsolePool(env: Env, onError?: (err: Error) => void): pg.Pool {
  const pool = new Pool({
    connectionString: env.DEV_CONSOLE_DATABASE_URL,
    max: 2,
    statement_timeout: env.PG_STATEMENT_TIMEOUT_MS,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // Distinct in pg_stat_activity, so a slow query can be attributed to the console
    // rather than blamed on the app.
    application_name: 'liveattendance-console',
  });

  pool.on('error', (err) => {
    onError?.(err);
  });

  return pool;
}

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;

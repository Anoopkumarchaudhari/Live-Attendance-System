import type { Database as Db } from 'better-sqlite3';
import type { Pool } from 'pg';
import { pathToFileURL } from 'node:url';

import { loadEnv } from '../env.js';
import { createPool } from '../db/pool.js';
import {
  openOutbox,
  recordSyncFailure,
  recordSyncSuccess,
  type OutboxRow,
} from './sqlite.js';
import { PermanentIntentError, applyIntent } from './intents.js';

/**
 * The drain worker (§4.3).
 *
 * A SEPARATE PROCESS, not a node-cron job inside the API. better-sqlite3 is
 * synchronous: a 200-row batch blocks the Node event loop for its entire duration,
 * so running this in-process would drop requests every 30 seconds — hardest during
 * the 09:00 spike, which is the one window that has to work.
 *
 * Nothing in this file imports the Fastify app. That is the separation, and there is
 * a test asserting it stays that way.
 */

const BATCH_SELECT_LIMIT = 500;
/** Per-company transaction size. Kept small so one company cannot hog a connection. */
const COMPANY_BATCH_SIZE = 50;
const PAUSE_BETWEEN_BATCHES_MS = 25;
const MAX_BACKOFF_MS = 300_000;

/** SQLSTATEs worth retrying. Everything else is a permanent problem with the row. */
const TRANSIENT_CODES = new Set([
  '08000', '08003', '08006', '08001', '08004', // connection exceptions
  '57P01', '57P02', '57P03', // admin shutdown / crash / cannot connect now
  '40001', '40P01', // serialization failure, deadlock
  '53300', '53400', // too many connections, config limit exceeded
  '55P03', // lock not available
  '57014', // statement timeout
]);

function isTransient(err: unknown): boolean {
  // Checked before the SQLSTATE test, not after. Our own errors carry no `code`, and
  // the "no code means driver failure" rule below would otherwise classify a
  // permanently broken row as retryable — so it would defer forever, and its
  // company's backlog would never move past it.
  if (err instanceof PermanentIntentError) return false;

  const code = (err as { code?: string }).code;
  if (code) return TRANSIENT_CODES.has(code);

  // A driver-level failure has no SQLSTATE at all — pool timeouts, ECONNREFUSED,
  // socket resets. Those are the ordinary "database is down" case.
  return true;
}

function groupByCompany(rows: OutboxRow[]): Map<string, OutboxRow[]> {
  const grouped = new Map<string, OutboxRow[]>();
  for (const row of rows) {
    const bucket = grouped.get(row.company_id);
    if (bucket) bucket.push(row);
    else grouped.set(row.company_id, [row]);
  }
  return grouped;
}

/**
 * Round-robin, NOT strict id order.
 *
 * Without this, a company with 1,500 pending punches drains completely before a
 * company with 12 gets a single row — so the small tenant's morning stays broken for
 * as long as the big tenant's backlog takes. Interleaving gives every company a slice
 * of each pass.
 */
function interleave(grouped: Map<string, OutboxRow[]>): { companyId: string; rows: OutboxRow[] }[] {
  return [...grouped.entries()].map(([companyId, rows]) => ({
    companyId,
    rows: rows.slice(0, COMPANY_BATCH_SIZE),
  }));
}

export interface DrainResult {
  attempted: number;
  synced: number;
  failed: number;
  deferred: number;
}

export interface DrainDeps {
  db: Db;
  pool: Pool;
  now?: () => number;
  log?: (message: string, meta?: Record<string, unknown>) => void;
}

/**
 * One pass. Exported so tests can drive it deterministically instead of racing an
 * interval — the loop below is a thin wrapper around this.
 */
export async function drainOnce(deps: DrainDeps): Promise<DrainResult> {
  const { db, pool } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});

  const rows = db
    .prepare(
      `SELECT * FROM outbox
        WHERE status = 'pending' AND next_attempt_at <= ?
        ORDER BY id ASC LIMIT ?`,
    )
    .all(now(), BATCH_SELECT_LIMIT) as OutboxRow[];

  const result: DrainResult = { attempted: rows.length, synced: 0, failed: 0, deferred: 0 };
  if (rows.length === 0) return result;

  const markSynced = db.prepare(`UPDATE outbox SET status = 'synced', synced_at = ? WHERE id = ?`);
  const markFailed = db.prepare(`UPDATE outbox SET status = 'failed', last_error = ? WHERE id = ?`);
  const markBackoff = db.prepare(
    `UPDATE outbox SET attempts = attempts + 1, next_attempt_at = ?, last_error = ? WHERE id = ?`,
  );

  const backoff = (row: OutboxRow, message: string) => {
    // min(2^n * 1000, 300000): 1s, 2s, 4s ... capped at five minutes.
    const delay = Math.min(2 ** row.attempts * 1000, MAX_BACKOFF_MS);
    markBackoff.run(now() + delay, message.slice(0, 500), row.id);
  };

  let sawTransientFailure = false;

  for (const { companyId, rows: batch } of interleave(groupByCompany(rows))) {
    const client = await pool.connect().catch((err: unknown) => {
      // Cannot even get a connection: the database is down. Defer the whole pass
      // rather than burning attempts, which would inflate every row's backoff.
      sawTransientFailure = true;
      for (const row of batch) backoff(row, String((err as Error).message));
      result.deferred += batch.length;
      return null;
    });
    if (!client) continue;

    try {
      await client.query('BEGIN');
      // ONCE per company, not once per row — that is what turns 2,000 queued punches
      // into 20 transactions instead of 2,000.
      //
      // app.role = 'system' is required, not decorative. §4.4 has the drain re-derive
      // the attendance row from all punches for a user+date, and both the SELECT
      // (self_or_owner) and the UPDATE (edit_today_only) are RESTRICTIVE. Without a
      // role, the drain reads zero punches and updates zero rows — silently, since
      // RLS returns an empty result rather than an error. See 0006_sync_context.sql.
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.role', 'system', true)`,
        [companyId],
      );

      for (const row of batch) {
        await applyIntent(client, row.intent, row.payload);
      }

      await client.query('COMMIT');
      const at = now();
      for (const row of batch) markSynced.run(at, row.id);
      result.synced += batch.length;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});

      if (isTransient(err)) {
        sawTransientFailure = true;
        for (const row of batch) backoff(row, String((err as Error).message));
        result.deferred += batch.length;
      } else {
        // A batch is all-or-nothing, so one malformed row would otherwise block this
        // company's entire backlog forever. Isolating row by row is what stops that.
        log('batch failed, isolating rows', { companyId, size: batch.length });
        const isolated = await drainOneByOne(client, batch, {
          markSynced,
          markFailed,
          backoff,
          now,
        });
        result.synced += isolated.synced;
        result.failed += isolated.failed;
        result.deferred += isolated.deferred;
        if (isolated.deferred > 0) sawTransientFailure = true;
      }
    } finally {
      client.release();
    }

    // Yield between companies. The pause is what keeps this process from starving
    // its own SQLite writer, and keeps CPU available for the API on a shared VPS.
    await new Promise((resolve) => setTimeout(resolve, PAUSE_BETWEEN_BATCHES_MS));
  }

  if (sawTransientFailure) {
    recordSyncFailure(db, 'one or more batches deferred');
  } else {
    recordSyncSuccess(db, now());
  }

  return result;
}

interface IsolationDeps {
  markSynced: { run: (at: number, id: number) => unknown };
  markFailed: { run: (error: string, id: number) => unknown };
  backoff: (row: OutboxRow, message: string) => void;
  now: () => number;
}

/**
 * One transaction per row, used only after a batch has already failed.
 *
 *   23505 on client_event_id -> 'synced'. The row is already in PostgreSQL; the
 *                               idempotency key did its job and this is a success.
 *   constraint violation     -> 'failed' + alert. NEVER retried: it fails
 *                               identically forever, and retrying it blocks the queue.
 *   connection error         -> backoff.
 */
async function drainOneByOne(
  client: import('pg').PoolClient,
  batch: OutboxRow[],
  deps: IsolationDeps,
): Promise<{ synced: number; failed: number; deferred: number }> {
  let synced = 0;
  let failed = 0;
  let deferred = 0;

  for (const row of batch) {
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.role', 'system', true)`,
        [row.company_id],
      );
      await applyIntent(client, row.intent, row.payload);
      await client.query('COMMIT');
      deps.markSynced.run(deps.now(), row.id);
      synced += 1;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      const code = (err as { code?: string }).code;

      if (code === '23505') {
        // Already there. Idempotency working, not a failure.
        deps.markSynced.run(deps.now(), row.id);
        synced += 1;
      } else if (err instanceof PermanentIntentError || (code && !isTransient(err))) {
        deps.markFailed.run(String((err as Error).message).slice(0, 500), row.id);
        failed += 1;
      } else {
        deps.backoff(row, String((err as Error).message));
        deferred += 1;
      }
    }
  }

  return { synced, failed, deferred };
}

/** The long-running loop. Only reached when this file is the process entry point. */
async function main(): Promise<void> {
  const env = loadEnv();
  const db = openOutbox(env.SQLITE_PATH);
  const pool = createPool(env);

  const log = (message: string, meta?: Record<string, unknown>) => {
    process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), message, ...meta })}\n`);
  };

  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  log('sync worker started', { interval: env.SYNC_INTERVAL_SECONDS, sqlite: env.SQLITE_PATH });

  while (!stopping) {
    try {
      const result = await drainOnce({ db, pool, log });
      if (result.attempted > 0) log('drain pass', { ...result });
      if (result.failed > 0) {
        // §11 operations: alert on this. A failed row is one a person has to look at,
        // because nothing will retry it.
        log('ALERT: outbox rows permanently failed', { failed: result.failed });
      }
    } catch (err) {
      log('drain pass threw', { error: String((err as Error).message) });
      recordSyncFailure(db, String((err as Error).message));
    }
    await new Promise((resolve) => setTimeout(resolve, env.SYNC_INTERVAL_SECONDS * 1000));
  }

  log('sync worker stopping');
  await pool.end();
  db.close();
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((err) => {
    process.stderr.write(`sync worker failed to start: ${(err as Error).message}\n`);
    process.exit(1);
  });
}

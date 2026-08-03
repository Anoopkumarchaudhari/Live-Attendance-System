import type { FastifyInstance } from 'fastify';
import type { Database as Db } from 'better-sqlite3';
import type { Pool } from 'pg';

import { failedCount, pendingCount, readSyncState } from '../offline/sqlite.js';

interface Options {
  db: Db;
  pool: Pool;
}

/**
 * Sync visibility (§4.5).
 *
 * The header pill reads this: green Synced, orange "3 pending", red Sync error.
 * Operations alerts read the same numbers — outbox depth over 500, five consecutive
 * failures (§11).
 */
export async function syncRoutes(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { db, pool } = opts;

  fastify.get('/sync/status', { preHandler: fastify.requireAuth }, async () => {
    const state = readSyncState(db);
    const outboxDepth = pendingCount(db);
    const failed = failedCount(db);

    // A permanently failed row needs a person, so it outranks a transient backlog.
    const status =
      failed > 0 || state.consecutive_failures >= 5
        ? 'error'
        : outboxDepth > 0
          ? 'pending'
          : 'synced';

    return {
      state: status,
      outboxDepth,
      failed,
      lastSuccessAt: state.last_success_at ? new Date(state.last_success_at).toISOString() : null,
      consecutiveFailures: state.consecutive_failures,
      lastError: state.last_error,
    };
  });

  /**
   * "Retry now" behind the pill. Clears the backoff so the next drain pass picks
   * everything up immediately, rather than waiting out an exponential delay that a
   * person has just told us is stale information.
   *
   * Deliberately does not drain inline: better-sqlite3 is synchronous and a large
   * batch would block the event loop, which is the whole reason the worker is a
   * separate process.
   */
  fastify.post('/sync/retry', { preHandler: fastify.requireAuth }, async () => {
    const { changes } = db
      .prepare(`UPDATE outbox SET next_attempt_at = 0 WHERE status = 'pending'`)
      .run();
    return { requeued: changes };
  });

  /**
   * Health, extended with what §11 says to alert on: database reachability, outbox
   * depth, and last successful sync.
   */
  fastify.get('/health', async () => {
    let database = false;
    try {
      await pool.query('SELECT 1');
      database = true;
    } catch {
      database = false;
    }

    const state = readSyncState(db);
    return {
      ok: true,
      database,
      outboxDepth: pendingCount(db),
      failed: failedCount(db),
      lastSyncAt: state.last_success_at ? new Date(state.last_success_at).toISOString() : null,
    };
  });
}

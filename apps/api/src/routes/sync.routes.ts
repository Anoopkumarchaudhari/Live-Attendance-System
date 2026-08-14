import type { FastifyInstance } from 'fastify';
import type { Database as Db } from 'better-sqlite3';
import type { Pool } from 'pg';

import { failedCount, pendingCount, readSyncState } from '../offline/sqlite.js';
import { byUser } from '../plugins/rateLimit.plugin.js';

/** A person pressing "retry now" needs a handful a minute; a script wants thousands. */
const RETRY_LIMIT = byUser(6, 60_000);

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

  /**
   * `requireAuth` rather than `requireApproved`, deliberately — every console shell
   * renders the pill, including a delegate's (whom `requireApproved` refuses outright)
   * and a pending employee's status page. What it returns is operational metadata about
   * this PROCESS's outbox, not any tenant's records: depths, counts and a last-error
   * string. Nothing here names a company or a person.
   */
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
  /**
   * `requireApproved`, NOT `requireAuth` — and a limiter on top.
   *
   * THE OUTBOX IS PROCESS-WIDE. This statement clears the backoff on every company's
   * queued writes, not the caller's; there is no tenant predicate to add, because the
   * table has no company column to filter on at this layer. That makes the guard the
   * whole control, and `requireAuth` was the wrong one: it admits an account whose
   * status is still `pending` — somebody who has asked to join a company and been
   * approved by nobody — and §3.5's rule is that such an account reaches nothing but
   * its own status page. It admits a delegate too, whose entire contract is that they
   * can view and not change.
   *
   * The limit is the second half. Clearing the backoff repeatedly is a retry storm
   * across every tenant in the deployment, and a person pressing "retry now" needs
   * this a handful of times a minute at most.
   */
  fastify.post(
    '/sync/retry',
    { preHandler: fastify.requireApproved, config: { rateLimit: RETRY_LIMIT } },
    async () => {
      const { changes } = db
        .prepare(`UPDATE outbox SET next_attempt_at = 0 WHERE status = 'pending'`)
        .run();
      return { requeued: changes };
    },
  );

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

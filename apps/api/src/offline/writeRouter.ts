import type { Database as Db } from 'better-sqlite3';
import type { Pool } from 'pg';
import {
  INTENT_PUNCH_RECORD,
  applyIntent,
  type IntentOutcome,
  type PunchRecordPayload,
} from './intents.js';
import type { PushMessage } from '../services/push.service.js';

/**
 * The write router (§4.2).
 *
 *   1. INSERT into outbox, status 'pending'  (synchronous, cannot fail on a healthy disk)
 *   2. upsert attendance_mirror so reads in this process see it immediately
 *   3. RETURN to caller  <- the punch is now durable
 *   4. fire-and-forget flush: success -> 'synced', failure -> leave 'pending'
 *
 * INVARIANT 3: a punch is durable before the HTTP response returns. SQLite insert
 * first, PostgreSQL second, always. Step 3 is the commitment point — everything after
 * it is opportunistic, and the drain worker is the safety net if it does not happen.
 */

export interface EnqueueContext {
  companyId: string;
  userId: string;
  role: string;
}

export interface EnqueueResult {
  outboxId: number;
  /** False when the row is still pending — the caller reports this as `queued`. */
  synced: boolean;
  duplicate: boolean;
}

export class WriteRouter {
  constructor(
    private readonly db: Db,
    private readonly pool: Pool,
    private readonly onError: (message: string, err: unknown) => void,
    /**
     * Sends the owner a push an intent asked for — today, only the shared-device alert
     * (0032). Called AFTER the flush has committed and never awaited, so it can neither
     * hold a punch up nor undo one. Optional: with nothing passed the alert is still
     * stored for the owner's Notifications screen, and only the lock-screen nudge is lost.
     */
    private readonly notifyOwner?: (companyId: string, message: PushMessage) => void,
  ) {}

  /**
   * Records a punch durably and returns as soon as it is on disk.
   *
   * Deliberately not async up to the point of return: better-sqlite3 is synchronous,
   * so by the time this function has built its result the row is committed. Awaiting
   * a promise here would open a window where the process could die between "accepted"
   * and "written".
   */
  enqueuePunch(ctx: EnqueueContext, payload: PunchRecordPayload): EnqueueResult {
    const now = Date.now();

    const existing = this.db
      .prepare(`SELECT id, status FROM outbox WHERE client_event_id = ?`)
      .get(payload.clientEventId) as { id: number; status: string } | undefined;

    if (existing) {
      // A retried request — the phone resending after a flaky response. Same event
      // id, so it is the same punch, and re-queueing it would double the person's day.
      return { outboxId: existing.id, synced: existing.status === 'synced', duplicate: true };
    }

    const info = this.db
      .prepare(
        `INSERT INTO outbox
           (company_id, user_id, role, intent, payload, client_event_id,
            status, next_attempt_at, created_at, face_descriptor_hash)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
      )
      .run(
        ctx.companyId,
        ctx.userId,
        ctx.role,
        INTENT_PUNCH_RECORD,
        JSON.stringify(payload),
        payload.clientEventId,
        now,
        // Duplicated out of the payload so `seenDescriptor` can be an indexed lookup
        // rather than a scan that JSON-parses every queued row.
        payload.faceDescriptorHash ?? null,
      );

    const outboxId = Number(info.lastInsertRowid);

    this.upsertMirror(ctx.companyId, payload.userId, payload.workDate, payload);

    // Step 4. Not awaited: the caller already has a durable punch, and making them
    // wait on PostgreSQL would reintroduce exactly the latency the outbox removes.
    void this.flush(outboxId).catch((err) => this.onError('outbox flush failed', err));

    return { outboxId, synced: false, duplicate: false };
  }

  /**
   * Has this exact embedding already been queued for this user?
   *
   * THE OTHER HALF OF THE REPLAY CHECK. PostgreSQL holds every punch that has drained;
   * this holds the ones that have not, and between them they cover the whole history.
   * Consulting only PostgreSQL leaves a window — every punch is durable HERE before the
   * response returns and lands there when the drain runs — and during an outage that
   * window is the entire outage, which is precisely when replaying a captured scan is
   * most attractive.
   *
   * Synchronous, like everything else better-sqlite3 does, so it costs an indexed
   * lookup on the punch path and cannot itself fail on a healthy disk. Rows are kept
   * after syncing, so this stays true until the outbox is pruned.
   */
  seenDescriptor(userId: string, hash: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 FROM outbox
          WHERE user_id = ? AND face_descriptor_hash = ?
          LIMIT 1`,
      )
      .get(userId, hash);
    return row !== undefined;
  }

  /**
   * The punches this process has mirrored for one person's day, drained or not.
   *
   * FOR THE CARD SCANNER'S "WHICH WAY IS THIS" QUESTION. A scan decides check-in or
   * check-out from the day so far, and the day so far has two halves: what PostgreSQL
   * holds, and what is durable here but not yet flushed. The flush is fast but not
   * awaited, so the second read of a card held up for three seconds would otherwise
   * find an empty day in PostgreSQL and check the person straight back out again.
   *
   * Per process, like the mirror itself: on a second instance the window is the flush
   * latency, which the scan's two-minute minimum gap is wide enough to cover.
   */
  mirroredPunches(
    companyId: string,
    userId: string,
    workDate: string,
  ): { punchType: 'in' | 'out'; punchedAt: string; clientEventId: string }[] {
    const row = this.db
      .prepare(
        `SELECT row_json FROM attendance_mirror
          WHERE company_id = ? AND user_id = ? AND work_date = ?`,
      )
      .get(companyId, userId, workDate) as { row_json: string } | undefined;
    if (!row) return [];
    const parsed = JSON.parse(row.row_json) as { punches?: unknown[] };
    const punches = Array.isArray(parsed.punches) ? parsed.punches : [];
    return punches.flatMap((entry) => {
      const p = entry as { punchType?: unknown; punchedAt?: unknown; clientEventId?: unknown };
      return (p.punchType === 'in' || p.punchType === 'out') &&
        typeof p.punchedAt === 'string' &&
        typeof p.clientEventId === 'string'
        ? [{ punchType: p.punchType, punchedAt: p.punchedAt, clientEventId: p.clientEventId }]
        : [];
    });
  }

  /**
   * Mirrors the day so this process can answer reads while PostgreSQL is unreachable.
   * Best-effort and derived — the outbox is the record of truth, this is a cache.
   */
  private upsertMirror(
    companyId: string,
    userId: string,
    workDate: string,
    payload: PunchRecordPayload,
  ): void {
    const row = this.db
      .prepare(
        `SELECT row_json FROM attendance_mirror
          WHERE company_id = ? AND user_id = ? AND work_date = ?`,
      )
      .get(companyId, userId, workDate) as { row_json: string } | undefined;

    const current = row
      ? (JSON.parse(row.row_json) as { punches?: unknown[] })
      : { companyId, userId, workDate, punches: [] as unknown[] };

    const punches = Array.isArray(current.punches) ? current.punches : [];
    punches.push({
      punchType: payload.punchType,
      punchedAt: payload.punchedAt,
      clientEventId: payload.clientEventId,
      flagged: payload.flagged,
    });

    this.db
      .prepare(
        `INSERT INTO attendance_mirror (company_id, user_id, work_date, row_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (company_id, user_id, work_date) DO UPDATE
           SET row_json = excluded.row_json, updated_at = excluded.updated_at`,
      )
      .run(companyId, userId, workDate, JSON.stringify({ ...current, punches }), Date.now());
  }

  /** Opportunistic single-row push. Failure is fine — the drain worker retries. */
  private async flush(outboxId: number): Promise<void> {
    const row = this.db
      .prepare(`SELECT * FROM outbox WHERE id = ? AND status = 'pending'`)
      .get(outboxId) as
      | { id: number; company_id: string; intent: string; payload: string }
      | undefined;
    if (!row) return;

    let outcome: IntentOutcome;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Same system context as the drain — the inline flush does exactly the same
      // work, so it needs exactly the same visibility. See 0006_sync_context.sql.
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.role', 'system', true)`,
        [row.company_id],
      );
      outcome = await applyIntent(client, row.intent, row.payload);
      await client.query('COMMIT');

      this.db
        .prepare(`UPDATE outbox SET status = 'synced', synced_at = ? WHERE id = ?`)
        .run(Date.now(), row.id);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      // Left 'pending' on purpose. The drain worker owns retry policy; duplicating
      // backoff logic here would mean two schedulers disagreeing about one row.
      this.db
        .prepare(`UPDATE outbox SET last_error = ? WHERE id = ?`)
        .run(String((err as Error).message).slice(0, 500), row.id);
      throw err;
    } finally {
      client.release();
    }

    /*
     * OUTSIDE THE TRY, deliberately. By here the punch is committed and marked synced,
     * so nothing below may be able to reach the catch above — it would record a
     * `last_error` against a row that succeeded. And only now, with the punch and the
     * stored notification both committed: a push must never describe something a
     * rollback could still take back.
     */
    if (outcome.warning) this.onError(outcome.warning, null);
    if (outcome.ownerAlert) this.notifyOwner?.(row.company_id, outcome.ownerAlert);
  }
}

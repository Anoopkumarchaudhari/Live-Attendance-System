import { z } from 'zod';
import type { PoolClient } from 'pg';
import { deriveDayStatus, type DerivationRules } from '../services/attendance.service.js';

/**
 * Queued work, expressed as intent rather than as captured SQL.
 *
 * Each intent knows how to apply itself against a PostgreSQL client that already has
 * app.company_id set. Everything here runs inside the drain's per-company
 * transaction, so nothing may open its own.
 */

export const PunchRecordPayload = z.object({
  userId: z.string().uuid(),
  workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  punchType: z.enum(['in', 'out']),
  punchedAt: z.string(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  accuracyM: z.number().nullable(),
  distanceM: z.number().nullable(),
  flagged: z.boolean(),
  photoKey: z.string().nullable(),
  photoExpiresAt: z.string().nullable(),
  deviceHash: z.string().nullable(),
  // Client-reported face scores. Nullable: the check is off unless the owner turns
  // it on, and a punch queued before enrolment must still drain.
  faceSimilarity: z.number().nullable().optional(),
  faceLiveness: z.number().nullable().optional(),
  faceAntispoof: z.number().nullable().optional(),
  /**
   * Whether the SERVER compared this face against the user's stored template.
   *
   * Three states, and the third is why it is nullable rather than defaulted: TRUE it
   * was checked and matched, FALSE it was accepted during a database outage without
   * being checked, NULL this user has no template so no check applied. Defaulting the
   * outage case to either of the others would erase the distinction an owner needs.
   */
  faceVerified: z.boolean().nullable().optional(),
  /**
   * SHA-256 of the submitted embedding — see 0014.
   *
   * Carried on the payload rather than computed at drain time because the drain must
   * store what the ONLINE path already checked. Recomputing would be identical work
   * for an identical answer; passing it keeps one definition of the hash.
   */
  faceDescriptorHash: z.string().nullable().optional(),
  /**
   * The employee's own account of arriving late, given at the door.
   *
   * On the payload rather than written by the route because the punch that needs
   * explaining may not reach PostgreSQL for hours — invariant 3 — and an explanation
   * that only survives when the database happens to be up is not one that can be
   * required. Nullable and optional: most punches are not late, and a punch queued
   * before this existed must still drain.
   */
  lateReason: z.string().nullable().optional(),
  source: z.string(),
  clientEventId: z.string().uuid(),
  /**
   * Snapshotted at capture time, not at drain time. Invariant 4: historic attendance
   * is immutable with respect to rule changes, so a punch queued on Tuesday must be
   * judged by Tuesday's rules even if it drains on Thursday after an edit.
   */
  rulesSnapshot: z.record(z.string(), z.unknown()),
});

export type PunchRecordPayload = z.infer<typeof PunchRecordPayload>;

export const INTENT_PUNCH_RECORD = 'punch.record';

/**
 * Derives the attendance row's punch-dependent fields from the full punch set.
 *
 * §4.4: "Derivation is a pure function of the punch set, so it converges regardless
 * of arrival order." That is what makes conflict resolution work — a punch arriving
 * late still produces the same row as if it had arrived on time, because the row is
 * recomputed from scratch rather than incrementally patched.
 */
export interface DerivedAttendance {
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  liveStatus: 'not_started' | 'live' | 'checked_out';
}

export function deriveFromPunches(
  punches: { punch_type: 'in' | 'out'; punched_at: Date | string }[],
): DerivedAttendance {
  const ordered = [...punches].sort(
    (a, b) => new Date(a.punched_at).getTime() - new Date(b.punched_at).getTime(),
  );

  const ins = ordered.filter((p) => p.punch_type === 'in');
  const outs = ordered.filter((p) => p.punch_type === 'out');

  const firstPunchIn = ins[0];
  const lastPunchOut = outs[outs.length - 1];
  const firstIn = firstPunchIn ? new Date(firstPunchIn.punched_at).toISOString() : null;
  const lastOut = lastPunchOut ? new Date(lastPunchOut.punched_at).toISOString() : null;

  // Pair each 'in' with the next 'out' after it. Unpaired trailing 'in' means the
  // person is still live and contributes no completed minutes; a stray 'out' with no
  // preceding 'in' is ignored rather than counted as negative time.
  let workedMs = 0;
  let openIn: number | null = null;
  for (const punch of ordered) {
    const at = new Date(punch.punched_at).getTime();
    if (punch.punch_type === 'in') {
      if (openIn === null) openIn = at;
    } else if (openIn !== null) {
      workedMs += Math.max(0, at - openIn);
      openIn = null;
    }
  }

  const liveStatus = ordered.length === 0 ? 'not_started' : openIn !== null ? 'live' : 'checked_out';

  return {
    firstIn,
    lastOut,
    workedMinutes: Math.floor(workedMs / 60_000),
    liveStatus,
  };
}

/**
 * Applies a punch to PostgreSQL: upsert the day, insert the punch, re-derive the day.
 *
 * The client already has app.company_id set. It must NOT open a transaction — the
 * caller batches many of these into one, which is what turns 2,000 queued punches
 * into 20 transactions instead of 2,000.
 *
 * Returns false when the punch was already present (23505 on client_event_id), which
 * is the idempotency guarantee doing its job rather than an error.
 */
export async function applyPunchRecord(
  client: PoolClient,
  payload: PunchRecordPayload,
): Promise<boolean> {
  // 'present' is a placeholder only for the INSERT — day_status is derived properly
  // below, once the full punch set for the day is known. It cannot be derived here
  // because the first punch of the day is not enough to judge the day.
  const { rows: attendanceRows } = await client.query<{ id: string }>(
    `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
     VALUES (current_setting('app.company_id')::uuid, $1, $2, 'present', $3::jsonb)
     ON CONFLICT (company_id, user_id, work_date) DO UPDATE
       SET updated_at = now()
     RETURNING id`,
    [payload.userId, payload.workDate, JSON.stringify(payload.rulesSnapshot)],
  );

  const attendanceId = attendanceRows[0]?.id;
  if (!attendanceId) throw new Error('attendance upsert returned no id');

  const { rowCount } = await client.query(
    `INSERT INTO punches
       (company_id, attendance_id, user_id, punch_type, punched_at, lat, lng,
        accuracy_m, distance_m, flagged, photo_key, photo_expires_at, device_hash,
        source, client_event_id, face_similarity, face_liveness, face_antispoof,
        face_verified, face_descriptor_hash)
     VALUES (current_setting('app.company_id')::uuid, $1, $2, $3, $4, $5, $6, $7, $8,
             $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
     ON CONFLICT (client_event_id) DO NOTHING`,
    [
      attendanceId,
      payload.userId,
      payload.punchType,
      payload.punchedAt,
      payload.lat,
      payload.lng,
      payload.accuracyM,
      payload.distanceM,
      payload.flagged,
      payload.photoKey,
      payload.photoExpiresAt,
      payload.deviceHash,
      payload.source,
      payload.clientEventId,
      payload.faceSimilarity ?? null,
      payload.faceLiveness ?? null,
      payload.faceAntispoof ?? null,
      payload.faceVerified ?? null,
      payload.faceDescriptorHash ?? null,
    ],
  );

  const inserted = (rowCount ?? 0) > 0;

  /**
   * The reason the person gave for being late, landing with the punch that needs it.
   *
   * DO NOTHING, not DO UPDATE, and it is the same rule the UPDATE below obeys about
   * edit_* columns: a sync never overwrites what a human wrote later. A punch can sit
   * in the outbox for hours, and by the time it drains the employee may have corrected
   * their wording through /me/attendance/:id/late-reason — replaying the queued text
   * over the top of that would silently undo an edit they watched succeed.
   *
   * So the punch WRITES the first reason for a day and the edit route owns every one
   * after it. One row per day either way, which is what UNIQUE(attendance_id) says.
   */
  if (payload.lateReason) {
    await client.query(
      `INSERT INTO late_reasons (company_id, attendance_id, user_id, work_date, reason)
       VALUES (current_setting('app.company_id')::uuid, $1, $2, $3, $4)
       ON CONFLICT (attendance_id) DO NOTHING`,
      [attendanceId, payload.userId, payload.workDate, payload.lateReason],
    );
  }

  // Re-derive from every punch for that user and date, not just this one. Order of
  // arrival then stops mattering: a punch that drains out of sequence still lands the
  // row on the same values.
  const { rows: allPunches } = await client.query<{
    punch_type: 'in' | 'out';
    punched_at: Date;
  }>(
    `SELECT punch_type, punched_at FROM punches
      WHERE user_id = $1 AND attendance_id = $2 ORDER BY punched_at ASC`,
    [payload.userId, attendanceId],
  );

  // §6.1 proper, not just the punch arithmetic. Holiday and approved leave both
  // outrank punches in the precedence chain, so they have to be read here — a person
  // who punches on a public holiday is on a holiday, not present.
  const { rows: holidays } = await client.query<{ name: string }>(
    `SELECT name FROM holidays WHERE holiday_date = $1`,
    [payload.workDate],
  );

  const { rows: leaves } = await client.query<{
    status: 'pending' | 'approved' | 'rejected';
    leave_type: 'paid' | 'unpaid' | 'sick';
  }>(
    `SELECT status, leave_type FROM leave_requests
      WHERE user_id = $1 AND status = 'approved'
        AND $2::date BETWEEN from_date AND to_date
      LIMIT 1`,
    [payload.userId, payload.workDate],
  );

  // The rules FROZEN ONTO THIS ROW, not today's rules (invariant 4). A cutoff change
  // in August must not re-derive July, and a punch queued offline on Tuesday must be
  // judged by Tuesday's rules even if it drains on Thursday.
  const rules = rulesFromSnapshot(payload.rulesSnapshot);

  const derived = deriveDayStatus({
    workDate: payload.workDate,
    rules,
    punches: allPunches.map((p) => ({ punchType: p.punch_type, punchedAt: p.punched_at })),
    leave: leaves[0] ? { status: leaves[0].status, leaveType: leaves[0].leave_type } : null,
    holiday: holidays[0] ?? null,
  });

  // edit_* columns are deliberately absent from this UPDATE. §4.4: an owner's edit is
  // never overwritten by a sync, so a late-arriving punch must not silently discard
  // a correction the owner already made and signed with a reason.
  await client.query(
    `UPDATE attendance
        SET first_in = $1, last_out = $2, worked_minutes = $3,
            live_status = $4, day_status = $5, is_late = $6, late_by_minutes = $7,
            updated_at = now()
      WHERE id = $8`,
    [
      derived.firstIn,
      derived.lastOut,
      derived.workedMinutes,
      derived.liveStatus,
      derived.dayStatus,
      derived.isLate,
      derived.lateByMinutes,
      attendanceId,
    ],
  );

  return inserted;
}

/**
 * Reads a stored rules_snapshot back into the shape deriveDayStatus needs.
 *
 * Tolerant of an incomplete snapshot: rows written before the snapshot carried the
 * full rule set still have to derive to something, and defaulting to the schema
 * defaults is better than throwing on the durability path and stranding a punch in
 * the outbox forever.
 */
function rulesFromSnapshot(snapshot: Record<string, unknown>): DerivationRules {
  const asNumberArray = (value: unknown): number[] =>
    Array.isArray(value) ? value.filter((v): v is number => typeof v === 'number') : [0];
  const asTime = (value: unknown, fallback: string): string =>
    typeof value === 'string' && /^\d{2}:\d{2}/.test(value) ? value.slice(0, 5) : fallback;
  const asInt = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;

  return {
    weekOffDays: asNumberArray(snapshot.weekOffDays),
    halfDayAfter: asTime(snapshot.halfDayAfter, '09:15'),
    absentAfter: asTime(snapshot.absentAfter, '13:00'),
    minFullDayMinutes: asInt(snapshot.minFullDayMinutes, 480),
    minHalfDayMinutes: asInt(snapshot.minHalfDayMinutes, 240),
    // The one field with no safe default — a wrong zone shifts arrival times by
    // hours and turns punctual people into half days.
    timezone: typeof snapshot.timezone === 'string' ? snapshot.timezone : 'UTC',
  };
}

export async function applyIntent(
  client: PoolClient,
  intent: string,
  rawPayload: string,
): Promise<boolean> {
  switch (intent) {
    case INTENT_PUNCH_RECORD:
      return applyPunchRecord(client, PunchRecordPayload.parse(JSON.parse(rawPayload)));
    default:
      // An unknown intent is a permanent failure, not a transient one. Retrying it
      // forever would block the company's whole backlog behind a row that can never
      // succeed.
      throw new PermanentIntentError(`Unknown outbox intent: ${intent}`);
  }
}

export class PermanentIntentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentIntentError';
  }
}

import { z } from 'zod';
import type { PoolClient } from 'pg';
import {
  OVERTIME_DEFAULTS,
  deriveDayStatus,
  isBeforeNightCutoff,
  previousDate,
  type DerivationRules,
  type StatusOverride,
} from '../services/attendance.service.js';
import { flagSharedDevicePunch } from '../services/deviceWatch.service.js';
import type { PushMessage } from '../services/push.service.js';

/**
 * Queued work, expressed as intent rather than as captured SQL.
 *
 * Each intent knows how to apply itself against a PostgreSQL client that already has
 * app.company_id set. Everything here runs inside the drain's per-company
 * transaction, so nothing may open its own.
 */

/**
 * What applying one intent produced, beyond the rows it wrote.
 *
 * An intent runs inside somebody else's transaction, so anything that must happen AFTER
 * the commit — a push, a log line — cannot happen here. It is handed back instead, and
 * the two callers (the API's inline flush and the drain worker) act on it once their
 * transaction has landed.
 */
export interface IntentOutcome {
  /**
   * False when the punch was already present (23505 on client_event_id), which is the
   * idempotency guarantee doing its job rather than an error.
   */
  inserted: boolean;
  /** A push for the company's owner, to send once the transaction has committed. */
  ownerAlert: PushMessage | null;
  /**
   * Set when the shared-device check failed and was skipped. The punch is unaffected —
   * see `watchDevice` — but a check that has quietly stopped running is exactly the
   * kind of thing nobody notices, so the caller is given something to log.
   */
  warning: string | null;
}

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
 * `inserted` comes back false when the punch was already present (23505 on
 * client_event_id), which is the idempotency guarantee doing its job rather than an
 * error. See IntentOutcome for the rest of what is returned.
 */
/**
 * WHICH DAY DOES THIS PUNCH BELONG TO?
 *
 * The punch route files every punch under the calendar date it happened on (§6.4), and
 * for a 09:00-to-18:00 world that is the whole of the question. It is wrong for exactly
 * one case, and it is the case this feature exists for: a shift that starts on Thursday
 * and ends at 01:00 on Friday.
 *
 * Filed by the calendar, that check-out lands on FRIDAY — and the damage is to both
 * days at once. Thursday keeps an unclosed check-in, so it reports `00:00` worked and
 * stays `live` for ever; Friday gets a row with a departure and no arrival, which
 * derives to `absent`. One night shift, two broken days, and no punch anywhere is wrong.
 *
 * So the rule is: A PUNCH BELONGS TO THE SHIFT THAT WAS OPEN, not to the date on the
 * clock. A check-out before the night cut-off, from somebody whose previous day is still
 * running, attaches to that day.
 *
 * WHY IT IS DECIDED HERE AND NOT ON THE PUNCH ROUTE. The route must keep working while
 * PostgreSQL is unreachable — invariant 3, a punch made in a basement still records —
 * and "is this person's previous day still open" is a database question. The drain
 * always has a database by definition. The instant recorded on the punch is untouched
 * either way; only which day's row it hangs from is decided here, which is also the only
 * thing derivation cares about.
 *
 * IT CANNOT RUN AWAY WITH ITSELF. Three separate clauses bound it: check-outs only, one
 * day back only, and only onto a day still `live`. A person who genuinely starts work at
 * 05:00 is past the cut-off and gets their own day, and a stale `live` row cannot linger
 * to catch a punch days later because the night job closes every open shift at the
 * cut-off.
 */
async function resolveShiftDate(
  client: PoolClient,
  payload: PunchRecordPayload,
  rules: DerivationRules,
): Promise<string> {
  if (payload.punchType !== 'out') return payload.workDate;

  const cutoff = rules.nightCutoff ?? OVERTIME_DEFAULTS.nightCutoff;
  if (!isBeforeNightCutoff(payload.punchedAt, rules.timezone, cutoff)) {
    return payload.workDate;
  }

  const yesterday = previousDate(payload.workDate);
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM attendance
      WHERE user_id = $1 AND work_date = $2::date AND live_status = 'live'`,
    [payload.userId, yesterday],
  );

  return rows.length > 0 ? yesterday : payload.workDate;
}

/**
 * The shared-device check, fenced off so it can never cost anybody a punch.
 *
 * A SAVEPOINT, because of what the alternative does. Everything in `applyPunchRecord`
 * shares one transaction, so an error anywhere in it aborts the lot — and the drain
 * treats a non-transient failure as a broken ROW, marks the punch 'failed' and never
 * retries it. A typo in a fraud check would then be silently deleting people's
 * attendance, which is a worse failure than the fraud.
 *
 * So the check gets its own savepoint. If it throws, only its own writes are undone, the
 * punch stands, and the reason travels back as `warning`. Nothing is lost for good: the
 * check re-reads the whole day on every later punch from the same phone, so the flags
 * it missed are written the next time it runs cleanly.
 *
 * If the ROLLBACK TO itself fails the connection has gone, and that error is left to
 * propagate — it is the ordinary "database is down" case the caller already retries.
 */
async function watchDevice(
  client: PoolClient,
  punch: { userId: string; deviceHash: string; workDate: string },
): Promise<Pick<IntentOutcome, 'ownerAlert' | 'warning'>> {
  await client.query('SAVEPOINT device_watch');
  try {
    const ownerAlert = await flagSharedDevicePunch(client, punch);
    await client.query('RELEASE SAVEPOINT device_watch');
    return { ownerAlert, warning: null };
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT device_watch');
    return {
      ownerAlert: null,
      warning: `shared-device check skipped: ${String((err as Error).message)}`,
    };
  }
}

export async function applyPunchRecord(
  client: PoolClient,
  payload: PunchRecordPayload,
): Promise<IntentOutcome> {
  /*
   * The punch's OWN rules decide the boundary, because they are the ones that were in
   * force when somebody pressed the button — a cut-off the owner moves on Thursday
   * afternoon must not change where Wednesday night's punch lands.
   */
  const punchRules = rulesFromSnapshot(payload.rulesSnapshot);
  const workDate = await resolveShiftDate(client, payload, punchRules);

  // 'present' is a placeholder only for the INSERT — day_status is derived properly
  // below, once the full punch set for the day is known. It cannot be derived here
  // because the first punch of the day is not enough to judge the day.
  const { rows: attendanceRows } = await client.query<{
    id: string;
    rules_snapshot: Record<string, unknown>;
    status_override: StatusOverride | null;
  }>(
    `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
     VALUES (current_setting('app.company_id')::uuid, $1, $2, 'present', $3::jsonb)
     ON CONFLICT (company_id, user_id, work_date) DO UPDATE
       SET updated_at = now()
     RETURNING id, rules_snapshot, status_override`,
    [payload.userId, workDate, JSON.stringify(payload.rulesSnapshot)],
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
      [attendanceId, payload.userId, workDate, payload.lateReason],
    );
  }

  // Re-derive from every punch for that user and date, not just this one. Order of
  // arrival then stops mattering: a punch that drains out of sequence still lands the
  // row on the same values.
  const { rows: allPunches } = await client.query<{
    punch_type: 'in' | 'out';
    punched_at: Date;
    flagged: boolean;
  }>(
    // `flagged` — whether the punch landed outside the geofence. Derivation reads it on
    // the LAST CHECK-OUT only, and it is what stops a 02:00 tap from somebody's bed
    // being paid as five hours of work. See PunchLike.flagged.
    `SELECT punch_type, punched_at, flagged FROM punches
      WHERE user_id = $1 AND attendance_id = $2 ORDER BY punched_at ASC`,
    [payload.userId, attendanceId],
  );

  // §6.1 proper, not just the punch arithmetic. Holiday and approved leave both
  // outrank punches in the precedence chain, so they have to be read here — a person
  // who punches on a public holiday is on a holiday, not present.
  const { rows: holidays } = await client.query<{ name: string }>(
    `SELECT name FROM holidays WHERE holiday_date = $1`,
    [workDate],
  );

  const { rows: leaves } = await client.query<{
    status: 'pending' | 'approved' | 'rejected';
    leave_type: 'paid' | 'unpaid' | 'sick';
  }>(
    `SELECT status, leave_type FROM leave_requests
      WHERE user_id = $1 AND status = 'approved'
        AND $2::date BETWEEN from_date AND to_date
      LIMIT 1`,
    [payload.userId, workDate],
  );

  /*
   * The rules FROZEN ONTO THIS ROW, not today's rules (invariant 4). A cutoff change in
   * August must not re-derive July, and a punch queued offline on Tuesday must be judged
   * by Tuesday's rules even if it drains on Thursday.
   *
   * READ BACK FROM THE ROW rather than taken from the payload, which is a change and a
   * correction. The two are identical for an ordinary same-day punch — the row's
   * snapshot was written by the first punch of that day — and they differ for exactly
   * the case above: a check-out at 01:00 attaches to YESTERDAY, and yesterday must be
   * judged by yesterday's rules rather than by the ones the small hours were punched
   * under.
   */
  const rules = rulesFromSnapshot(attendanceRows[0]?.rules_snapshot ?? payload.rulesSnapshot);

  const derived = deriveDayStatus({
    workDate,
    rules,
    punches: allPunches.map((p) => ({
      punchType: p.punch_type,
      punchedAt: p.punched_at,
      flagged: p.flagged,
    })),
    leave: leaves[0] ? { status: leaves[0].status, leaveType: leaves[0].leave_type } : null,
    holiday: holidays[0] ?? null,
    /*
     * AN OWNER'S CORRECTION OUTLIVES THE NEXT PUNCH (0033). This is the path that would
     * otherwise undo it: corrected to present at 14:00, checked out at 18:00, and the
     * day re-derived from a 13:50 arrival back into the absence the owner had just
     * overruled.
     */
    statusOverride: attendanceRows[0]?.status_override ?? null,
  });

  // edit_* columns are deliberately absent from this UPDATE. §4.4: an owner's edit is
  // never overwritten by a sync, so a late-arriving punch must not silently discard
  // a correction the owner already made and signed with a reason.
  await client.query(
    `UPDATE attendance
        SET first_in = $1, last_out = $2, worked_minutes = $3,
            live_status = $4, day_status = $5, is_late = $6, late_by_minutes = $7,
            overtime_minutes = $9,
            -- A QUESTION ALREADY ANSWERED IS NOT ASKED AGAIN. Everything else here is
            -- derived and safe to recompute; this column is half of a conversation,
            -- and re-raising one an owner has settled would put the same day back in
            -- their queue every time a late punch drained.
            review_reason = CASE WHEN resolved_at IS NOT NULL
                                 THEN review_reason ELSE $10::text END,
            -- Overtime is a DECISION when approval is on, so the drain leaves it alone
            -- and the owner owns it. With approval off there is nobody to decide, and
            -- earned minutes are approved by the fact of having been earned.
            overtime_approved = CASE WHEN $11::boolean
                                     THEN overtime_approved ELSE $9 > 0 END,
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
      derived.overtimeMinutes,
      derived.reviewReason,
      rules.overtimeNeedsApproval ?? OVERTIME_DEFAULTS.overtimeNeedsApproval,
    ],
  );

  /**
   * HAS THIS PHONE ALREADY RECORDED SOMEBODY ELSE TODAY? — see 0032.
   *
   * HERE, AND NOT ON THE PUNCH ROUTE, for the reason the shift date is resolved here: it
   * is a database question, and the route has to keep working while the database is
   * unreachable (invariant 3). The drain has one by definition.
   *
   * LAST, after the day has been derived, so a failure in it cannot leave the attendance
   * row half-updated. And only for a punch that was actually INSERTED: a replay of an
   * event already stored has been checked once, and checking it again would re-send the
   * owner a notification about something that did not just happen.
   *
   * A punch with no device is skipped entirely — every one queued by a client that
   * predates the cookie, and it costs them nothing.
   */
  const watched =
    inserted && payload.deviceHash
      ? await watchDevice(client, {
          userId: payload.userId,
          deviceHash: payload.deviceHash,
          workDate,
        })
      : { ownerAlert: null, warning: null };

  return { inserted, ...watched };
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
    // Absent from every snapshot written before 0025, which is why the defaults are
    // here rather than a throw: a row from last month still has to derive to something,
    // and stranding a punch in the outbox over a missing key is not a trade worth making.
    nightCutoff: asTime(snapshot.nightCutoff, OVERTIME_DEFAULTS.nightCutoff),
    overtimeAfterMinutes: asInt(
      snapshot.overtimeAfterMinutes,
      OVERTIME_DEFAULTS.overtimeAfterMinutes,
    ),
    overtimeCapMinutes: asInt(snapshot.overtimeCapMinutes, OVERTIME_DEFAULTS.overtimeCapMinutes),
    overtimeNeedsApproval:
      typeof snapshot.overtimeNeedsApproval === 'boolean'
        ? snapshot.overtimeNeedsApproval
        : OVERTIME_DEFAULTS.overtimeNeedsApproval,
  };
}

export async function applyIntent(
  client: PoolClient,
  intent: string,
  rawPayload: string,
): Promise<IntentOutcome> {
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

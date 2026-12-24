import { z } from 'zod';
import { ClientEventId, Coordinates, IsoDate, Uuid } from './common.js';
import { CheckoutClaimStatus, DayStatus, LiveStatus, PunchType, ReviewReason } from '../enums.js';
import { FaceCheck } from './employee.js';
import { WifiEvidence } from './officeWifi.js';

/**
 * Step 1 of the photo pipeline (§6.6). The response is ~200 bytes; the 80 KB image
 * goes straight to R2 in step 2 and never touches the API server.
 */
/**
 * Two bounds on purpose, and they are not the same bound:
 *
 *   - This one is a sanity ceiling that rejects obvious nonsense at the edge before
 *     any work happens.
 *   - MAX_PHOTO_BYTES in storage.service is the actual budget (a 400 px JPEG at
 *     quality 72 is 40–80 KB), enforced where the URL is signed.
 *
 * A client sending 1 MB gets a specific PHOTO_TOO_LARGE with advice to compress; one
 * sending 40 MB never reaches that code path.
 */
export const UploadUrlRequest = z.object({
  /**
   * WHAT THE PHOTO IS FOR, which decides the key prefix and with it the retention
   * rule. A punch photo lives for the day; a profile photo lives until it is
   * replaced; a company logo lives as long as the company. Storing them under one
   * prefix means no bucket lifecycle rule can ever be written that does not delete
   * the wrong one.
   *
   * `logo` and `letter` are the kinds that are not a JPEG — see buildCompanyLogoKey.
   * A `letter` image is the owner's signature or the company stamp, printed on the
   * letters the company issues, and it lives as long as the logo does.
   *
   * This replaced a REQUIRED `punchType` that nothing ever read. Being required, it
   * 400'd every upload the web app attempted; being unread, no test noticed, because
   * the tests sent the field the schema asked for rather than the field the client
   * actually sends. Punch photos were silently never stored — see the Live pages.
   */
  purpose: z.enum(['punch', 'profile', 'logo', 'letter']).default('punch'),
  contentLength: z.number().int().positive().max(2 * 1024 * 1024),
});

export const UploadUrlResponse = z.object({
  /** PUT only, single key, content-length ceiling, 5-minute expiry. */
  url: z.string().url(),
  /**
   * Server-generated: punches/{company_id}/{yyyy-mm-dd}/{punch_id}.jpg, or
   * profiles/{company_id}/{user_id}/{uuid}.jpg.
   * A client-chosen path would let one company write into another's prefix.
   */
  photoKey: z.string(),
  expiresAt: z.string(),
});

/**
 * Why somebody arrived after the half-day cutoff — in their own words.
 *
 * ONE DEFINITION, used by the punch that collects it and by the route that edits it,
 * so "long enough to be an explanation" cannot come to mean two different things on
 * the two screens that ask for it.
 *
 * Three characters is the same floor the owner's note uses. It is not an attempt to
 * judge the answer — nothing here can tell "traffic" from "trafffic" — only to refuse
 * the keystroke somebody types to get past the box.
 */
export const LateReasonText = z
  .string()
  .trim()
  .min(3, 'Say why in a few words — a reason of one or two letters explains nothing.')
  .max(500);

/** Minutes after a late check-in at which a still missing reason is asked for again. */
export const LATE_REASON_ALERT_MINUTES = [60, 240] as const;

/** Step 3 of the pipeline — ~400 bytes, the key plus the geo reading. */
export const PunchRequest = z.object({
  photoKey: z.string().min(1).nullable(),
  coords: Coordinates,
  clientEventId: ClientEventId,
  /**
   * Carried ON THE PUNCH rather than sent as a second request, and that is invariant 3
   * rather than a saving of a round trip: a punch is durable in the outbox before its
   * response returns, so an explanation posted separately would be the one part of a
   * late check-in that a dead connection could lose — leaving exactly the unexplained
   * half day the prompt exists to prevent.
   *
   * Always optional: a late check-in is recorded without one and the reason is asked for
   * afterwards (0047). Older apps still send it with the punch.
   */
  lateReason: LateReasonText.optional(),
  /**
   * Client-captured instant, so an offline punch keeps the time it actually
   * happened rather than the time it drained. Server clamps implausible values.
   */
  punchedAt: z.string().datetime(),
  /**
   * ACCEPTED AND IGNORED. The server identifies the device from a cookie it signs
   * itself (migration 0032) — a value the client chooses is whatever the client wants
   * it to be, which is no use for noticing one phone punching for several accounts.
   * Left in the schema only so a client that still sends it is not refused.
   */
  deviceHash: z.string().max(128).optional(),
  /**
   * What the device's face check reported, when one ran.
   *
   * Optional because the check is off unless the owner turns it on, and because a
   * queued offline punch from before enrolment must still drain. Scores rather than a
   * verdict — see FaceCheck.
   */
  face: FaceCheck.optional(),
  /**
   * The Wi-Fi network the phone is on, from the Vision app (0046). A website cannot read
   * it, so it never sends one. Evidence only: the server decides whether it is the
   * office's, from access points it trusts, and a punch without it is judged by GPS.
   */
  wifi: WifiEvidence.optional(),
});

export const GeofenceRejection = z.object({
  ok: z.literal(false),
  code: z.enum(['LOW_GPS_ACCURACY', 'OUTSIDE_GEOFENCE']),
  /**
   * Always present. "You are 34 m away, you need to be within 50 m" is actionable;
   * "Location verification failed" is not.
   */
  distance: z.number().nullable(),
  accuracy: z.number(),
  radius: z.number(),
});

export const GeofenceAcceptance = z.object({
  ok: z.literal(true),
  /** Outside the fence but allowed, because geofence_strict defaults to false. */
  flagged: z.boolean(),
  distance: z.number(),
});

export const GeofenceResult = z.discriminatedUnion('ok', [
  GeofenceAcceptance,
  GeofenceRejection,
]);

export const PunchRow = z.object({
  id: Uuid,
  punchType: PunchType,
  punchedAt: z.string(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  accuracyM: z.number().nullable(),
  distanceM: z.number().nullable(),
  flagged: z.boolean(),
  /** A 5-minute signed URL. The bucket is private; keys are never public. */
  photoUrl: z.string().url().nullable(),
});

export const AttendanceRow = z.object({
  id: Uuid,
  userId: Uuid,
  employeeCode: z.string().nullable(),
  name: z.string(),
  department: z.string().nullable(),
  photoUrl: z.string().url().nullable(),
  workDate: IsoDate,
  firstIn: z.string().nullable(),
  lastOut: z.string().nullable(),
  workedMinutes: z.number().int().nonnegative(),
  dayStatus: DayStatus,
  liveStatus: LiveStatus,
  isLate: z.boolean(),
  lateByMinutes: z.number().int().nonnegative(),
  /**
   * WORKED BEYOND A DAY. Beside the status rather than inside it: payroll counts DAYS,
   * and a sixth day_status meaning "present, but more so" would have to be threaded
   * through every count, chart and payslip in the product.
   *
   * Zero on any day nobody ended themselves. A shift the night job had to close earns
   * no overtime however long it looks, because its end time was invented rather than
   * recorded — see review_reason in 0025.
   */
  overtimeMinutes: z.number().int().nonnegative(),
  /**
   * Whether a person has agreed to those minutes. Separate from the number because the
   * number is DERIVED — re-deriving the day reproduces it — and this is a DECISION, which
   * a re-derivation must never silently grant or revoke.
   */
  overtimeApproved: z.boolean(),
  /** Why this day is waiting on somebody. Null once answered, and null when it never was. */
  reviewReason: ReviewReason.nullable(),
  /** Set when the night job ended a day nobody ended themselves. */
  autoClosed: z.boolean(),
  resolved: z
    .object({ by: z.string(), at: z.string() })
    .nullable(),
  edited: z
    .object({
      by: z.string(),
      at: z.string(),
      field: z.string(),
      oldValue: z.string().nullable(),
      newValue: z.string().nullable(),
      reason: z.string(),
    })
    .nullable(),
});

export const PunchResponse = z.object({
  attendance: AttendanceRow,
  punch: PunchRow,
  geofence: GeofenceResult,
  /** True when the write landed in the SQLite outbox and Postgres is unreachable. */
  queued: z.boolean(),
});

/** Owner-only, today-only. Enforced by the edit_today_only RLS policy, not the UI. */
export const AttendanceEditRequest = z.object({
  firstIn: z.string().datetime().nullable().optional(),
  lastOut: z.string().datetime().nullable().optional(),
  reason: z.string().trim().min(3, 'A reason is required for every edit.').max(500),
});

/**
 * The four things an owner can say a person's day counts as (migration 0033).
 *
 * ALSO THE DAYS THAT CAN BE CORRECTED AT ALL. A week-off and a holiday are missing from
 * both ends on purpose: they are facts about the calendar, set for everybody at once on
 * the Rules and Holidays screens, not a judgement about one person's day. Shared so the
 * console offers Correct on exactly the rows the server will accept it for.
 */
export const CORRECTABLE_STATUSES = ['present', 'half_day', 'absent', 'leave'] as const;
export type CorrectableStatus = (typeof CORRECTABLE_STATUSES)[number];

/** Paid or unpaid — the one thing payroll needs to know about a leave day. */
export const CORRECTION_LEAVE_TYPES = ['paid', 'unpaid'] as const;
export type CorrectionLeaveType = (typeof CORRECTION_LEAVE_TYPES)[number];

const CorrectionReason = z
  .string()
  .trim()
  .min(3, 'Say why in a few words — a reason of one or two letters explains nothing.')
  .max(500);

/**
 * The owner correcting what a day COUNTS as — not when anybody arrived.
 *
 * A discriminated union rather than an optional `leaveType`, for the reason
 * AttendanceResolveRequest is one: "leave" with no type and "present, paid" are both
 * nonsense a flat object would accept, and the first of them is a day payroll cannot
 * price.
 *
 * Bound to the correction window by the same policy as AttendanceEditRequest.
 */
export const AttendanceStatusCorrectionRequest = z.discriminatedUnion('status', [
  z.object({ status: z.literal('present'), reason: CorrectionReason }),
  z.object({ status: z.literal('half_day'), reason: CorrectionReason }),
  z.object({ status: z.literal('absent'), reason: CorrectionReason }),
  z.object({
    status: z.literal('leave'),
    leaveType: z.enum(CORRECTION_LEAVE_TYPES),
    reason: CorrectionReason,
  }),
]);

/**
 * Why a day looks the way it does — owner-only, and any date.
 *
 * NOT the same field as AttendanceEditRequest.reason above, and the difference is the
 * whole point. That one justifies a CORRECTION to a punch time and is bound to
 * today by edit_today_only; this one explains the DAY — the half day, the absence — and
 * is most often written weeks later while payroll is being prepared. It lives on
 * attendance_notes, which has no time column for a stray write to reach.
 */
export const AttendanceReasonRequest = z.object({
  reason: z
    .string()
    .trim()
    .min(3, 'Say why in a few words — a reason of one or two letters explains nothing.')
    .max(500),
});

/**
 * The employee correcting their own wording — today only, and today only is the point.
 *
 * The THIRD reason field in this file, and the three are not interchangeable:
 *
 *   AttendanceEditRequest.reason  the owner justifying a CORRECTION to a punch time
 *   AttendanceReasonRequest       the owner's account of a day, written on any date
 *   LateReasonRequest             the EMPLOYEE'S account of arriving late, written at
 *                                 the door and revisable only while the day is running
 *
 * A reason typed a week after the fact is a reconstruction; the value of this one is
 * that it was given before anybody knew what the day would cost. The window is enforced
 * by the self_edits policy on late_reasons, not by this schema.
 */
export const LateReasonRequest = z.object({ reason: LateReasonText });

/**
 * The owner answering "did they work late, or forget?" — the whole feature's one
 * decision, in three shapes.
 *
 *   normal        They left at the usual time. Whatever the night job invented, or a
 *                 check-out tapped from home at 02:00, is replaced by a normal day's
 *                 length and the day earns nothing.
 *   worked_until  They worked on, and the owner knows until when. The time is applied as
 *                 an ordinary correction — audited, attributed, reversible — and the
 *                 overtime follows from it.
 *   ask           The owner does not know. Almost always the honest answer: they were not
 *                 there at 01:00 and the employee was. This opens a checkout_claim, and
 *                 what comes back is the employee's own account for approval.
 *
 * A discriminated union rather than three optional fields, because "worked until" with no
 * time and "normal" with a time are both nonsense that a flat object would accept.
 */
export const AttendanceResolveRequest = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('normal') }),
  z.object({
    decision: z.literal('worked_until'),
    /** An instant, not a wall-clock time: the day may have ended after midnight. */
    lastOut: z.string().datetime(),
  }),
  z.object({ decision: z.literal('ask') }),
  /** Straight approval of an overtime day that needs nothing corrected. */
  z.object({ decision: z.literal('approve_overtime') }),
  z.object({ decision: z.literal('reject_overtime') }),
]);

/** The employee's answer to "what time did you leave?" */
export const CheckoutClaimAnswer = z.object({
  lastOut: z.string().datetime(),
  note: z
    .string()
    .trim()
    .max(300)
    .optional(),
});

/** The owner's verdict on a claimed leaving time. */
export const CheckoutClaimDecision = z.object({
  decision: z.enum(['approve', 'reject']),
  /**
   * Why, when the answer is no. Optional, and deliberately not required: the day stays
   * in the queue after a rejection, so the owner is about to state what the day IS —
   * which is a better explanation than a sentence about what it is not.
   */
  note: z.string().trim().max(300).optional(),
});

export const CheckoutClaimRow = z.object({
  id: Uuid,
  attendanceId: Uuid,
  userId: Uuid,
  name: z.string(),
  employeeCode: z.string().nullable(),
  workDate: IsoDate,
  firstIn: z.string().nullable(),
  claimedOut: z.string().nullable(),
  note: z.string().nullable(),
  status: CheckoutClaimStatus,
  askedAt: z.string(),
  answeredAt: z.string().nullable(),
});

export const AttendanceHistoryQuery = z.object({
  from: IsoDate,
  to: IsoDate,
  userId: Uuid.optional(),
  dayStatus: DayStatus.optional(),
});

export const SyncStatusResponse = z.object({
  outboxDepth: z.number().int().nonnegative(),
  lastSuccessAt: z.string().nullable(),
  consecutiveFailures: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  state: z.enum(['synced', 'pending', 'error']),
});

/**
 * A card held up to the console's camera (0040).
 *
 * The id is what the card's QR code carries (the console link for that person). The
 * coordinates are the SCANNER'S — the phone or tablet at the gate — and are what the
 * office area is checked against when the person's rules ask for Location. Optional,
 * because a company that does not check location should not have its gate blocked on a
 * GPS fix; the route demands them when the rules do.
 *
 * No time: the scanner is online by definition, so the server's clock is the one that
 * counts, and a gate device with a wrong clock cannot file a punch on the wrong day.
 */
export const CardScanRequest = z.object({
  employeeId: Uuid,
  coords: Coordinates.nullable().optional(),
  /** Idempotency for a retried request — the same scan arriving twice is one punch. */
  clientEventId: ClientEventId,
});

export type CardScanRequest = z.infer<typeof CardScanRequest>;
export type PunchRequest = z.infer<typeof PunchRequest>;
export type PunchResponse = z.infer<typeof PunchResponse>;
export type AttendanceRow = z.infer<typeof AttendanceRow>;
export type AttendanceResolveRequest = z.infer<typeof AttendanceResolveRequest>;
export type AttendanceStatusCorrectionRequest = z.infer<typeof AttendanceStatusCorrectionRequest>;
export type CheckoutClaimAnswer = z.infer<typeof CheckoutClaimAnswer>;
export type CheckoutClaimRow = z.infer<typeof CheckoutClaimRow>;
export type CheckoutClaimDecision = z.infer<typeof CheckoutClaimDecision>;
export type GeofenceResult = z.infer<typeof GeofenceResult>;
export type SyncStatusResponse = z.infer<typeof SyncStatusResponse>;

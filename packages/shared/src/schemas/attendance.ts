import { z } from 'zod';
import { ClientEventId, Coordinates, IsoDate, Uuid } from './common.js';
import { DayStatus, LiveStatus, PunchType } from '../enums.js';
import { FaceCheck } from './employee.js';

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
   * `logo` is also the only kind that is not a JPEG — see buildCompanyLogoKey.
   *
   * This replaced a REQUIRED `punchType` that nothing ever read. Being required, it
   * 400'd every upload the web app attempted; being unread, no test noticed, because
   * the tests sent the field the schema asked for rather than the field the client
   * actually sends. Punch photos were silently never stored — see the Live pages.
   */
  purpose: z.enum(['punch', 'profile', 'logo']).default('punch'),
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
   * Optional here because most punches are not late. The punch route requires it when
   * the arrival is after the company's half-day cutoff.
   */
  lateReason: LateReasonText.optional(),
  /**
   * Client-captured instant, so an offline punch keeps the time it actually
   * happened rather than the time it drained. Server clamps implausible values.
   */
  punchedAt: z.string().datetime(),
  deviceHash: z.string().max(128).optional(),
  /**
   * What the device's face check reported, when one ran.
   *
   * Optional because the check is off unless the owner turns it on, and because a
   * queued offline punch from before enrolment must still drain. Scores rather than a
   * verdict — see FaceCheck.
   */
  face: FaceCheck.optional(),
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

export type PunchRequest = z.infer<typeof PunchRequest>;
export type PunchResponse = z.infer<typeof PunchResponse>;
export type AttendanceRow = z.infer<typeof AttendanceRow>;
export type GeofenceResult = z.infer<typeof GeofenceResult>;
export type SyncStatusResponse = z.infer<typeof SyncStatusResponse>;

import type { PoolClient } from 'pg';

/**
 * What is behind the eye — the punches that produced one attendance row.
 *
 * ONE IMPLEMENTATION FOR BOTH CONSOLES. The owner opens this to check a disputed day;
 * the employee opens the same thing to see what was recorded about them. Two copies of
 * the query would let the two sides show different evidence for the same punch, which
 * is precisely the argument nobody could then settle.
 *
 * No `WHERE company_id` — RLS supplies it. The caller passes `userId` only where the
 * route is a self-service one, because `self_or_owner` stops narrowing for an owner
 * (see the note at the top of employee.routes.ts).
 */

export interface PunchEvidenceRow {
  id: string;
  direction: 'in' | 'out';
  at: string;
  photoKey: string | null;
  /**
   * True when the photo is gone because the retention job did its job.
   *
   * Derived from the AGE of the punch, not from the absence of a key: after the purge
   * runs, `photo_key` and `photo_expires_at` are both null, so the row can no longer
   * say on its own whether it ever had a photo. Age can — past the retention window,
   * a missing photo is the system working; inside it, none was ever captured.
   *
   * Getting this backwards is worse than it looks. "Photo unavailable" on a punch that
   * was deleted on schedule reads as evidence being withheld, which turns a working
   * privacy control into an apparent cover-up.
   */
  photoExpired: boolean;
  distanceMetres: number | null;
  accuracyMetres: number | null;
  flagged: boolean;
  /** TRUE checked and matched, FALSE accepted during an outage, NULL no template. */
  faceVerified: boolean | null;
  faceSimilarity: number | null;
  source: string;
}

export interface AttendanceEvidence {
  attendanceId: string;
  userId: string;
  employeeName: string;
  employeeCode: string | null;
  /** The face every punch below was matched against. Signed by the caller. */
  profilePhotoKey: string | null;
  workDate: string;
  dayStatus: string;
  punches: PunchEvidenceRow[];
}

export async function fetchAttendanceEvidence(
  client: PoolClient,
  input: { attendanceId: string; retentionDays: number; userId?: string | undefined },
): Promise<AttendanceEvidence | null> {
  const { rows: header } = await client.query(
    `SELECT a.id, a.user_id, a.work_date, a.day_status,
            u.name, u.employee_code, u.photo_key
       FROM attendance a
       JOIN users u ON u.id = a.user_id
      WHERE a.id = $1
        AND ($2::uuid IS NULL OR a.user_id = $2::uuid)`,
    [input.attendanceId, input.userId ?? null],
  );

  const row = header[0];
  if (!row) return null;

  const { rows: punches } = await client.query(
    `SELECT id, punch_type, punched_at, photo_key, distance_m, accuracy_m,
            flagged, face_verified, face_similarity, source,
            -- Old enough that the purge should have taken the photo. Computed in SQL
            -- against now() so it cannot disagree with the job that does the deleting.
            punched_at < now() - make_interval(days => $2::int) AS past_retention
       FROM punches
      WHERE attendance_id = $1
      ORDER BY punched_at ASC`,
    [input.attendanceId, input.retentionDays],
  );

  return {
    attendanceId: row.id as string,
    userId: row.user_id as string,
    employeeName: row.name as string,
    employeeCode: row.employee_code as string | null,
    profilePhotoKey: row.photo_key as string | null,
    workDate: row.work_date as string,
    dayStatus: row.day_status as string,
    punches: punches.map((punch) => ({
      id: punch.id as string,
      direction: punch.punch_type as 'in' | 'out',
      at: new Date(punch.punched_at).toISOString(),
      photoKey: punch.photo_key as string | null,
      photoExpired: punch.photo_key === null && Boolean(punch.past_retention),
      // numeric comes back from pg as a string, and a string sorts and compares
      // nothing like a distance. Converted once, here, rather than in each console.
      distanceMetres: punch.distance_m === null ? null : Number(punch.distance_m),
      accuracyMetres: punch.accuracy_m === null ? null : Number(punch.accuracy_m),
      flagged: punch.flagged as boolean,
      faceVerified: punch.face_verified as boolean | null,
      faceSimilarity: punch.face_similarity === null ? null : Number(punch.face_similarity),
      source: punch.source as string,
    })),
  };
}

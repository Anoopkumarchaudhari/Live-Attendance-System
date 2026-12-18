import type { PoolClient } from 'pg';

/**
 * Photo change requests — the queue that stands between an employee and their own
 * face template.
 *
 * The first photo is self-service; every replacement is a decision somebody else
 * makes. See 0012 for why: once a punch is matched against the stored photo, whoever
 * can silently replace it can hand their attendance to a colleague.
 *
 * Nothing here decides anything. The route authorises (requireOwner), RLS enforces
 * (`owner_decides`), and these functions only carry the statements.
 */

export interface PhotoChangeRow {
  id: string;
  userId: string;
  name: string;
  employeeCode: string | null;
  department: string | null;
  photoKey: string | null;
  /**
   * The photo the employee UPLOADED and wants instead (0043), or null for a request
   * that asks only for permission to take a new one live. Never applied by the person
   * who sent it: approving the request is what makes it their face.
   */
  proposedPhotoKey: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'used';
  reason: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  usedAt: string | null;
  createdAt: string;
}

interface DbRow {
  id: string;
  user_id: string;
  name: string;
  employee_code: string | null;
  department: string | null;
  photo_key: string | null;
  proposed_photo_key: string | null;
  status: PhotoChangeRow['status'];
  reason: string | null;
  decided_by_name: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  used_at: Date | null;
  created_at: Date;
}

function toRow(row: DbRow): PhotoChangeRow {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    employeeCode: row.employee_code,
    department: row.department,
    photoKey: row.photo_key,
    proposedPhotoKey: row.proposed_photo_key,
    status: row.status,
    reason: row.reason,
    decidedByName: row.decided_by_name,
    decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
    decisionNote: row.decision_note,
    usedAt: row.used_at ? row.used_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  };
}

/*
 * The requester's own name comes from `users`, and the DECIDER's from a second join
 * to the same table. Two joins rather than one, because "Priya asked" and "Anoop
 * approved" are different people and a single join would silently print one of them
 * in both places.
 */
const SELECT = `
  SELECT r.id, r.user_id, u.name, u.employee_code, u.department, u.photo_key,
         r.proposed_photo_key, r.status, r.reason, d.name AS decided_by_name,
         r.decided_at, r.decision_note, r.used_at, r.created_at
    FROM photo_change_requests r
    JOIN users u ON u.id = r.user_id
    LEFT JOIN users d ON d.id = r.decided_by
`;

/** Everyone's, for the owner's queue. RLS narrows an employee to their own. */
export async function fetchPhotoChangeRequests(
  client: PoolClient,
): Promise<PhotoChangeRow[]> {
  const { rows } = await client.query<DbRow>(
    `${SELECT} ORDER BY r.created_at DESC LIMIT 200`,
  );
  return rows.map(toRow);
}

/** The caller's own — used by the profile screen to show where a request stands. */
export async function fetchMyPhotoChangeRequests(
  client: PoolClient,
  userId: string,
): Promise<PhotoChangeRow[]> {
  const { rows } = await client.query<DbRow>(
    `${SELECT} WHERE r.user_id = $1 ORDER BY r.created_at DESC LIMIT 20`,
    [userId],
  );
  return rows.map(toRow);
}

export class PhotoRequestConflictError extends Error {}

/**
 * File one.
 *
 * The "already open" check is the UNIQUE INDEX, not a SELECT before the INSERT. Two
 * taps in two tabs race a read-then-write every time, and the loser of that race is a
 * second pending row an owner can approve independently of the first.
 */
export async function createPhotoChangeRequest(
  client: PoolClient,
  input: { companyId: string; userId: string; reason?: string | undefined },
): Promise<PhotoChangeRow> {
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO photo_change_requests (company_id, user_id, reason)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [input.companyId, input.userId, input.reason ?? null],
    );

    const created = await fetchMyPhotoChangeRequests(client, input.userId);
    const row = created.find((r) => r.id === rows[0]?.id);
    if (!row) throw new Error('the request was written but could not be read back');
    return row;
  } catch (err) {
    if (
      err instanceof Error &&
      'code' in err &&
      (err as { code?: string }).code === '23505'
    ) {
      throw new PhotoRequestConflictError(
        'You already have a photo update request waiting for a decision.',
      );
    }
    throw err;
  }
}

/**
 * Decide one.
 *
 * `WHERE status = 'pending'` is the concurrency guard: two owners on two devices both
 * see the same pending row, and the second decision must not overwrite the first. The
 * loser matches zero rows and is told the request was already decided, rather than
 * silently flipping an approval to a rejection.
 */
export async function decidePhotoChangeRequest(
  client: PoolClient,
  input: {
    requestId: string;
    status: 'approved' | 'rejected';
    note?: string | undefined;
    actorId: string;
  },
): Promise<{ userId: string; name: string; proposedPhotoKey: string | null }> {
  const { rows } = await client.query<{
    user_id: string;
    name: string;
    proposed_photo_key: string | null;
  }>(
    `UPDATE photo_change_requests r
        SET status = $2, decided_by = $3, decided_at = now(),
            decision_note = $4
       FROM users u
      WHERE r.id = $1 AND r.user_id = u.id AND r.status = 'pending'
      RETURNING r.user_id, u.name, r.proposed_photo_key`,
    [input.requestId, input.status, input.actorId, input.note ?? null],
  );

  const row = rows[0];
  if (!row) {
    throw new PhotoRequestConflictError('That request has already been decided.');
  }
  return { userId: row.user_id, name: row.name, proposedPhotoKey: row.proposed_photo_key };
}

/**
 * An approved UPLOAD becomes the face on file — and the request is spent with it.
 *
 * One statement, so the template and the request cannot disagree: either the photo was
 * applied and the request reads 'used', or neither happened. Called in the same
 * transaction as the decision, right after it, so there is never a moment where an
 * approved upload sits waiting for the employee to "use" a window they did not ask for.
 *
 * `face_consent_at` is the moment of applying: the employee consented when they sent
 * the photo, and it is from now that it is used to recognise them.
 */
export async function applyUploadedPhoto(
  client: PoolClient,
  requestId: string,
): Promise<{ userId: string } | null> {
  const { rows } = await client.query<{ user_id: string }>(
    `WITH spent AS (
       UPDATE photo_change_requests
          SET status = 'used', used_at = now()
        WHERE id = $1 AND status = 'approved' AND proposed_photo_key IS NOT NULL
        RETURNING user_id, proposed_photo_key, proposed_descriptor
     )
     UPDATE users u
        SET face_descriptor  = s.proposed_descriptor,
            face_enrolled_at = now(),
            face_consent_at  = now(),
            photo_key        = s.proposed_photo_key,
            updated_at       = now()
       FROM spent s
      WHERE u.id = s.user_id
      RETURNING u.id AS user_id`,
    [requestId],
  );
  const row = rows[0];
  return row ? { userId: row.user_id } : null;
}

/**
 * File an uploaded photo for the owner to judge.
 *
 * THE ONE OPEN REQUEST, REUSED. If the employee already has a request waiting — a plain
 * "may I change my photo" or an earlier upload — the photo is attached to THAT one
 * rather than refused: the owner then decides once, on the latest photo, and somebody
 * who picked the wrong picture can simply pick again. The earlier upload's key comes
 * back so the caller can delete the object nobody will ever look at.
 *
 * An APPROVED request is left alone and refused: the owner has already said yes to a
 * live photo, and quietly turning that yes into a pending upload would take away a
 * permission the employee was given.
 *
 * Runs under a system context (withCompany): `owner_decides` gates every UPDATE on
 * this table, and an employee context could not attach to its own pending row. Every
 * statement names this user, so the wider context reaches nobody else.
 */
export async function fileUploadedPhoto(
  client: PoolClient,
  input: { companyId: string; userId: string; photoKey: string; descriptor: number[] },
): Promise<{ id: string; replacedProposal: string | null }> {
  const { rows: attached } = await client.query<{ id: string; replaced: string | null }>(
    `WITH open AS (
       SELECT id, proposed_photo_key
         FROM photo_change_requests
        WHERE user_id = $1 AND status = 'pending'
        FOR UPDATE
     )
     UPDATE photo_change_requests r
        SET proposed_photo_key = $2, proposed_descriptor = $3::real[]
       FROM open
      WHERE r.id = open.id
      RETURNING r.id, open.proposed_photo_key AS replaced`,
    [input.userId, input.photoKey, input.descriptor],
  );
  const existing = attached[0];
  if (existing) return { id: existing.id, replacedProposal: existing.replaced };

  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO photo_change_requests
              (company_id, user_id, proposed_photo_key, proposed_descriptor)
       VALUES ($1, $2, $3, $4::real[])
       RETURNING id`,
      [input.companyId, input.userId, input.photoKey, input.descriptor],
    );
    const id = rows[0]?.id;
    if (!id) throw new Error('the request was written but returned no id');
    return { id, replacedProposal: null };
  } catch (err) {
    if (
      err instanceof Error &&
      'code' in err &&
      (err as { code?: string }).code === '23505'
    ) {
      // The only open request left is an approved one (pending was handled above).
      throw new PhotoRequestConflictError(
        'Your photo update is already approved — take the new photo with the camera instead.',
      );
    }
    throw err;
  }
}

/**
 * Spend an approval.
 *
 * ONE REPLACEMENT PER APPROVAL. The row leaves 'approved' in the same statement that
 * authorises the capture, so a second enrolment finds nothing to spend. Without the
 * transition a single decision would license every future replacement — an approval
 * that never expires is not a control, it is a one-time inconvenience.
 *
 * Returns null when there is nothing open, and the caller refuses the enrolment.
 */
export async function spendPhotoChangeApproval(
  client: PoolClient,
  userId: string,
): Promise<string | null> {
  // An approved UPLOAD is never here to spend — the decision applied it and marked it
  // 'used' in the same transaction. The guard is still stated, so a window for a live
  // photo can never be confused with one whose photo was already chosen.
  const { rows } = await client.query<{ id: string }>(
    `UPDATE photo_change_requests
        SET status = 'used', used_at = now()
      WHERE user_id = $1 AND status = 'approved' AND proposed_photo_key IS NULL
      RETURNING id`,
    [userId],
  );
  return rows[0]?.id ?? null;
}

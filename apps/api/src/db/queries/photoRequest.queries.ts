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
         r.status, r.reason, d.name AS decided_by_name,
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
): Promise<{ userId: string; name: string }> {
  const { rows } = await client.query<{ user_id: string; name: string }>(
    `UPDATE photo_change_requests r
        SET status = $2, decided_by = $3, decided_at = now(),
            decision_note = $4
       FROM users u
      WHERE r.id = $1 AND r.user_id = u.id AND r.status = 'pending'
      RETURNING r.user_id, u.name`,
    [input.requestId, input.status, input.actorId, input.note ?? null],
  );

  const row = rows[0];
  if (!row) {
    throw new PhotoRequestConflictError('That request has already been decided.');
  }
  return { userId: row.user_id, name: row.name };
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
  const { rows } = await client.query<{ id: string }>(
    `UPDATE photo_change_requests
        SET status = 'used', used_at = now()
      WHERE user_id = $1 AND status = 'approved'
      RETURNING id`,
    [userId],
  );
  return rows[0]?.id ?? null;
}

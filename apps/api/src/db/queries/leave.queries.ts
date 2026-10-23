import type { PoolClient } from 'pg';
import { localDayOfWeek, toRulesSnapshot, type DerivationRules } from '../../services/attendance.service.js';
import { writeAudit } from '../../services/audit.service.js';

/**
 * Leave (§9 Live, §8.4 approval).
 *
 * The employee REQUESTS; the owner RECORDS. That asymmetry is in the UI wording and
 * in the RLS policies — an employee can file a row but cannot decide one.
 */

export async function fetchLeaveRequests(client: PoolClient, userId?: string) {
  // With no userId this returns whatever RLS allows: everything for an owner, only
  // their own for an employee. No branch needed — the policy is the filter.
  const { rows } = await client.query(
    `SELECT l.id, l.user_id, u.name, l.from_date, l.to_date, l.leave_type, l.status,
            l.reason, l.decided_at, l.decision_note, l.created_at, d.name AS decided_by_name
       FROM leave_requests l
       JOIN users u ON u.id = l.user_id
       LEFT JOIN users d ON d.id = l.decided_by
      ${userId ? 'WHERE l.user_id = $1' : ''}
      ORDER BY l.from_date DESC`,
    userId ? [userId] : [],
  );

  return rows.map((row) => ({
    id: row.id as string,
    userId: row.user_id as string,
    name: row.name as string,
    fromDate: row.from_date as string,
    toDate: row.to_date as string,
    leaveType: row.leave_type as string,
    status: row.status as string,
    reason: row.reason as string | null,
    decidedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
    decidedByName: row.decided_by_name as string | null,
    decisionNote: row.decision_note as string | null,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

export class LeaveConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LeaveConflictError';
  }
}

export async function createLeaveRequest(
  client: PoolClient,
  input: {
    companyId: string;
    userId: string;
    fromDate: string;
    toDate: string;
    leaveType: 'paid' | 'unpaid' | 'sick';
    reason?: string | undefined;
  },
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO leave_requests (company_id, user_id, from_date, to_date, leave_type, reason)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [input.companyId, input.userId, input.fromDate, input.toDate, input.leaveType, input.reason ?? null],
  );

  const id = rows[0]?.id;
  if (!id) throw new Error('leave insert returned no id');
  return id;
}

/**
 * The owner's decision, and the reason approving is more than a status change.
 *
 * §9's DoD requires the day to FLIP TO `leave` on both calendars. Attendance is what
 * both calendars read, so approving has to write those rows — otherwise the request
 * says "approved" and the calendar still says absent, or shows nothing at all for a
 * future date because markAbsent deliberately skips approved leave.
 *
 * Runs under a system context so one transaction can do both (see 0009).
 */
export async function decideLeaveRequest(
  client: PoolClient,
  input: {
    companyId: string;
    leaveId: string;
    status: 'approved' | 'rejected';
    note?: string | undefined;
    actorId: string;
    actorName: string;
    /**
     * THE EMPLOYEE'S OWN RULES, looked up once the request says whose it is. A function
     * rather than a value because the user is read back from the row inside, and since
     * 0039 a person's week-off days may not be the company's — approving leave over
     * somebody's Monday off must skip their Monday, not everybody else's Sunday.
     */
    rulesFor: (userId: string) => DerivationRules;
    ip?: string | null;
    userAgent?: string | null;
  },
): Promise<{ userId: string; daysMarked: number }> {
  const { rows: decided } = await client.query<{
    user_id: string;
    from_date: string;
    to_date: string;
  }>(
    `UPDATE leave_requests
        SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4
      WHERE id = $1 AND status = 'pending'
      RETURNING user_id, from_date::text, to_date::text`,
    [input.leaveId, input.status, input.actorId, input.note ?? null],
  );

  const request = decided[0];
  if (!request) {
    // Either already decided, or not this company's — RLS filters rather than raising,
    // so both arrive here as zero rows.
    throw new LeaveConflictError('That leave request has already been decided.');
  }

  let daysMarked = 0;

  if (input.status === 'approved') {
    const rules = input.rulesFor(request.user_id);
    for (const date of eachDay(request.from_date, request.to_date)) {
      // Week-offs and holidays are already non-working days. Marking them 'leave'
      // would consume the employee's paid-leave allowance for a day they were never
      // going to work (§5.5: they are neither present nor absent).
      if (rules.weekOffDays.includes(localDayOfWeek(date))) continue;

      const { rows: holiday } = await client.query(
        `SELECT 1 FROM holidays WHERE holiday_date = $1`,
        [date],
      );
      if (holiday.length > 0) continue;

      await client.query(
        `INSERT INTO attendance (company_id, user_id, work_date, day_status,
                                 live_status, rules_snapshot)
         VALUES ($1, $2, $3, 'leave', 'leave', $4::jsonb)
         ON CONFLICT (company_id, user_id, work_date) DO UPDATE
           SET day_status = 'leave', live_status = 'leave',
               -- THE LATER DECISION WINS. An owner who corrected the 9th to absent and
               -- then approves leave covering it has changed their mind, and the
               -- correction (0033) has to go with it: left in place it would outrank
               -- this request on the next re-derivation and quietly turn the day back
               -- into an absence — and its leave type would go on deciding the pay.
               -- The audit trail still has both.
               status_override = NULL, status_override_leave_type = NULL,
               status_override_from = NULL, status_override_reason = NULL,
               status_override_by = NULL, status_override_at = NULL,
               updated_at = now()`,
        [input.companyId, request.user_id, date, JSON.stringify(toRulesSnapshot(rules))],
      );
      daysMarked += 1;
    }
  }

  await writeAudit(client, input.companyId, {
    actorId: input.actorId,
    actorName: input.actorName,
    actorRole: 'owner',
    action: `leave.${input.status}`,
    entity: 'leave_requests',
    entityId: input.leaveId,
    after: {
      status: input.status,
      fromDate: request.from_date,
      toDate: request.to_date,
      daysMarked,
    },
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  });

  return { userId: request.user_id, daysMarked };
}

/** Inclusive date range, in UTC so no host zone can drop or duplicate a day. */
function* eachDay(from: string, to: string): Generator<string> {
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor <= end) {
    yield cursor.toISOString().slice(0, 10);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
}

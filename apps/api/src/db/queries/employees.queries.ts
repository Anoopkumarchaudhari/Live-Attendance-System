import type { PoolClient } from 'pg';
import { writeAudit } from '../../services/audit.service.js';

/**
 * Roster, approvals and compensation (§8.4).
 *
 * No `WHERE company_id` anywhere — RLS supplies it.
 */

/**
 * The people a payroll run covering a period has to include — "who worked here THEN",
 * not "who works here now".
 *
 * THE DIFFERENCE IS SOMEBODY'S LAST PAY PACKET.
 *
 * Every payroll query in this system reads `status = 'approved'`, which was exactly
 * right while that was the only status a working person could hold. It stopped being
 * right the moment an owner could deactivate or remove somebody: a person who worked
 * nineteen days and was let go on the 20th vanishes from the run the instant their
 * status changes, so the month-end snapshot that should pay them for those nineteen
 * days never sees them. Nothing errors. There is simply no payslip, and the register's
 * total is short by one person nobody is looking for.
 *
 * `deactivated_at` and `deleted_at` are what make the past tense answerable, and are why
 * 0024 records them rather than leaning on `updated_at`, which any later edit moves.
 *
 * THE BOUNDARY BIASES TOWARDS INCLUSION. Somebody wrongly included computes from their
 * own attendance rows and produces a zero — visible, harmless, and explained by the
 * dates printed beside it. Somebody wrongly excluded is invisible, and is discovered
 * when they ask why they were not paid.
 *
 * Takes the placeholder number rather than embedding one, because the call sites
 * number their parameters differently and a fragment that assumed $1 would be silently
 * wrong in the two that do not.
 */
export function activeDuringPeriod(periodStartParam: number): string {
  return `(
       status = 'approved'
    OR (status IN ('inactive','deleted')
        AND COALESCE(deactivated_at, deleted_at) >= $${periodStartParam}::date)
  )`;
}

export async function fetchPendingApprovals(client: PoolClient) {
  const { rows } = await client.query(
    `SELECT id, name, email, photo_key, created_at,
            address_state, address_district, address_full
       FROM users
      WHERE status = 'pending'
      ORDER BY created_at`,
  );

  return rows.map((row) => ({
    id: row.id as string,
    name: row.name as string,
    email: String(row.email),
    photoUrl: null,
    requestedAt: new Date(row.created_at).toISOString(),
    addressState: row.address_state as string | null,
    addressDistrict: row.address_district as string | null,
    addressFull: row.address_full as string | null,
  }));
}

/**
 * The join requests ALREADY DECIDED — approved and rejected together, newest first.
 *
 * The Requests screen showed only who was still waiting, so the moment a request was
 * answered it vanished: there was no way to see who had been let in last week, or to
 * check that the person turned away on Monday was the one meant. Leave and photo
 * requests have always kept their history on that screen; this is the third.
 *
 * BOUNDED, AND ORDERED BY AN INDEX. A company's whole roster is "approved", so this is
 * a list that grows with headcount for ever; it reads the newest 200 through
 * users_join_decisions (0035) rather than sorting everybody to find them. The
 * `COALESCE(...)` here is written exactly as the index has it, which is what lets the
 * planner use one for the other.
 *
 * The OWNER is not in it. Their row carries an approval date too — the signup approves
 * them — but nobody decided to let the owner in.
 *
 * A removed person's row holds a tombstone in `email` (0024); `deleted_email` is the
 * address they actually had, and the one a history has to show.
 */
export async function fetchJoinDecisions(client: PoolClient) {
  const { rows } = await client.query(
    `SELECT u.id, u.name, COALESCE(u.deleted_email, u.email) AS email, u.employee_code,
            u.created_at, u.rejected_at, u.approved_at, u.rejection_reason,
            d.name AS decided_by_name
       FROM users u
       LEFT JOIN users d ON d.id = COALESCE(u.rejected_by, u.approved_by)
      WHERE COALESCE(u.rejected_at, u.approved_at) IS NOT NULL
        AND u.role = 'employee'
      ORDER BY COALESCE(u.rejected_at, u.approved_at) DESC
      LIMIT 200`,
  );

  return rows.map((row) => {
    const rejected = row.rejected_at !== null;
    return {
      id: row.id as string,
      name: row.name as string,
      email: String(row.email),
      /** Issued on approval, so null on every rejection. */
      employeeCode: row.employee_code as string | null,
      status: rejected ? ('rejected' as const) : ('approved' as const),
      requestedAt: new Date(row.created_at).toISOString(),
      decidedAt: new Date(rejected ? row.rejected_at : row.approved_at).toISOString(),
      decidedByName: row.decided_by_name as string | null,
      /** Why, for a rejection. An approval needs no reason. */
      reason: rejected ? (row.rejection_reason as string | null) : null,
    };
  });
}

/**
 * §8.4 — the approval transaction.
 *
 * THE ROW LOCK IS THE POINT.
 *
 *   UPDATE attendance_rules SET emp_id_next = emp_id_next + 1
 *    WHERE company_id = ... RETURNING emp_id_prefix, emp_id_next - 1 AS allocated
 *
 * `UPDATE ... RETURNING` takes a row lock on the single attendance_rules row for this
 * company, so two owners approving at the same instant serialise: the second waits
 * for the first to commit and then reads the incremented value. Allocating the code
 * in application code — SELECT the next, add one, UPDATE — would let both read the
 * same number and issue the same employee code to two people.
 *
 * The compensation row is created here too, with a NULL salary. That is deliberate:
 * NULL means "not configured", which is what makes the roster show a Set button
 * rather than a missing record or a misleading zero.
 *
 * The caller must already be inside a transaction with the tenant context set.
 */
export async function approveEmployee(
  client: PoolClient,
  input: {
    companyId: string;
    userId: string;
    actorId: string;
    actorName: string;
    joiningDate?: string | undefined;
    department?: string | undefined;
    ip?: string | null;
    userAgent?: string | null;
  },
): Promise<{ employeeCode: string; joiningDate: string }> {
  const { rows: allocation } = await client.query<{
    emp_id_prefix: string;
    allocated: number;
  }>(
    `UPDATE attendance_rules
        SET emp_id_next = emp_id_next + 1
      WHERE company_id = $1
      RETURNING emp_id_prefix, emp_id_next - 1 AS allocated`,
    [input.companyId],
  );

  const allocated = allocation[0];
  if (!allocated) throw new Error('No attendance_rules row for this company');

  const employeeCode = `${allocated.emp_id_prefix}${allocated.allocated}`;

  const { rows: updated } = await client.query<{ joining_date: string; name: string }>(
    `UPDATE users
        SET status = 'approved',
            employee_code = $2,
            approved_at = now(),
            approved_by = $3,
            department = COALESCE($4, department),
            joining_date = COALESCE($5::date, joining_date, current_date),
            updated_at = now()
      WHERE id = $1 AND status = 'pending'
      RETURNING joining_date, name`,
    [input.userId, employeeCode, input.actorId, input.department ?? null, input.joiningDate ?? null],
  );

  const user = updated[0];
  if (!user) {
    // Already approved, rejected, or not this company's. Throwing rolls the whole
    // transaction back, including the emp_id_next increment — so a failed approval
    // does not burn an employee code.
    throw new AlreadyDecidedError('That request has already been decided.');
  }

  await client.query(
    `INSERT INTO compensation (company_id, user_id, monthly_salary, pf_percent,
                               allowance, effective_from, created_by)
     SELECT $1, $2, NULL, r.default_pf_percent, r.default_allowance, $3::date, $4
       FROM attendance_rules r
      WHERE r.company_id = $1`,
    [input.companyId, input.userId, user.joining_date, input.actorId],
  );

  await writeAudit(client, input.companyId, {
    actorId: input.actorId,
    actorName: input.actorName,
    actorRole: 'owner',
    action: 'employee.approve',
    entity: 'users',
    entityId: input.userId,
    after: { employeeCode, joiningDate: user.joining_date, name: user.name },
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  });

  return { employeeCode, joiningDate: String(user.joining_date) };
}

export class AlreadyDecidedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AlreadyDecidedError';
  }
}

/** A configured compensation row already occupies that effective date. */
export class EffectiveDateTakenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EffectiveDateTakenError';
  }
}

export async function rejectEmployee(
  client: PoolClient,
  input: {
    companyId: string;
    userId: string;
    actorId: string;
    actorName: string;
    reason: string;
    ip?: string | null;
    userAgent?: string | null;
  },
): Promise<void> {
  const { rowCount } = await client.query(
    // WHO AND WHEN, on the row (0035) — the counterparts of approved_by and
    // approved_at. They used to be recorded only in the audit entry below, which is
    // why the Requests screen could list rejections but not say whose they were.
    `UPDATE users
        SET status = 'rejected', rejection_reason = $2,
            rejected_at = now(), rejected_by = $3, updated_at = now()
      WHERE id = $1 AND status = 'pending'`,
    [input.userId, input.reason, input.actorId],
  );

  if ((rowCount ?? 0) === 0) {
    throw new AlreadyDecidedError('That request has already been decided.');
  }

  await writeAudit(client, input.companyId, {
    actorId: input.actorId,
    actorName: input.actorName,
    actorRole: 'owner',
    action: 'employee.reject',
    entity: 'users',
    entityId: input.userId,
    after: { reason: input.reason },
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  });
}

/**
 * §8.4 — the roster.
 *
 * `monthly_salary` comes from the compensation row in force today, and stays NULL
 * when unset so the UI can render a Set button. Coalescing it to 0 here would erase
 * the distinction the whole design protects.
 *
 * REMOVED PEOPLE ARE EXCLUDED BY DEFAULT, not hidden by the client. An owner opening
 * this screen is nearly always asking about the people who work here now, and a list
 * that grows forever with everybody who ever did is one they stop reading. `includeRemoved`
 * is what the "Show removed" toggle sends, and it is the only way to see them.
 *
 * A deleted row's `email` column holds a tombstone — 0024 rewrites it so the real
 * address is free for reuse — so `deleted_email` is what the roster must show. COALESCE
 * picks whichever is real, which keeps every caller from having to know that.
 */
export async function fetchRoster(
  client: PoolClient,
  asOf: string,
  options: { includeRemoved?: boolean } = {},
) {
  const { rows } = await client.query(
    `SELECT u.id, u.employee_code, u.name,
            COALESCE(u.deleted_email, u.email) AS email,
            u.department, u.photo_key,
            u.face_enrolled_at, u.status, u.joining_date, u.phone,
            u.deactivated_at, u.deleted_at,
            -- Only a lock still in force: an expired locked_until is history, not state.
            CASE WHEN u.locked_until > now() THEN u.locked_until END AS locked_until,
            (SELECT c.monthly_salary FROM compensation c
              WHERE c.user_id = u.id AND c.effective_from <= $1
              ORDER BY c.effective_from DESC LIMIT 1) AS monthly_salary,
            (SELECT c.overtime_rate FROM compensation c
              WHERE c.user_id = u.id AND c.effective_from <= $1
              ORDER BY c.effective_from DESC LIMIT 1) AS overtime_rate
       FROM users u
      WHERE u.status IN ('approved','inactive')
         OR ($2 AND u.status = 'deleted')
      /*
       * Removed people sort last whatever their code, so turning the toggle on appends
       * to the list an owner was already reading rather than shuffling it.
       */
      ORDER BY (u.status = 'deleted'), u.employee_code NULLS LAST, u.name`,
    [asOf, options.includeRemoved === true],
  );

  return rows.map((row) => ({
    id: row.id as string,
    employeeCode: row.employee_code as string | null,
    name: row.name as string,
    email: String(row.email),
    phone: row.phone as string | null,
    department: row.department as string | null,
    /**
     * The KEY, not a URL.
     *
     * Signing belongs to the route, which is where the storage client lives — this
     * module deliberately holds nothing but SQL. It used to return a hard-coded null
     * here, so every roster row showed a placeholder no matter what was on file.
     */
    photoKey: row.photo_key as string | null,
    /** Whether a punch can be matched against this person at all. */
    faceEnrolled: Boolean(row.face_enrolled_at),
    status: row.status as string,
    joiningDate: row.joining_date as string | null,
    monthlySalary: row.monthly_salary as string | null,
    /** The row in force today; null is "by salary" (0039). */
    overtimeRate: row.overtime_rate as string | null,
    deactivatedAt: row.deactivated_at ? new Date(row.deactivated_at).toISOString() : null,
    deletedAt: row.deleted_at ? new Date(row.deleted_at).toISOString() : null,
    /**
     * Set while too many wrong passwords have the account locked. The owner is who gets
     * the phone call — "it says my account is locked" — so the roster has to say so.
     */
    lockedUntil: row.locked_until ? new Date(row.locked_until).toISOString() : null,
  }));
}

/** Every compensation row for one person, newest first — the salary history panel. */
export async function fetchCompensationHistory(client: PoolClient, userId: string) {
  const { rows } = await client.query(
    `SELECT c.id, c.monthly_salary, c.pf_percent, c.allowance, c.overtime_rate, c.custom_fields,
            c.effective_from, c.note, c.created_at, u.name AS created_by_name
       FROM compensation c
       LEFT JOIN users u ON u.id = c.created_by
      WHERE c.user_id = $1
      ORDER BY c.effective_from DESC, c.created_at DESC`,
    [userId],
  );

  return rows.map((row) => ({
    id: row.id as string,
    monthlySalary: row.monthly_salary as string | null,
    pfPercent: String(row.pf_percent),
    allowance: String(row.allowance),
    overtimeRate: row.overtime_rate === null ? null : String(row.overtime_rate),
    customFields: row.custom_fields as unknown[],
    effectiveFrom: row.effective_from as string,
    note: row.note as string | null,
    createdAt: new Date(row.created_at).toISOString(),
    createdByName: row.created_by_name as string | null,
  }));
}

/**
 * INVARIANT 5 — compensation is append-only.
 *
 * This INSERTs. It never updates, and it could not even if it wanted to: 0003 revokes
 * UPDATE and DELETE on compensation from the app role, so an accidental UPDATE is a
 * 42501 rather than a silently rewritten salary history.
 *
 * The old row stays queryable forever, which is what §5.4's effective-dated segment
 * splitting depends on — a raise on the 16th computes days 1–15 at the old rate.
 */
export async function insertCompensation(
  client: PoolClient,
  input: {
    companyId: string;
    userId: string;
    actorId: string;
    actorName: string;
    monthlySalary: string | null;
    pfPercent: string;
    allowance: string;
    /** Price per hour of overtime, or null for "by salary" (0039). */
    overtimeRate: string | null;
    customFields: unknown[];
    effectiveFrom: string;
    note?: string | undefined;
    ip?: string | null;
    userAgent?: string | null;
  },
): Promise<string> {
  const { rows: previous } = await client.query(
    `SELECT monthly_salary, pf_percent, allowance, overtime_rate FROM compensation
      WHERE user_id = $1 AND effective_from <= $2
      ORDER BY effective_from DESC LIMIT 1`,
    [input.userId, input.effectiveFrom],
  );

  const values = [
    input.companyId,
    input.userId,
    input.monthlySalary,
    input.pfPercent,
    input.allowance,
    JSON.stringify(input.customFields),
    input.effectiveFrom,
    input.note ?? null,
    input.actorId,
    input.overtimeRate,
  ];

  /*
   * TWO STATEMENTS, NOT ONE UPSERT — and the order of the checks is the reason.
   *
   * Approval writes a row dated the joining day with a NULL salary, so an owner setting
   * pay on the day they hired somebody must FILL that placeholder rather than collide
   * with it. A row that already HAS a salary must stay untouched (append-only, §5.4) —
   * enforced by the RESTRICTIVE `fill_placeholder_only` policy from 0010.
   *
   * This used to be one `INSERT … ON CONFLICT DO UPDATE … WHERE monthly_salary IS NULL`,
   * relying on that WHERE to skip a configured row quietly. Newer PostgreSQL minor
   * releases check the UPDATE policy against the conflicting row BEFORE the WHERE, so the
   * same statement started failing with 42501 — answered as a 403 — instead of the 409
   * the owner should see. Same data, different patch release.
   *
   *   1. A plain UPDATE of the placeholder. RLS FILTERS a plain UPDATE silently, on every
   *      version: a configured row is simply not matched.
   *   2. Otherwise an INSERT with DO NOTHING, which never consults an UPDATE policy. A
   *      clash leaves nothing returned, and the caller gets EFFECTIVE_DATE_TAKEN.
   */
  const { rows: filled } = await client.query<{ id: string }>(
    `UPDATE compensation
        SET monthly_salary = $3,
            pf_percent     = $4,
            allowance      = $5,
            custom_fields  = $6::jsonb,
            note           = $8,
            created_by     = $9,
            overtime_rate  = $10
      WHERE company_id = $1 AND user_id = $2 AND effective_from = $7
        AND monthly_salary IS NULL
      RETURNING id`,
    values,
  );

  const { rows } = filled.length
    ? { rows: filled }
    : await client.query<{ id: string }>(
        `INSERT INTO compensation (company_id, user_id, monthly_salary, pf_percent,
                                   allowance, custom_fields, effective_from, note, created_by,
                                   overtime_rate)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10)
         ON CONFLICT (user_id, effective_from) DO NOTHING
         RETURNING id`,
        values,
      );

  const id = rows[0]?.id;
  if (!id) {
    /*
     * Neither statement wrote: that date already carries a configured salary, so the
     * placeholder UPDATE matched nothing and the INSERT hit the conflict. A real change
     * is already recorded on that date, and it reaches the caller as the same refusal a
     * 23505 always did — EFFECTIVE_DATE_TAKEN, not a 500.
     */
    throw new EffectiveDateTakenError(
      'A change is already recorded from that date. Pick a different effective date.',
    );
  }

  await writeAudit(client, input.companyId, {
    actorId: input.actorId,
    actorName: input.actorName,
    actorRole: 'owner',
    action: 'compensation.set',
    entity: 'compensation',
    entityId: id,
    before: previous[0] ?? null,
    after: {
      monthlySalary: input.monthlySalary,
      pfPercent: input.pfPercent,
      allowance: input.allowance,
      overtimeRate: input.overtimeRate,
      effectiveFrom: input.effectiveFrom,
    },
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  });

  return id;
}

/** The target is the owner's row. It cannot be deactivated or removed. */
export class NotRemovableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotRemovableError';
  }
}

/** Restoring somebody whose released email has since been taken by another account. */
export class EmailTakenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmailTakenError';
  }
}

export interface StatusChange {
  /** True when the row actually moved; false when it was already in that state. */
  changed: boolean;
  from: string;
  to: string;
  name: string;
  /** The real address after the change — restored on activate, released on delete. */
  email: string;
}

/**
 * Activate, deactivate or remove a roster member.
 *
 * WHAT EACH ONE ACTUALLY DOES
 *
 *   approved  Back on the roster. If they were removed, their email is taken back out
 *             of the tombstone and re-claimed — which CAN FAIL, because releasing it
 *             was the point and somebody else may have signed up with it since.
 *   inactive  Off the roster, account kept. They cannot sign in; every query that
 *             drives attendance, payroll and the absent-marking job already reads
 *             `status = 'approved'`, so this removes them from all of it without a
 *             single one of those needing to know this feature exists.
 *   deleted   Removed. The ROW SURVIVES — see 0023 for the argument — and the email is
 *             released so the address can be used again.
 *
 * WHAT IT REFUSES
 *
 * The owner, always: their row carries the company through owner_directory, and a
 * console with no owner is one nobody can get back into. Somebody still awaiting a
 * decision, too — that is Requests' job, and passing through here would skip the
 * employee-code allocation that makes them a member.
 *
 * SESSIONS ARE NOT ENDED HERE. `self_only` on refresh_sessions keys on app.user_id,
 * which in this transaction is the OWNER, so the revoking UPDATE would match nothing.
 * The route does it afterwards in a system context — the same split the delegate
 * password reset makes, and for the same reason.
 *
 * The caller must already be inside a transaction with the tenant context set.
 */
export async function setEmployeeStatus(
  client: PoolClient,
  input: {
    companyId: string;
    userId: string;
    actorId: string;
    actorName: string;
    status: 'approved' | 'inactive' | 'deleted';
    reason?: string | undefined;
    ip?: string | null;
    userAgent?: string | null;
  },
): Promise<StatusChange> {
  const { rows: current } = await client.query<{
    role: string;
    status: string;
    name: string;
    email: string;
    deleted_email: string | null;
  }>(`SELECT role, status, name, email, deleted_email FROM users WHERE id = $1`, [
    input.userId,
  ]);

  const row = current[0];
  // RLS already scoped this to the company, so "no row" and "another company's row"
  // are the same answer here — and must be, or this becomes a probe for who exists
  // elsewhere.
  if (!row) throw new NotRemovableError('No such employee on this roster.');

  if (row.role === 'owner') {
    throw new NotRemovableError(
      'The owner account cannot be deactivated or removed. It is what the company is ' +
        'registered against, and without it nobody could sign in to undo this.',
    );
  }

  if (row.status === 'pending' || row.status === 'rejected') {
    throw new NotRemovableError(
      'That person is not on the roster yet. Approve or decline their request on the ' +
        'Requests page first.',
    );
  }

  // Idempotent on purpose: two taps on a slow connection are one decision, and the
  // second must not be an error the owner has to read and dismiss.
  if (row.status === input.status) {
    return {
      changed: false,
      from: row.status,
      to: input.status,
      name: row.name,
      email: row.deleted_email ?? row.email,
    };
  }

  const restoring = row.status === 'deleted';

  try {
    if (input.status === 'deleted') {
      /*
       * THE TOMBSTONE IS WHAT RELEASES THE ADDRESS.
       *
       * `UNIQUE (company_id, email)` from 0001 is still on this table, so leaving the
       * email in place would keep blocking a fresh signup within this company even
       * after 0024's directory row is gone. Both have to let go, so the column is
       * rewritten and the real address moves to `deleted_email`.
       *
       * The timestamp is in the tombstone because delete -> restore -> delete is a
       * sequence an owner can perform, and two identical tombstones on one person's
       * row would collide on that same unique constraint.
       */
      await client.query(
        `UPDATE users
            SET status = 'deleted',
                deleted_email = email,
                email = email || '.deleted.' || to_char(now(), 'YYYYMMDDHH24MISSMS'),
                deleted_at = now(),
                -- They stopped being active whenever they stopped; if that was already
                -- recorded, deletion does not restamp it.
                deactivated_at = COALESCE(deactivated_at, now()),
                rejection_reason = COALESCE($2, rejection_reason),
                updated_at = now()
          WHERE id = $1`,
        [input.userId, input.reason ?? null],
      );
    } else if (input.status === 'inactive') {
      await client.query(
        `UPDATE users
            SET status = 'inactive',
                deactivated_at = now(),
                -- Restoring a removed account takes its address back out of the
                -- tombstone. On an already-live account both of these are no-ops.
                email = COALESCE(deleted_email, email),
                deleted_email = NULL,
                deleted_at = NULL,
                rejection_reason = COALESCE($2, rejection_reason),
                updated_at = now()
          WHERE id = $1`,
        [input.userId, input.reason ?? null],
      );
    } else {
      await client.query(
        `UPDATE users
            SET status = 'approved',
                email = COALESCE(deleted_email, email),
                deleted_email = NULL,
                deactivated_at = NULL,
                deleted_at = NULL,
                rejection_reason = NULL,
                updated_at = now()
          WHERE id = $1`,
        [input.userId],
      );
    }
  } catch (err) {
    /*
     * 23505 on the way back in means the released address now belongs to somebody
     * else — 0024's trigger refuses the claim rather than letting one account take
     * another's email, and that refusal arrives here as a unique violation.
     *
     * Only translated while restoring. Any other 23505 is a genuine fault and is
     * rethrown, because reporting a database problem as a name clash would send an
     * owner looking for an account that does not exist.
     */
    if (restoring && (err as { code?: string }).code === '23505') {
      throw new EmailTakenError(
        `${row.deleted_email ?? row.email} now belongs to a different account — it was ` +
          `released when this person was removed. Their record can be restored once that ` +
          `address is free again, or they can sign up with a new one.`,
      );
    }
    throw err;
  }

  const { rows: after } = await client.query<{
    email: string;
    deleted_email: string | null;
  }>(`SELECT email, deleted_email FROM users WHERE id = $1`, [input.userId]);

  const settled = after[0]?.deleted_email ?? after[0]?.email ?? row.email;

  await writeAudit(client, input.companyId, {
    actorId: input.actorId,
    actorName: input.actorName,
    actorRole: 'owner',
    /*
     * One action name per transition rather than a single 'employee.status'. The audit
     * log is read by a person asking "who removed Raj", and a filter that answers that
     * without also returning every reactivation is worth three strings.
     */
    action:
      input.status === 'deleted'
        ? 'employee.delete'
        : input.status === 'inactive'
          ? 'employee.deactivate'
          : 'employee.activate',
    entity: 'users',
    entityId: input.userId,
    before: { status: row.status, email: row.deleted_email ?? row.email },
    after: { status: input.status, email: settled, reason: input.reason ?? null },
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  });

  return {
    changed: true,
    from: row.status,
    to: input.status,
    name: row.name,
    email: settled,
  };
}

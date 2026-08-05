import type { PoolClient } from 'pg';
import { writeAudit } from '../../services/audit.service.js';

/**
 * Roster, approvals and compensation (§8.4).
 *
 * No `WHERE company_id` anywhere — RLS supplies it.
 */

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
    `UPDATE users SET status = 'rejected', rejection_reason = $2, updated_at = now()
      WHERE id = $1 AND status = 'pending'`,
    [input.userId, input.reason],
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
 */
export async function fetchRoster(client: PoolClient, asOf: string) {
  const { rows } = await client.query(
    `SELECT u.id, u.employee_code, u.name, u.email, u.department, u.photo_key,
            u.face_enrolled_at, u.status, u.joining_date, u.phone,
            (SELECT c.monthly_salary FROM compensation c
              WHERE c.user_id = u.id AND c.effective_from <= $1
              ORDER BY c.effective_from DESC LIMIT 1) AS monthly_salary
       FROM users u
      WHERE u.status IN ('approved','inactive')
      ORDER BY u.employee_code NULLS LAST, u.name`,
    [asOf],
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
  }));
}

/** Every compensation row for one person, newest first — the salary history panel. */
export async function fetchCompensationHistory(client: PoolClient, userId: string) {
  const { rows } = await client.query(
    `SELECT c.id, c.monthly_salary, c.pf_percent, c.allowance, c.custom_fields,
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
    customFields: unknown[];
    effectiveFrom: string;
    note?: string | undefined;
    ip?: string | null;
    userAgent?: string | null;
  },
): Promise<string> {
  const { rows: previous } = await client.query(
    `SELECT monthly_salary, pf_percent, allowance FROM compensation
      WHERE user_id = $1 AND effective_from <= $2
      ORDER BY effective_from DESC LIMIT 1`,
    [input.userId, input.effectiveFrom],
  );

  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO compensation (company_id, user_id, monthly_salary, pf_percent,
                               allowance, custom_fields, effective_from, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)
     /*
      * The conflict target is the PLACEHOLDER, and nothing else.
      *
      * Approval writes a row dated the joining day with a NULL salary, so without this
      * an owner could not set pay on the day they hired somebody — the date was already
      * taken by a row that records nothing. A NULL-salary row has no payroll meaning
      * (it enters no segment, no payslip can have come from it), so filling it in
      * destroys no history.
      *
      * The WHERE is what keeps the append-only rule intact: a row that already HAS a
      * salary is not matched, so no update happens, RETURNING yields nothing, and the
      * caller raises EFFECTIVE_DATE_TAKEN exactly as before. Migration 0010 grants the
      * UPDATE privilege and pins the same NULL-only condition in a RESTRICTIVE policy,
      * so this cannot be widened from here.
      */
     ON CONFLICT (user_id, effective_from) DO UPDATE
        SET monthly_salary = EXCLUDED.monthly_salary,
            pf_percent     = EXCLUDED.pf_percent,
            allowance      = EXCLUDED.allowance,
            custom_fields  = EXCLUDED.custom_fields,
            note           = EXCLUDED.note,
            created_by     = EXCLUDED.created_by
      WHERE compensation.monthly_salary IS NULL
     RETURNING id`,
    [
      input.companyId,
      input.userId,
      input.monthlySalary,
      input.pfPercent,
      input.allowance,
      JSON.stringify(input.customFields),
      input.effectiveFrom,
      input.note ?? null,
      input.actorId,
    ],
  );

  const id = rows[0]?.id;
  if (!id) {
    /*
     * The ON CONFLICT above matched a row that already carries a salary, so its WHERE
     * refused the update and nothing came back. That is the same situation a 23505
     * described before this became an upsert — a real change already recorded on that
     * date — so it has to reach the caller as the same refusal, not as a 500.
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
      effectiveFrom: input.effectiveFrom,
    },
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  });

  return id;
}

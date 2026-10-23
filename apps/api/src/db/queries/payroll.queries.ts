import type { PoolClient } from 'pg';
import type { CompensationRow, OvertimeDay } from '../../services/payroll.service.js';

/**
 * Payroll reads.
 *
 * NOTE THE ABSENT PREDICATE: not one query here writes `WHERE company_id = ...`.
 * RLS supplies it, and a hand-written one is a smell that the context is missing —
 * because if it were missing, RLS would return zero rows rather than raise, and the
 * hand-written predicate would hide that.
 */

/**
 * IS THIS ATTENDANCE ROW (`a`) A DAY OF PAID LEAVE — the one predicate both readers
 * below share, so the monthly figure and the day-by-day split cannot disagree.
 *
 * TWO SOURCES, AND THE ORDER MATTERS. A leave day's kind normally comes from the
 * approved request that produced it. A day the owner CORRECTED to leave (0033) has no
 * request — nobody asked — so its kind is on the row, and where the row says one it is
 * the whole answer: a correction to UNPAID leave over a paid request must not be paid
 * because of the request it overruled. The `IS NULL` is what makes that so.
 *
 * A constant with no parameters in it, spliced into two statements — nothing here comes
 * from a caller.
 */
const PAID_LEAVE_DAY = `(
  a.day_status = 'leave'
  AND (
    a.status_override_leave_type = 'paid'
    OR (a.status_override_leave_type IS NULL AND EXISTS (
          SELECT 1 FROM leave_requests l
           WHERE l.user_id = a.user_id
             AND l.status = 'approved'
             AND l.leave_type = 'paid'
             AND a.work_date BETWEEN l.from_date AND l.to_date))
  )
)`;

export interface AttendanceCounts {
  presentDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
}

/**
 * §5.3 — every count from ONE query.
 *
 * `present_days` deliberately includes half days: they are counted here AND
 * subtracted in the engine, then added back at half rate. That is exactly why a half
 * day is not paid twice.
 *
 * Weekend and holiday rows match none of the filters, so they contribute to no count
 * at all (§5.5) — neither present nor absent.
 */
export async function fetchAttendanceCounts(
  client: PoolClient,
  userId: string,
  from: string,
  to: string,
): Promise<AttendanceCounts> {
  const { rows } = await client.query<{
    present_days: string;
    half_days: string;
    absent_days: string;
    leave_days: string;
  }>(
    `SELECT
       count(*) FILTER (WHERE day_status IN ('present','half_day')) AS present_days,
       count(*) FILTER (WHERE day_status = 'half_day')              AS half_days,
       count(*) FILTER (WHERE day_status = 'absent')                AS absent_days,
       count(*) FILTER (WHERE day_status = 'leave')                 AS leave_days
     FROM attendance
     WHERE user_id = $1 AND work_date BETWEEN $2 AND $3`,
    [userId, from, to],
  );

  const row = rows[0];
  return {
    presentDays: Number(row?.present_days ?? 0),
    halfDays: Number(row?.half_days ?? 0),
    absentDays: Number(row?.absent_days ?? 0),
    leaveDays: Number(row?.leave_days ?? 0),
  };
}

/**
 * Day-by-day statuses, needed only when the period is split by a mid-month raise —
 * the aggregate counts above cannot say which side of the boundary a day fell on.
 *
 * Paid leave is folded in from leave_requests rather than read off day_status:
 * `leave` does not distinguish paid from unpaid, and only paid leave earns a day.
 *
 * See PAID_LEAVE_DAY for the one other place a leave day's kind can come from.
 */
export async function fetchDayStatuses(
  client: PoolClient,
  userId: string,
  from: string,
  to: string,
): Promise<Map<string, 'present' | 'half_day' | 'paid_leave'>> {
  const { rows } = await client.query<{ work_date: string; kind: 'present' | 'half_day' | 'paid_leave' }>(
    `SELECT a.work_date,
            CASE
              WHEN a.day_status = 'half_day' THEN 'half_day'
              WHEN a.day_status = 'present'  THEN 'present'
              ELSE 'paid_leave'
            END AS kind
       FROM attendance a
      WHERE a.user_id = $1
        AND a.work_date BETWEEN $2 AND $3
        AND (
          a.day_status IN ('present','half_day')
          OR ${PAID_LEAVE_DAY}
        )
      ORDER BY a.work_date`,
    [userId, from, to],
  );

  return new Map(rows.map((r) => [r.work_date, r.kind]));
}

/**
 * The PAID NON-WORKING days in a range: week offs from the rules, holidays from the
 * table. Merged into the day map so buildSegments attributes them like any other day.
 *
 * WEEK OFFS COME FROM THE RULES, not from attendance. markAbsent deliberately skips
 * week offs rather than writing rows for them, so a Sunday nobody punched on has no
 * attendance row at all — reading them from the table would silently pay nobody for
 * their Sundays and the bug would look like a rounding error.
 *
 * `notBefore` is the joining date. Without it a new hire is paid for every Sunday
 * since the start of the month they joined in.
 */
export async function fetchNonWorkingDays(
  client: PoolClient,
  input: {
    from: string;
    to: string;
    weekOffDays: readonly number[];
    notBefore: string | null;
  },
): Promise<Map<string, 'week_off' | 'holiday'>> {
  const days = new Map<string, 'week_off' | 'holiday'>();
  const start = input.notBefore && input.notBefore > input.from ? input.notBefore : input.from;
  if (start > input.to) return days;

  const offDays = new Set(input.weekOffDays);
  const cursor = new Date(`${start}T00:00:00Z`);
  const end = new Date(`${input.to}T00:00:00Z`);
  while (cursor <= end) {
    if (offDays.has(cursor.getUTCDay())) {
      days.set(cursor.toISOString().slice(0, 10), 'week_off');
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  const { rows } = await client.query<{ holiday_date: string }>(
    `SELECT holiday_date::text AS holiday_date FROM holidays
      WHERE holiday_date BETWEEN $1 AND $2`,
    [start, input.to],
  );
  // A holiday that lands on a Sunday is ONE paid day, not two — writing it over the
  // week-off entry keeps the map one-key-per-date, which is what stops the double.
  for (const row of rows) days.set(row.holiday_date, 'holiday');

  return days;
}

/**
 * The APPROVED overtime in a range, by date — see FORMULA_VERSION 3.
 *
 * `overtime_approved`, not `overtime_minutes > 0` alone: with approval switched on the
 * minutes are a proposal until the owner agrees, and with it off the drain approves them
 * as they are earned, so the one column answers both policies.
 *
 * THE DAY'S FULL-DAY LENGTH COMES OFF THE ROW. It is what the by-salary rate divides by,
 * and reading the company's current figure instead would re-price every past month the
 * day a full day is redefined — the exact thing rules_snapshot exists to prevent. Rows
 * from before the snapshot carried it fall back to the schema default.
 */
export async function fetchApprovedOvertime(
  client: PoolClient,
  userId: string,
  from: string,
  to: string,
): Promise<Map<string, OvertimeDay>> {
  const { rows } = await client.query<{
    work_date: string;
    overtime_minutes: number;
    full_day_minutes: number;
  }>(
    `SELECT work_date::text AS work_date, overtime_minutes,
            COALESCE((rules_snapshot->>'minFullDayMinutes')::int, 480) AS full_day_minutes
       FROM attendance
      WHERE user_id = $1
        AND work_date BETWEEN $2 AND $3
        AND overtime_approved
        AND overtime_minutes > 0
      ORDER BY work_date`,
    [userId, from, to],
  );

  return new Map(
    rows.map((row) => [
      row.work_date,
      { minutes: Number(row.overtime_minutes), fullDayMinutes: Number(row.full_day_minutes) },
    ]),
  );
}

/** Approved PAID leave days in the period, before clamping to the monthly allowance. */
export async function fetchPaidLeaveTaken(
  client: PoolClient,
  userId: string,
  from: string,
  to: string,
): Promise<number> {
  const { rows } = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n
       FROM attendance a
      WHERE a.user_id = $1
        AND a.work_date BETWEEN $2 AND $3
        AND ${PAID_LEAVE_DAY}`,
    [userId, from, to],
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * §5.4 — every compensation row that overlaps the period, plus the one in force when
 * it started.
 *
 * The `<= from` row is not optional. A salary set in January with no change since is
 * the salary in force on 1 July, and taking only rows inside the period would find
 * none and compute a month at zero.
 */
export async function fetchCompensationSegments(
  client: PoolClient,
  userId: string,
  from: string,
  to: string,
): Promise<CompensationRow[]> {
  const { rows } = await client.query<{
    effective_from: string;
    monthly_salary: string | null;
    pf_percent: string;
    allowance: string;
    overtime_rate: string | null;
    custom_fields: { label: string; amount: number | string; taxable: boolean }[];
  }>(
    `(SELECT effective_from, monthly_salary, pf_percent, allowance, overtime_rate, custom_fields
        FROM compensation
       WHERE user_id = $1 AND effective_from <= $2
       ORDER BY effective_from DESC
       LIMIT 1)
     UNION ALL
     (SELECT effective_from, monthly_salary, pf_percent, allowance, overtime_rate, custom_fields
        FROM compensation
       WHERE user_id = $1 AND effective_from > $2 AND effective_from <= $3
       ORDER BY effective_from ASC)`,
    [userId, from, to],
  );

  return rows.map((row) => ({
    effectiveFrom: row.effective_from,
    monthlySalary: row.monthly_salary,
    pfPercent: row.pf_percent,
    allowance: row.allowance,
    overtimeRate: row.overtime_rate,
    customAdditions: sumCustomFields(row.custom_fields),
  }));
}

/**
 * Custom fields are arbitrary labelled amounts and may be negative (a deduction),
 * which is the only way payable can go negative and the reason for the clamp.
 *
 * Summed as strings via a plain decimal accumulation rather than Number, so a
 * three-paisa travel allowance does not arrive as 800.0000000001.
 */
function sumCustomFields(
  fields: { amount: number | string }[] | null,
): string {
  if (!fields || fields.length === 0) return '0';
  // Values come from JSONB and may be numbers; String() first so decimal.js parses
  // the literal rather than a float that has already lost precision.
  let paise = 0n;
  for (const field of fields) {
    const [whole = '0', frac = '0'] = String(field.amount).split('.');
    const sign = whole.trim().startsWith('-') ? -1n : 1n;
    const wholePart = BigInt(whole.replace('-', '').trim() || '0');
    const fracPart = BigInt((frac + '00').slice(0, 2));
    paise += sign * (wholePart * 100n + fracPart);
  }
  const sign = paise < 0n ? '-' : '';
  const abs = paise < 0n ? -paise : paise;
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

export interface SnapshotInput {
  companyId: string;
  userId: string;
  period: string;
  monthDays: number;
  presentDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  paidLeaveDays: number;
  fullDays: string;
  grossEarned: string;
  allowance: string;
  customAdditions: string;
  pfAmount: string;
  overtimeMinutes: number;
  overtimePay: string;
  payable: string | null;
  warningFlags: string[];
  formulaVersion: number;
  breakdown: unknown;
}

/**
 * §5.6 — freeze a month.
 *
 * ON CONFLICT DO NOTHING, not DO UPDATE. Once a month is frozen it stays frozen:
 * reports read the snapshot rather than recomputing, so a late edit to old attendance
 * cannot silently change a figure somebody has already been paid.
 */
export async function insertSnapshot(client: PoolClient, input: SnapshotInput): Promise<boolean> {
  const { rowCount } = await client.query(
    `INSERT INTO payroll_snapshots
       (company_id, user_id, period, month_days, present_days, half_days, absent_days,
        leave_days, paid_leave_days, full_days, gross_earned, allowance,
        custom_additions, pf_amount, payable, warning_flags, formula_version, breakdown,
        overtime_minutes, overtime_pay)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,
             $19,$20)
     ON CONFLICT (user_id, period) DO NOTHING`,
    [
      input.companyId,
      input.userId,
      input.period,
      input.monthDays,
      input.presentDays,
      input.halfDays,
      input.absentDays,
      input.leaveDays,
      input.paidLeaveDays,
      input.fullDays,
      input.grossEarned,
      input.allowance,
      input.customAdditions,
      input.pfAmount,
      // NULL when no salary was configured, never 0 (§5.5). 0007 made the column
      // nullable so the database enforces that distinction rather than a convention.
      input.payable,
      input.warningFlags,
      input.formulaVersion,
      JSON.stringify(input.breakdown),
      input.overtimeMinutes,
      input.overtimePay,
    ],
  );
  return (rowCount ?? 0) > 0;
}

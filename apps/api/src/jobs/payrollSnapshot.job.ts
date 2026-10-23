import type { Pool, PoolClient } from 'pg';
import {
  buildSegments,
  clampPaidLeave,
  computePayroll,
  daysInMonth,
  type PaidDayKind,
} from '../services/payroll.service.js';
import {
  fetchApprovedOvertime,
  fetchAttendanceCounts,
  fetchCompensationSegments,
  fetchDayStatuses,
  fetchNonWorkingDays,
  fetchPaidLeaveTaken,
  insertSnapshot,
} from '../db/queries/payroll.queries.js';
import { activeDuringPeriod } from '../db/queries/employees.queries.js';
import { queryRules, rulesForUser } from '../services/rules.service.js';

/**
 * §5.6 — freeze the previous month.
 *
 * Runs on the 1st. Reports read the snapshot rather than recomputing, so a late edit
 * to old attendance cannot silently change a figure somebody has already been paid.
 * That is the whole point: recomputation is not a feature here, it is the bug.
 *
 * Runs under withCompany's 'system' role. It must see every user in the company, and
 * a request-scoped context could not.
 */

export interface SnapshotJobResult {
  period: string;
  companies: number;
  users: number;
  written: number;
  /** Already frozen — a re-run is a no-op, not an overwrite. */
  skipped: number;
  warnings: { userId: string; flags: string[] }[];
}

/** The month before the given one, as 'YYYY-MM'. */
export function previousPeriod(reference: Date): string {
  const year = reference.getUTCFullYear();
  const month = reference.getUTCMonth(); // 0-based, so this is already last month
  const target = month === 0 ? { y: year - 1, m: 12 } : { y: year, m: month };
  return `${target.y}-${String(target.m).padStart(2, '0')}`;
}

export function periodBounds(period: string): { from: string; to: string } {
  const days = daysInMonth(period);
  return { from: `${period}-01`, to: `${period}-${String(days).padStart(2, '0')}` };
}

/**
 * Snapshots one company. Exported so the job can be driven per-company and tested
 * without a scheduler.
 */
export async function snapshotCompany(
  client: PoolClient,
  companyId: string,
  period: string,
): Promise<Omit<SnapshotJobResult, 'period' | 'companies'>> {
  const { from, to } = periodBounds(period);
  const monthDays = daysInMonth(period);

  // No company_id predicate — RLS supplies it.
  //
  // joining_date comes back too: week offs are paid days now, and somebody hired on the
  // 20th is not owed the Sundays before they started.
  const { rows: users } = await client.query<{ id: string; joining_date: string | null }>(
    /*
     * `activeDuringPeriod`, not `status = 'approved'` — somebody let go on the 20th
     * still worked the first nineteen days, and this is the job that pays them for it.
     * See the note on that helper for why a status read in the present tense silently
     * drops a leaver's final month.
     */
    `SELECT id, joining_date::text AS joining_date
       FROM users
      WHERE ${activeDuringPeriod(2)} AND (joining_date IS NULL OR joining_date <= $1)`,
    [to, from],
  );

  /*
   * THE RULES, READ FRESH AND RESOLVED PER PERSON (0039). Not through the cache: a
   * freeze is the one read that must say what the database says this minute. The
   * timezone only labels the object — nothing about pay depends on it — and `companies`
   * sits outside RLS, so a plain lookup by id is the right read for it.
   */
  const { rows: companyRows } = await client.query<{ timezone: string }>(
    `SELECT timezone FROM companies WHERE id = $1`,
    [companyId],
  );
  const rules = await queryRules(client, companyId, companyRows[0]?.timezone ?? 'UTC');

  let written = 0;
  let skipped = 0;
  const warnings: { userId: string; flags: string[] }[] = [];

  for (const user of users) {
    const compensation = await fetchCompensationSegments(client, user.id, from, to);

    if (compensation.length === 0) {
      // No compensation row at all. The approval transaction creates one with a NULL
      // salary, so this means something is wrong upstream rather than that the person
      // has no salary — recording a 0 month would bury it.
      warnings.push({ userId: user.id, flags: ['NO_COMPENSATION_ROW'] });
      continue;
    }

    // THEIR week and THEIR leave cap — the group's where they are in one, the
    // company's otherwise. A company with no rules row at all pays nobody for Sundays
    // and caps paid leave at zero, which is what it always did.
    const personal = rules ? rulesForUser(rules, user.id) : null;
    const paidLeavePerMonth = personal?.paidLeavePerMonth ?? 0;
    const weekOffDaysRule = personal?.weekOffDays ?? [];

    const counts = await fetchAttendanceCounts(client, user.id, from, to);
    const paidLeaveTaken = await fetchPaidLeaveTaken(client, user.id, from, to);
    const paidLeaveDays = clampPaidLeave(paidLeaveTaken, paidLeavePerMonth);
    // Approved overtime, dated, so a mid-month rate change splits it like the days.
    const overtime = await fetchApprovedOvertime(client, user.id, from, to);

    /*
     * Week offs and holidays are paid days (formula version 2), and they come from the
     * RULES rather than from attendance — markAbsent writes no row for a week off, so
     * reading them from the table would pay nobody for their Sundays.
     *
     * Clamped to the joining date: a person hired on the 20th is not owed the Sundays
     * of the first three weeks.
     */
    const nonWorking = await fetchNonWorkingDays(client, {
      from,
      to,
      weekOffDays: weekOffDaysRule,
      notBefore: user.joining_date,
    });
    const attended = await fetchDayStatuses(client, user.id, from, to);

    /**
     * THE TWO SETS ARE MADE DISJOINT HERE, not assumed to be.
     *
     * A date carrying attendance is dropped from the calendar set before anything is
     * counted. In production they cannot overlap — deriveDayStatus classifies a
     * week-off date as 'weekend' even when it was worked, so it never becomes
     * 'present' — but that is a guarantee made in a different file, and if it ever
     * stopped holding this loop would pay the same day twice: once as attendance and
     * once as a week off. Subtracting costs one pass and removes the assumption.
     */
    for (const date of attended.keys()) nonWorking.delete(date);

    const weekOffDays = [...nonWorking.values()].filter((k) => k === 'week_off').length;
    const holidayDays = [...nonWorking.values()].filter((k) => k === 'holiday').length;

    // The day-by-day split is only needed when the period is actually split by a
    // mid-month raise; otherwise the aggregate counts already describe the month.
    const segments =
      compensation.length === 1
        ? [
            {
              days: monthDays,
              presentDays: counts.presentDays,
              halfDays: counts.halfDays,
              paidLeaveDays,
              weekOffDays,
              holidayDays,
              monthlySalary: compensation[0]?.monthlySalary ?? null,
              pfPercent: compensation[0]?.pfPercent ?? '0',
              allowance: compensation[0]?.allowance ?? '0',
              customAdditions: compensation[0]?.customAdditions ?? '0',
              overtimeRate: compensation[0]?.overtimeRate ?? null,
              overtimeDays: [...overtime.values()],
            },
          ]
        : buildSegments(
            from,
            to,
            compensation,
            new Map<string, PaidDayKind>([...nonWorking, ...attended]),
            overtime,
          );

    const result = computePayroll({ daysInMonth: monthDays, segments });

    const inserted = await insertSnapshot(client, {
      companyId,
      userId: user.id,
      period,
      monthDays,
      presentDays: counts.presentDays,
      halfDays: counts.halfDays,
      absentDays: counts.absentDays,
      leaveDays: counts.leaveDays,
      paidLeaveDays,
      fullDays: result.fullDays,
      grossEarned: result.grossEarned,
      allowance: result.allowance,
      customAdditions: result.customAdditions,
      pfAmount: result.pfAmount,
      overtimeMinutes: result.overtimeMinutes,
      overtimePay: result.overtimePay,
      payable: result.payable,
      warningFlags: result.warningFlags,
      formulaVersion: result.formulaVersion,
      breakdown: result.breakdown,
    });

    if (inserted) written += 1;
    else skipped += 1;

    if (result.warningFlags.length > 0) {
      warnings.push({ userId: user.id, flags: result.warningFlags });
    }
  }

  return { users: users.length, written, skipped, warnings };
}

/**
 * Every active company, one transaction each.
 *
 * Per company rather than one big transaction: a failure while freezing company 40
 * must not roll back the 39 already done, and each company's work is independent.
 */
export async function runPayrollSnapshot(
  pool: Pool,
  period: string,
  log: (message: string, meta?: Record<string, unknown>) => void = () => {},
): Promise<SnapshotJobResult> {
  const { rows: companies } = await pool.query<{ id: string }>(
    `SELECT id FROM companies WHERE status = 'active'`,
  );

  const total: SnapshotJobResult = {
    period,
    companies: companies.length,
    users: 0,
    written: 0,
    skipped: 0,
    warnings: [],
  };

  for (const company of companies) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.role', 'system', true)`,
        [company.id],
      );

      const result = await snapshotCompany(client, company.id, period);
      await client.query('COMMIT');

      total.users += result.users;
      total.written += result.written;
      total.skipped += result.skipped;
      total.warnings.push(...result.warnings);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      log('payroll snapshot failed for company', {
        companyId: company.id,
        error: String((err as Error).message),
      });
    } finally {
      client.release();
    }
  }

  return total;
}

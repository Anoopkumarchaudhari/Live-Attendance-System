import type { Pool, PoolClient } from 'pg';
import { localDayOfWeek, toRulesSnapshot, type DerivationRules } from '../services/attendance.service.js';

/**
 * §6.5 — the nightly absence job.
 *
 * Without this, absence is an absence of data: nothing to count, nothing to chart,
 * and nothing to pay against. The dashboard cannot show "3 absent" by finding rows
 * that do not exist.
 *
 * Working days only. Weekends, holidays, approved leave and pre-joining dates are
 * excluded — they are neither present nor absent (§5.5), so a row for them would
 * enter payroll counts that must not include them.
 */

export interface MarkAbsentResult {
  companyId: string;
  workDate: string;
  /** Zero on a non-working day: the job ran and correctly did nothing. */
  inserted: number;
  skippedReason?: 'weekend' | 'holiday';
}

/**
 * Marks one company's absences for one local date.
 *
 * The client must already carry a system context — this acts across every user in the
 * company, which a request-scoped context cannot.
 */
export async function markAbsentForCompany(
  client: PoolClient,
  companyId: string,
  workDate: string,
  rules: DerivationRules,
): Promise<MarkAbsentResult> {
  // A week-off is not an absence. Checked in the company's zone, because a company
  // outside IST has its own week.
  if (rules.weekOffDays.includes(localDayOfWeek(workDate))) {
    return { companyId, workDate, inserted: 0, skippedReason: 'weekend' };
  }

  const { rows: holidays } = await client.query(
    `SELECT 1 FROM holidays WHERE holiday_date = $1`,
    [workDate],
  );
  if (holidays.length > 0) {
    return { companyId, workDate, inserted: 0, skippedReason: 'holiday' };
  }

  // The §6.5 statement, verbatim in shape.
  //
  //   - status = 'approved'     : pending and rejected joiners are not staff yet
  //   - joining_date <= date    : days before someone joined are not their days
  //   - NOT EXISTS attendance   : never overwrite a real punch
  //   - NOT EXISTS approved leave: leave is not absence
  //   - ON CONFLICT DO NOTHING  : re-running the job is a no-op, not a duplicate
  //
  // No company_id predicate: RLS supplies it.
  const { rowCount } = await client.query(
    `INSERT INTO attendance (company_id, user_id, work_date, day_status,
                             live_status, rules_snapshot)
     SELECT u.company_id, u.id, $1, 'absent', 'not_started', $2::jsonb
       FROM users u
      WHERE u.status = 'approved'
        AND u.joining_date IS NOT NULL
        AND u.joining_date <= $1::date
        AND NOT EXISTS (SELECT 1 FROM attendance a
                         WHERE a.user_id = u.id AND a.work_date = $1::date)
        AND NOT EXISTS (SELECT 1 FROM leave_requests l
                         WHERE l.user_id = u.id AND l.status = 'approved'
                           AND $1::date BETWEEN l.from_date AND l.to_date)
     ON CONFLICT (company_id, user_id, work_date) DO NOTHING`,
    [workDate, JSON.stringify(toRulesSnapshot(rules))],
  );

  return { companyId, workDate, inserted: rowCount ?? 0 };
}

/**
 * Every active company, each on ITS OWN local date.
 *
 * A single server-side "yesterday" would be wrong for any company outside the
 * server's zone — which is the whole reason companies.timezone exists. `now` is a
 * parameter so the job is testable without waiting for midnight.
 */
export async function runMarkAbsent(
  pool: Pool,
  now: Date,
  loadRulesFor: (client: PoolClient, companyId: string, timezone: string) => Promise<DerivationRules | null>,
  log: (message: string, meta?: Record<string, unknown>) => void = () => {},
): Promise<MarkAbsentResult[]> {
  const { rows: companies } = await pool.query<{ id: string; timezone: string }>(
    `SELECT id, timezone FROM companies WHERE status = 'active'`,
  );

  const results: MarkAbsentResult[] = [];

  for (const company of companies) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.role', 'system', true)`,
        [company.id],
      );

      const rules = await loadRulesFor(client, company.id, company.timezone);
      if (!rules) {
        await client.query('ROLLBACK');
        log('no attendance_rules row; skipping', { companyId: company.id });
        continue;
      }

      // The company's own local date for `now`, not the server's.
      const { rows: dateRows } = await client.query<{ work_date: string }>(
        `SELECT ($1::timestamptz AT TIME ZONE $2)::date::text AS work_date`,
        [now.toISOString(), company.timezone],
      );
      const workDate = dateRows[0]?.work_date;
      if (!workDate) {
        await client.query('ROLLBACK');
        continue;
      }

      const result = await markAbsentForCompany(client, company.id, workDate, rules);
      await client.query('COMMIT');
      results.push(result);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      log('markAbsent failed for company', {
        companyId: company.id,
        error: String((err as Error).message),
      });
    } finally {
      client.release();
    }
  }

  return results;
}

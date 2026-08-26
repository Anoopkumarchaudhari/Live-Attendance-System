import type { Pool, PoolClient } from 'pg';
import {
  datesUpTo,
  localDayOfWeek,
  toRulesSnapshot,
  type DerivationRules,
} from '../services/attendance.service.js';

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
  /**
   * How many days this run covered. 1 on an ordinary night; more when it found a gap
   * and filled it. Reported rather than inferred, because "inserted 0" is ambiguous —
   * it is equally a weekend and a job that never looked at the four days it missed.
   */
  caughtUp?: number;
}

/**
 * How far back a gap is worth repairing.
 *
 * Long enough to cover any outage somebody would still want fixed automatically — a
 * fortnight of downtime, a machine that was off over a holiday — and short enough that
 * this can never quietly turn into backfilling a year. A gap wider than this is not a
 * missed cron tick; it is a database that needs looking at by a person.
 */
const CATCHUP_DAYS = 31;

/** A calendar date shifted by whole days. UTC, because these are dates, not instants. */
function shiftDate(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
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

      /**
       * IT CATCHES UP. This job used to mark exactly one day — the one it woke on —
       * and that made a day's absences depend on the server being alive at 00:15.
       *
       * It is not: a deploy, a restart, a crash, a host reboot, or a laptop that was
       * shut at midnight all land squarely on it. And the loss is silent and permanent.
       * Nothing retries, the day simply has no rows, and every screen reads that as a
       * day on which nobody was expected — the attendance table skips it, the dashboard
       * counts nobody absent, and payroll pays as though it never happened. The first
       * anybody notices is a month later, wondering why a table stops on the 21st.
       *
       * So the job asks what the last day it recorded was, and does every working day
       * since. Nothing about the per-day work changes: it already refuses to touch a day
       * that has a row, so re-running over days it has already done is a no-op, and a
       * real punch can never be overwritten by it.
       *
       * `max(work_date)` and not `min(joining_date)`: the question is "where did I stop",
       * not "when did this company start". Reading it under RLS scopes it to this
       * company, which is what makes a busy tenant's gap independent of a quiet one's.
       */
      const { rows: lastRows } = await client.query<{ last: string | null }>(
        `SELECT max(work_date)::text AS last FROM attendance`,
      );
      const last = lastRows[0]?.last ?? null;

      /*
       * The window is bounded on both ends, and the floor matters as much as the ceiling.
       *
       * Without one, a company whose attendance table is empty — a brand-new tenant, or
       * a restored database — would have no `last` to start from, and a first run would
       * either do nothing or try to fill from the beginning of time. CATCHUP_DAYS is how
       * far back a gap is worth repairing: long enough to cover any realistic outage,
       * short enough that it can never become a backfill of a year nobody asked for.
       */
      const floor = shiftDate(workDate, -CATCHUP_DAYS);
      const resumeFrom = last && last > floor ? shiftDate(last, 1) : floor;

      /**
       * TODAY IS ALWAYS SWEPT, whatever the last recorded date turns out to be.
       *
       * `max(work_date)` says which day was last TOUCHED, not which day was finished —
       * and one person's punch is enough to touch it. So on the morning after an outage,
       * one early punch moves the maximum to today, and resuming from "the day after"
       * would skip today entirely: that one person is recorded and everybody else is
       * left with no row at all, on the very day the repair was supposed to cover.
       *
       * Sweeping it again costs nothing. The per-day insert is per-user and guarded by
       * `NOT EXISTS`, so the person who punched keeps their row and only their
       * colleagues get one.
       */
      const from = resumeFrom > workDate ? workDate : resumeFrom;
      const pending = datesUpTo(from, workDate, CATCHUP_DAYS + 1);

      let inserted = 0;
      let lastResult: MarkAbsentResult | null = null;
      for (const date of pending) {
        const result = await markAbsentForCompany(client, company.id, date, rules);
        inserted += result.inserted;
        lastResult = result;
      }

      await client.query('COMMIT');

      /*
       * One result per company, still — the caller sums `inserted` and logs a count, and
       * a run that repaired five days should report five days' worth rather than five
       * separate entries that read like five companies. `caughtUp` is what says a gap
       * was found, which is the line worth seeing in a log after an outage.
       */
      results.push({
        companyId: company.id,
        workDate,
        inserted,
        caughtUp: pending.length,
        ...(lastResult?.skippedReason && pending.length === 1
          ? { skippedReason: lastResult.skippedReason }
          : {}),
      });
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

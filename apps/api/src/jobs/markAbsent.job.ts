import type { Pool, PoolClient } from 'pg';
import {
  datesUpTo,
  localDayOfWeek,
  toRulesSnapshot,
  type DerivationRules,
} from '../services/attendance.service.js';
import {
  customisedUserIds,
  rulesForUser,
  type CompanyRules,
} from '../services/rules.service.js';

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
   * How many days this run looked at — the whole window, so a constant. It is here to
   * distinguish "swept and found nothing" from "never ran", which `inserted: 0` cannot
   * do on its own: zero is equally a quiet week and a job that did not look.
   *
   * What was actually REPAIRED is `inserted`. On a healthy system that is 0 every night
   * except the one where a day was missing, which makes any non-zero value after a
   * normal night worth reading.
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
/**
 * The rules a sweep is given: the derivation set at least, and — when they came from
 * `loadRules` — the per-group variants too (0039). A test may hand in bare rules.
 */
type SweepRules = DerivationRules & Partial<Pick<CompanyRules, 'overrides'>>;

function hasOverrides(rules: SweepRules): rules is CompanyRules {
  return Array.isArray(rules.overrides) && rules.overrides.length > 0;
}

/**
 * The §6.5 statement, verbatim in shape, for one set of people.
 *
 *   - status = 'approved'     : pending and rejected joiners are not staff yet
 *   - joining_date <= date    : days before someone joined are not their days
 *   - NOT EXISTS attendance   : never overwrite a real punch
 *   - NOT EXISTS approved leave: leave is not absence
 *   - ON CONFLICT DO NOTHING  : re-running the job is a no-op, not a duplicate
 *
 * `only` narrows it to named people and `except` leaves named people out — the two
 * halves of "everybody on the default, then each group on its own". Both empty is the
 * whole roster. No company_id predicate: RLS supplies it.
 */
async function insertAbsences(
  client: PoolClient,
  workDate: string,
  snapshot: Record<string, unknown>,
  who: { only?: readonly string[]; except?: readonly string[] },
): Promise<number> {
  const { rowCount } = await client.query(
    `INSERT INTO attendance (company_id, user_id, work_date, day_status,
                             live_status, rules_snapshot)
     SELECT u.company_id, u.id, $1, 'absent', 'not_started', $2::jsonb
       FROM users u
      WHERE u.status = 'approved'
        AND u.joining_date IS NOT NULL
        AND u.joining_date <= $1::date
        AND ($3::uuid[] IS NULL OR u.id = ANY($3::uuid[]))
        AND NOT (u.id = ANY($4::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM attendance a
                         WHERE a.user_id = u.id AND a.work_date = $1::date)
        AND NOT EXISTS (SELECT 1 FROM leave_requests l
                         WHERE l.user_id = u.id AND l.status = 'approved'
                           AND $1::date BETWEEN l.from_date AND l.to_date)
     ON CONFLICT (company_id, user_id, work_date) DO NOTHING`,
    [workDate, JSON.stringify(snapshot), who.only ?? null, who.except ?? []],
  );
  return rowCount ?? 0;
}

/**
 * Marks one company's absences for one local date.
 *
 * The client must already carry a system context — this acts across every user in the
 * company, which a request-scoped context cannot.
 *
 * SINCE 0039 THE WEEK IS THE PERSON'S, NOT THE COMPANY'S. A Saturday is an absence for
 * the Monday-to-Saturday crew and nothing at all for head office, on the same date in
 * the same company — so the roster is swept in parts: everybody on the default week in
 * one statement, then each distinct set of resolved rules among the people in a group.
 * Each part writes ITS OWN snapshot, because the row has to carry the rules that judged
 * this person (invariant 4) and those are no longer one set.
 */
export async function markAbsentForCompany(
  client: PoolClient,
  companyId: string,
  workDate: string,
  rules: SweepRules,
): Promise<MarkAbsentResult> {
  const dayOfWeek = localDayOfWeek(workDate);
  // A week-off is not an absence. Checked in the company's zone, because a company
  // outside IST has its own week.
  const defaultWeekOff = rules.weekOffDays.includes(dayOfWeek);

  if (!hasOverrides(rules)) {
    if (defaultWeekOff) {
      return { companyId, workDate, inserted: 0, skippedReason: 'weekend' };
    }
    if (await isHoliday(client, workDate)) {
      return { companyId, workDate, inserted: 0, skippedReason: 'holiday' };
    }
    const inserted = await insertAbsences(client, workDate, toRulesSnapshot(rules), {});
    return { companyId, workDate, inserted };
  }

  // A holiday is the company's, whatever anybody's week looks like.
  if (await isHoliday(client, workDate)) {
    return { companyId, workDate, inserted: 0, skippedReason: 'holiday' };
  }

  const customised = [...customisedUserIds(rules)];
  let inserted = 0;

  if (!defaultWeekOff) {
    inserted += await insertAbsences(client, workDate, toRulesSnapshot(rules), {
      except: customised,
    });
  }

  /*
   * The people in a group, resolved one by one and then GATHERED BY WHAT THEY RESOLVED
   * TO. Twenty people on the night shift share one snapshot and get one statement; the
   * grouping is by the frozen JSON itself, so two groups that happen to agree on every
   * value that matters to a day are swept together and two that differ are not.
   */
  const groups = new Map<string, { snapshot: Record<string, unknown>; ids: string[] }>();
  for (const userId of customised) {
    const personal = rulesForUser(rules, userId);
    if (personal.weekOffDays.includes(dayOfWeek)) continue;
    const snapshot = toRulesSnapshot(personal);
    const key = JSON.stringify(snapshot);
    const group = groups.get(key);
    if (group) group.ids.push(userId);
    else groups.set(key, { snapshot, ids: [userId] });
  }
  for (const group of groups.values()) {
    inserted += await insertAbsences(client, workDate, group.snapshot, { only: group.ids });
  }

  return {
    companyId,
    workDate,
    inserted,
    // "A weekend" only when it was one for everybody: the default week was off and no
    // group worked it either. A date that was somebody's working day is not skipped.
    ...(defaultWeekOff && inserted === 0 && groups.size === 0
      ? { skippedReason: 'weekend' as const }
      : {}),
  };
}

async function isHoliday(client: PoolClient, workDate: string): Promise<boolean> {
  const { rows } = await client.query(`SELECT 1 FROM holidays WHERE holiday_date = $1`, [
    workDate,
  ]);
  return rows.length > 0;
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
  loadRulesFor: (client: PoolClient, companyId: string, timezone: string) => Promise<SweepRules | null>,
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
       * IT SWEEPS THE WHOLE WINDOW, EVERY TIME. This job used to mark exactly one day —
       * the one it woke on — which made a day's absences depend on the server being
       * alive at 00:15. A deploy, a restart, a crash or a host reboot all land on that,
       * and the loss is silent and permanent: the day simply has no rows, and every
       * screen reads that as a day on which nobody was expected. Payroll pays as though
       * it never happened.
       *
       * IT ALSO USED TO RESUME FROM `max(work_date)`, AND THAT WAS WRONG. The maximum
       * only says where the records STOP; it says nothing about holes behind it. On a
       * live system it is almost always today — somebody punched an hour ago — so
       * "resume from the day after the maximum" resolved to tomorrow, clamped back to
       * today, and swept exactly one day. Every gap in the middle of the month stayed a
       * gap forever. Production had two: a Saturday with no rows at all and a Wednesday
       * with one row out of seven, both invisible to a job that believed it was caught
       * up because the newest row was recent.
       *
       * So there is no resume point any more. Thirty-one days are swept on every run,
       * and the cost of that is close to nothing: each day is ONE `INSERT ... SELECT`
       * whose `NOT EXISTS` matches every user on a day already complete, so a full
       * window over a healthy month inserts zero rows and touches no page twice. The
       * bookkeeping that made it "efficient" was the whole bug.
       *
       * CATCHUP_DAYS is how far back a gap is worth repairing automatically — long
       * enough for any realistic outage, short enough that this can never quietly become
       * a backfill of a year. A hole older than that is not a missed cron tick; it is a
       * database that wants looking at by a person.
       */
      const pending = datesUpTo(
        shiftDate(workDate, -CATCHUP_DAYS),
        workDate,
        CATCHUP_DAYS + 1,
      );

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

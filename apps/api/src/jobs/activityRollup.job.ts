import type { Pool } from 'pg';

/**
 * The developer console's activity graph, precomputed.
 *
 * WHY A JOB AND NOT A QUERY. The console asks one question — how many check-ins and
 * check-outs happened per day, across every tenant — and there is no connection in this
 * system that can answer it directly. The console's own role has no grant on `punches`
 * and must not get one (0002), and the API's role is bounded by RLS to one company at a
 * time. So the counts are aggregated HERE, under a proper per-company context, into a
 * table that holds nothing but numbers.
 *
 * That is also the answer to the obvious shortcut. Granting the console read access to
 * `punches` would make this file unnecessary and would hand it every employee's
 * movements, timestamped, to draw a chart of daily totals.
 *
 * PER COMPANY, IN THAT COMPANY'S OWN TIMEZONE. A single UTC `::date` would file an
 * evening punch in Kolkata under the following day, and the graph would show activity on
 * days the office was shut. This is the same rule markAbsent follows and for the same
 * reason: `companies.timezone` is the only source of a local date anywhere in the system.
 */

/**
 * How far back each run recomputes.
 *
 * NOT JUST YESTERDAY, and the reason is the offline outbox. A punch made on a phone with
 * no signal reaches PostgreSQL whenever the sync worker drains it, which can be days
 * after the day it belongs to — so a job that only ever touched the most recent day would
 * leave permanent holes in the graph wherever somebody worked out of coverage.
 *
 * 35 days also means the console's default 30-day window is complete after the FIRST
 * run, rather than filling in one day at a time over a month on a new deployment.
 */
const ROLLUP_DAYS = 35;

export interface ActivityRollupResult {
  companyId: string;
  days: number;
}

/**
 * Recomputes the trailing window for every company that is not deleted.
 *
 * INCLUDES INACTIVE COMPANIES. Deactivation stops people signing in; it does not
 * retract the history, and a graph that dropped a company's past the moment it was
 * suspended would quietly rewrite what the console had already shown. Only 'deleted' is
 * excluded, and that row keeps whatever was last computed for it.
 */
export async function runActivityRollup(
  pool: Pool,
  log: (message: string, meta?: Record<string, unknown>) => void = () => {},
): Promise<ActivityRollupResult[]> {
  const { rows: companies } = await pool.query<{ id: string; timezone: string }>(
    `SELECT id, timezone FROM companies WHERE status <> 'deleted'`,
  );

  const results: ActivityRollupResult[] = [];

  for (const company of companies) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      /*
       * 'system' is what makes this readable at all. `punches` carries a RESTRICTIVE
       * self_or_owner policy, and since 0006 that predicate is `app_sees_all_users()`,
       * whose members are owner, system and viewer. With app.role unset the aggregate
       * would return zero rows and write a graph of zeroes — which reads as "nobody
       * punched in" rather than as a missing context.
       */
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.role', 'system', true)`,
        [company.id],
      );

      const { rowCount } = await client.query(
        `INSERT INTO activity_daily (company_id, day, check_ins, check_outs, computed_at)
         SELECT $1,
                (p.punched_at AT TIME ZONE $2)::date,
                count(*) FILTER (WHERE p.punch_type = 'in'),
                count(*) FILTER (WHERE p.punch_type = 'out'),
                now()
           FROM punches p
          -- Bounded on punched_at so the index is usable. The window is generous
          -- enough that the timezone shift below can never move a punch outside it.
          WHERE p.punched_at >= (CURRENT_DATE - $3::int)::timestamptz
          GROUP BY 2
         ON CONFLICT (company_id, day) DO UPDATE
           SET check_ins   = EXCLUDED.check_ins,
               check_outs  = EXCLUDED.check_outs,
               computed_at = EXCLUDED.computed_at`,
        [company.id, company.timezone, ROLLUP_DAYS],
      );

      await client.query('COMMIT');
      results.push({ companyId: company.id, days: rowCount ?? 0 });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      /*
       * One company's failure must not cost the others their rollup. The graph is
       * chrome on an internal console — degrading it to a gap for one tenant is the
       * right trade against aborting the sweep.
       */
      log('activity rollup failed for a company', {
        companyId: company.id,
        error: String((err as Error).message),
      });
    } finally {
      client.release();
    }
  }

  return results;
}

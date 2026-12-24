import type { Pool, PoolClient } from 'pg';
import { LATE_REASON_ALERT_MINUTES } from '@liveattendance/shared';
import type { Push } from '../services/push.service.js';
import { daysNeedReviewPush, lateReasonPush, stillCheckedInPush } from '../services/push.service.js';
import { OVERTIME_DEFAULTS, parseHhMm } from '../services/attendance.service.js';
import type { CompanyRules } from '../services/rules.service.js';

/**
 * §6.9 — the night sweep, and the nudge that stops most of it being needed.
 *
 * THE PROBLEM THIS SOLVES. A day with a check-in and no check-out is the same data
 * whether somebody worked until 01:00 or left at 18:00 and forgot to press the button.
 * Nothing can tell them apart, and a system that guesses will either steal hours from an
 * honest worker or pay for a shift nobody worked. So this job does not guess. It does
 * three things, in this order of preference:
 *
 *   1. ASKS, WHILE THE ANSWER IS STILL CHEAP. It sends "still at work?" to anybody who
 *      has been checked in past a full day. Most people who forgot will check out
 *      immediately, and a check-out at 18:30 has no ambiguity left in it at all. Every
 *      one of these is a question the owner never has to answer.
 *
 *   2. CLOSES WHAT IS LEFT, SAFELY. At the night cut-off any shift still open is ended at
 *      A NORMAL DAY'S LENGTH. The employee keeps their full attendance day — forgetting a
 *      button must not cost somebody a day's pay — and the day earns ZERO OVERTIME,
 *      because its end time was invented by this job rather than recorded by a person.
 *      Generous about attendance, strict about money: a wrong guess then costs nobody
 *      anything, and the worst case is that a genuine late worker has to say so.
 *
 *   3. MARKS IT AS A QUESTION. `review_reason = 'no_checkout'` is what puts the day in
 *      front of the owner, who can accept the normal-time closure, set the real time, or
 *      ask the employee. Nothing is silently decided.
 *
 * WHY IT RUNS EVERY QUARTER HOUR. Both halves are time-of-day rules in each company's own
 * zone, and there is no single UTC moment that is 04:00 everywhere. Running often and
 * checking each company's local clock is the same shape markAbsent uses, and it makes the
 * reminder land within fifteen minutes of when it was asked for rather than within an
 * hour of it.
 *
 * IT IS IDEMPOTENT AND IT SELF-HEALS. The close sweep matches only shifts left open past
 * a cut-off that has already passed, so a second run in the same hour finds nothing, and
 * a server that was down at 04:00 closes them on its next tick instead of leaving a day
 * open for ever.
 */

export interface CloseOpenShiftsResult {
  companyId: string;
  /** The company's own local date at the moment of the run. */
  localDate: string;
  /** Shifts ended by this job because nobody ended them. */
  closed: number;
  /** "Still at work?" notifications sent. */
  reminded: number;
}

/**
 * How wide a window a reminder may fire in, in minutes.
 *
 * It is the job's own tick, and it has to be: the reminder has no "already sent" column
 * to check against, so what stops a person being nudged every fifteen minutes until they
 * check out is that the SQL matches a quarter-hour band rather than everything past the
 * threshold. A tick missed to a restart costs one nudge, which is the right price for not
 * carrying state that would then need its own repair job.
 */
export const TICK_MINUTES = 15;

/** Minutes since local midnight for an instant, computed by PostgreSQL in the company's zone. */
async function localClock(
  client: PoolClient,
  now: Date,
  timezone: string,
): Promise<{ date: string; minutes: number } | null> {
  const { rows } = await client.query<{ local_date: string; local_minutes: string }>(
    `SELECT (($1::timestamptz AT TIME ZONE $2)::date)::text            AS local_date,
            extract(epoch FROM (($1::timestamptz AT TIME ZONE $2)::time)) / 60 AS local_minutes`,
    [now.toISOString(), timezone],
  );
  const row = rows[0];
  return row ? { date: row.local_date, minutes: Math.floor(Number(row.local_minutes)) } : null;
}

/**
 * "Still at work?" — to everybody who has been checked in past a full day plus the grace.
 *
 * THE WINDOW IS PER PERSON, not per company, which is what makes one nudge land per
 * shift. The threshold is measured from THEIR OWN check-in, so somebody who started at
 * 06:00 is asked at 14:30 and somebody who started at 11:00 is asked at 19:30 — a single
 * company-wide time would nudge the early starter hours late and the late starter while
 * they were still mid-afternoon.
 *
 * Returns WHO to nudge rather than nudging them, so the sending can happen after the
 * transaction commits — see the caller.
 */
async function whoToRemind(
  client: PoolClient,
  now: Date,
  localDate: string,
  rules: CompanyRules,
): Promise<{ userId: string; minutes: number }[]> {
  const { rows } = await client.query<{ user_id: string; minutes: string }>(
    /*
     * `$1::timestamptz` THROUGHOUT, never `now()`. The job takes its clock as an argument
     * so a test can put it at five past four in the morning without waiting for five past
     * four in the morning — and a query that reached for the database's own clock instead
     * would quietly opt half the job out of that. It would also let the two halves
     * disagree: the sweep below would be closing yesterday while this one measured
     * against today.
     *
     * `work_date >= $2 - 1` rather than `= $2`: at 00:30 the local date has already rolled
     * over and the shift that needs the nudge started yesterday. One day back is enough —
     * anything older belongs to the close sweep, not to a reminder.
     *
     * THE THRESHOLD IS THE ROW'S OWN (0039). A full day and the grace after it come off
     * the rules_snapshot frozen with the shift, so a seven-hour group is asked after seven
     * hours and the eight-hour group after eight; the company's current figures stand in
     * only for a row written before the snapshot carried them. A grace of 0 is the
     * documented way to switch the nudge off, per row for the same reason — a company
     * whose floor clocks out on a wall tablet can keep it for the field team alone.
     */
    `SELECT user_id,
            (extract(epoch FROM ($1::timestamptz - first_in)) / 60)::int AS minutes
       FROM attendance
      WHERE live_status = 'live'
        AND first_in IS NOT NULL
        AND work_date >= $2::date - 1
        AND COALESCE((rules_snapshot->>'checkoutReminderMinutes')::int, $4::int) > 0
        AND $1::timestamptz >= first_in + make_interval(mins =>
              COALESCE((rules_snapshot->>'minFullDayMinutes')::int, $3::int)
            + COALESCE((rules_snapshot->>'checkoutReminderMinutes')::int, $4::int))
        AND $1::timestamptz <  first_in + make_interval(mins =>
              COALESCE((rules_snapshot->>'minFullDayMinutes')::int, $3::int)
            + COALESCE((rules_snapshot->>'checkoutReminderMinutes')::int, $4::int)
            + $5::int)`,
    [
      now.toISOString(),
      localDate,
      rules.minFullDayMinutes,
      rules.checkoutReminderMinutes,
      TICK_MINUTES,
    ],
  );

  return rows.map((row) => ({ userId: row.user_id, minutes: Number(row.minutes) }));
}

/**
 * Who arrived late today, was asked why (0047), and has not said: twice, at fixed times
 * after their own check-in, in the same quarter-hour band as the nudge above. Only while it
 * is still their day, because the reason can only be written then. The Vision app reminds
 * with its own alarms; this reaches the people who use the website.
 */
export async function whoOwesReason(
  client: Pick<PoolClient, 'query'>,
  now: Date,
  localDate: string,
): Promise<string[]> {
  const { rows } = await client.query<{ user_id: string }>(
    `SELECT a.user_id
       FROM attendance a
      WHERE a.work_date = $2::date
        AND a.is_late
        AND a.day_status IN ('half_day', 'absent')
        AND a.first_in IS NOT NULL
        AND EXISTS (SELECT 1 FROM unnest($3::int[]) AS alert(minutes)
                     WHERE $1::timestamptz >= a.first_in + make_interval(mins => alert.minutes)
                       AND $1::timestamptz <  a.first_in + make_interval(mins => alert.minutes + $4::int))
        AND NOT EXISTS (SELECT 1 FROM late_reasons lr WHERE lr.attendance_id = a.id)`,
    [now.toISOString(), localDate, [...LATE_REASON_ALERT_MINUTES], TICK_MINUTES],
  );
  return rows.map((row) => row.user_id);
}

/**
 * Ends every shift that outlived its own night cut-off.
 *
 * `work_date < localDate` is the whole of the safety here, and it is worth being explicit
 * about what it excludes: somebody who genuinely clocked in at 02:00 today has a row
 * dated TODAY, so this cannot reach across and close a shift that is still legitimately
 * running. Only a day whose calendar date has already passed AND whose cut-off has gone
 * by is stale.
 *
 * THE CLOSING TIME COMES FROM THE ROW'S OWN FROZEN RULES (invariant 4), not from the
 * company's current ones — a full day that was seven hours in March must close a March
 * shift at seven hours, however long a full day is now.
 */
async function closeStale(
  client: PoolClient,
  localDate: string,
  /** Minutes since local midnight now — compared against each row's own cut-off. */
  localMinutes: number,
  fallbackFullDay: number,
  fallbackCutoffMinutes: number,
): Promise<number> {
  const { rowCount } = await client.query(
    /*
     * TWO CLOSURES, AND WHICH ONE A DAY GETS DEPENDS ON WHETHER ITS LENGTH CAN MATTER.
     *
     * The first version gave every abandoned shift a full day's minutes and put every one
     * of them in front of the owner. On a WORKING day that is right. On a week-off it was
     * wrong twice over, and both were visible on the screen at once: the queue announced
     * "it is recorded as a normal full day" beside a table row reading Week off, and the
     * row itself showed a tidy 08:00 that nobody had worked.
     *
     * A week-off, a holiday and an approved leave are paid as full days whatever the
     * hours (§5.5, and `full_days = present − half + paid_leave + week_offs + holidays`
     * in payroll.service), and `deriveOvertime` returns zero for all three. So there is
     * no answer the owner could give that would change anything — asking is noise, and
     * the queue only works while it is short enough to be read.
     *
     * `present` and `half_day` are exactly the two statuses `deriveOvertime` accepts,
     * which is not a coincidence: they are the days whose LENGTH is worth money.
     */
    `UPDATE attendance a
        SET last_out = CASE
              WHEN a.day_status IN ('present', 'half_day')
                THEN a.first_in + make_interval(
                       mins => COALESCE((a.rules_snapshot->>'minFullDayMinutes')::int, $2::int))
              -- A day nobody is paid by the hour for gets no invented hours. Closing it AT
              -- the check-in is the honest statement that we do not know when they left.
              ELSE a.first_in
            END,
            worked_minutes = CASE
              WHEN a.day_status IN ('present', 'half_day')
                THEN COALESCE((a.rules_snapshot->>'minFullDayMinutes')::int, $2::int)
              ELSE 0
            END,
            live_status = 'checked_out',
            -- ZERO, ALWAYS, WHATEVER THE SPAN LOOKS LIKE. The end of this day was
            -- invented by a job; a number derived from an invented time is not evidence
            -- of anything and must never become money.
            overtime_minutes = 0,
            overtime_approved = false,
            -- A question the owner has already settled is not asked again — and a day
            -- whose answer could not change anything is never asked in the first place.
            review_reason = CASE
              WHEN a.resolved_at IS NOT NULL THEN a.review_reason
              WHEN a.day_status IN ('present', 'half_day') THEN 'no_checkout'
              ELSE a.review_reason
            END,
            auto_closed_at = now(),
            updated_at = now()
      WHERE a.live_status = 'live'
        AND a.work_date < $1::date
        AND a.first_in IS NOT NULL
        -- PAST THE ROW'S OWN CUT-OFF, and only then (0039). Between midnight and a
        -- group's 04:00 a shift dated yesterday is not stale — it is the night shift this
        -- feature exists for, and its owner may still walk out and press the button. The
        -- boundary is read off the frozen snapshot so a group whose night runs to 06:00
        -- is not closed at the company's 04:00; the company figure stands in only for
        -- rows written before the snapshot carried one.
        AND $3::int >= COALESCE(
              CASE WHEN a.rules_snapshot->>'nightCutoff' ~ '^[0-9]{2}:[0-9]{2}'
                   THEN split_part(a.rules_snapshot->>'nightCutoff', ':', 1)::int * 60
                      + split_part(a.rules_snapshot->>'nightCutoff', ':', 2)::int
              END,
              $4::int)`,
    [localDate, fallbackFullDay, localMinutes, fallbackCutoffMinutes],
  );

  /*
   * day_status is deliberately untouched, and that is a correctness argument rather than
   * an omission. Every status a live row can hold is already the status it should keep
   * once closed at a full day: an on-time day is 'present' and stays present; a late
   * arrival is already 'half_day' and the half-day is about the ARRIVAL, which this does
   * not change; a holiday or a week-off outranks punches entirely. Re-deriving here would
   * mean re-reading holidays and leave for every row to arrive back where it started.
   */
  return rowCount ?? 0;
}

/**
 * Every active company, each on ITS OWN local clock — the same shape as markAbsent, and
 * for the same reason: a single server-side "04:00" is 04:00 in one timezone and the
 * middle of the afternoon in another.
 */
export async function runCloseOpenShifts(
  pool: Pool,
  now: Date,
  loadRulesFor: (
    client: PoolClient,
    companyId: string,
    timezone: string,
  ) => Promise<CompanyRules | null>,
  log: (message: string, meta?: Record<string, unknown>) => void = () => {},
  push?: Push,
): Promise<CloseOpenShiftsResult[]> {
  const { rows: companies } = await pool.query<{ id: string; timezone: string }>(
    `SELECT id, timezone FROM companies WHERE status = 'active'`,
  );

  const results: CloseOpenShiftsResult[] = [];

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
        continue;
      }

      const clock = await localClock(client, now, company.timezone);
      if (!clock) {
        await client.query('ROLLBACK');
        continue;
      }

      /*
       * READ INSIDE THE TRANSACTION, SENT AFTER IT. Everything this job tells anybody is
       * a courtesy on top of a durable record (see push.service), and a notification
       * dispatched from inside a transaction that then rolls back is a message about work
       * that did not happen.
       */
      const reminders = await whoToRemind(client, now, clock.date, rules);
      const owing = rules.lateReasonRequired ? await whoOwesReason(client, now, clock.date) : [];

      /*
       * Past the cut-off, and only then — decided per row inside closeStale, since 0039
       * lets groups keep different nights. The company's own cut-off is the fallback for
       * a row whose snapshot predates the setting.
       */
      const closed = await closeStale(
        client,
        clock.date,
        clock.minutes,
        rules.minFullDayMinutes ?? 480,
        parseHhMm(rules.nightCutoff ?? OVERTIME_DEFAULTS.nightCutoff),
      );

      await client.query('COMMIT');

      /*
       * AFTER THE COMMIT, never inside it. A push is a courtesy on top of a durable
       * record (see push.service), and one sent from inside a transaction that then rolls
       * back tells an owner about work that did not happen.
       */
      if (push) {
        for (const person of reminders) {
          const hours = `${Math.floor(person.minutes / 60)}h ${String(person.minutes % 60).padStart(2, '0')}m`;
          await push.notify(company.id, [person.userId], stillCheckedInPush(hours));
        }
        if (owing.length > 0) await push.notify(company.id, owing, lateReasonPush());
        if (closed > 0) {
          await push.notifyOwner(company.id, daysNeedReviewPush(closed));
        }
      }

      results.push({
        companyId: company.id,
        localDate: clock.date,
        closed,
        reminded: reminders.length,
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      log('closeOpenShifts failed for company', {
        companyId: company.id,
        error: String((err as Error).message),
      });
    } finally {
      client.release();
    }
  }

  return results;
}

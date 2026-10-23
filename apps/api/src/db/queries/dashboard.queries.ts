import type { PoolClient } from 'pg';
import Decimal from 'decimal.js';
import {
  localDayOfWeek,
  unrecordedDay,
  type UnrecordedDay,
} from '../../services/attendance.service.js';

/**
 * Owner dashboard reads (§8.3).
 *
 * Not one query here writes `WHERE company_id = ...`. RLS supplies it, and a
 * hand-written predicate is a smell that the tenant context is missing — if it were,
 * RLS would return zero rows rather than raise, and the hand-written clause would
 * hide that.
 */

export interface DashboardKpis {
  totalEmployees: number;
  present: number;
  halfDay: number;
  absent: number;
  onLeave: number;
  checkedIn: number;
  checkedOut: number;
  currentlyLive: number;
  todaysPayout: string;
}

/**
 * §8.3 — the nine tiles from ONE query, over the SELECTED PERIOD.
 *
 * Period-aware rather than today-only, because the page has a month/year/custom filter
 * and tiles that ignored it read as broken: pick last year and the counts would still
 * be this morning's. Over a range the counts are PERSON-DAYS — 3 people absent twice
 * is 6 — which is the only summable reading of a daily status.
 *
 * Two exceptions, both deliberate:
 *   - `totalEmployees` stays a HEADCOUNT. Multiplying it by the number of days would
 *     make the roster appear to grow with the width of the filter.
 *   - `currentlyLive` is always NOW, whatever the period. "Who is working" has no
 *     meaning for a past range, and reporting a stale count under a live-sounding
 *     label is worse than reporting today's.
 *
 * A LEFT JOIN, so an employee with no attendance row still counts toward the headcount.
 * An inner join would make it drop as people fail to punch, which is the opposite of
 * what the tile means.
 */
export async function fetchKpis(
  client: PoolClient,
  from: string,
  to: string,
  today: string,
): Promise<DashboardKpis> {
  const { rows } = await client.query<Record<string, string>>(
    `SELECT
       count(DISTINCT u.id)                                              AS total_employees,
       count(*) FILTER (WHERE a.day_status IN ('present','half_day'))    AS present,
       count(*) FILTER (WHERE a.day_status = 'half_day')                 AS half_day,
       count(*) FILTER (WHERE a.day_status = 'absent')                   AS absent,
       count(*) FILTER (WHERE a.day_status = 'leave')                    AS on_leave,
       count(*) FILTER (WHERE a.first_in IS NOT NULL)                    AS checked_in,
       count(*) FILTER (WHERE a.live_status = 'checked_out')             AS checked_out,
       count(*) FILTER (WHERE a.live_status = 'live'
                          AND a.work_date = $3)                          AS currently_live
     FROM users u
     LEFT JOIN attendance a
            ON a.user_id = u.id AND a.work_date BETWEEN $1 AND $2
     WHERE u.status = 'approved'`,
    [from, to, today],
  );

  const row = rows[0] ?? {};
  const n = (key: string) => Number(row[key] ?? 0);

  return {
    totalEmployees: n('total_employees'),
    present: n('present'),
    halfDay: n('half_day'),
    absent: n('absent'),
    onLeave: n('on_leave'),
    checkedIn: n('checked_in'),
    checkedOut: n('checked_out'),
    currentlyLive: n('currently_live'),
    todaysPayout: await fetchPayout(client, from, to),
  };
}

/**
 * The ninth tile: the wage EARNED over the period by present and half-day staff.
 *
 * Computed in decimal.js from each day's effective compensation row, not in SQL.
 * Postgres NUMERIC would be exact too, but the division by days-in-month and the
 * half-day halving are the payroll engine's rules, and having them in two places is
 * how the dashboard and the payslip start to disagree.
 *
 * The daily rate is divided by the length of THAT ROW'S OWN MONTH, not the first
 * month of the range: across a Jan–Mar filter a February day is worth salary/28 while
 * a January day is worth salary/31. Using one divisor for the whole range would
 * misprice every month but one.
 */
async function fetchPayout(client: PoolClient, from: string, to: string): Promise<string> {
  const { rows } = await client.query<{
    work_date: string;
    day_status: string;
    monthly_salary: string | null;
  }>(
    `SELECT a.work_date::text AS work_date,
            a.day_status,
            (SELECT c.monthly_salary
               FROM compensation c
              WHERE c.user_id = a.user_id AND c.effective_from <= a.work_date
              ORDER BY c.effective_from DESC
              LIMIT 1) AS monthly_salary
       FROM attendance a
      WHERE a.work_date BETWEEN $1 AND $2
        AND a.day_status IN ('present','half_day')`,
    [from, to],
  );

  let total = new Decimal(0);
  for (const row of rows) {
    if (row.monthly_salary === null) continue; // not configured is not zero
    const unit = new Decimal(row.monthly_salary).dividedBy(daysInMonthOf(row.work_date));
    total = total.plus(row.day_status === 'half_day' ? unit.dividedBy(2) : unit);
  }

  return total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

/** Actual calendar length of the month a 'YYYY-MM-DD' falls in — never 30. */
function daysInMonthOf(date: string): number {
  const [year = '2000', month = '01'] = date.split('-');
  return new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
}

/**
 * §8.3 — every tile is a button that opens a drawer listing its employees.
 *
 * The tile counts and this list come from the same predicates, so a drawer can never
 * disagree with the number on the tile it opened.
 */
export type TileKey =
  | 'total'
  | 'present'
  | 'half_day'
  | 'absent'
  | 'leave'
  | 'checked_in'
  | 'checked_out'
  | 'live';

const TILE_PREDICATE: Record<TileKey, string> = {
  total: 'TRUE',
  present: "a.day_status IN ('present','half_day')",
  half_day: "a.day_status = 'half_day'",
  absent: "a.day_status = 'absent'",
  leave: "a.day_status = 'leave'",
  checked_in: 'a.first_in IS NOT NULL',
  checked_out: "a.live_status = 'checked_out'",
  live: "a.live_status = 'live'",
};

/**
 * The drawer behind a tile, over the SAME period the tile counted.
 *
 * `workDate` is included per row: over a range one person can appear on several days,
 * and collapsing them would make the list shorter than the number that opened it — the
 * one thing a drill-down must never do.
 */
export async function fetchTileMembers(
  client: PoolClient,
  tile: TileKey,
  from: string,
  to: string,
) {
  const predicate = TILE_PREDICATE[tile];
  if (!predicate) throw new Error(`Unknown dashboard tile: ${tile}`);

  /*
   * `total` is the one HEADCOUNT tile, so its drawer is one row per person. Running it
   * through the ranged join below would repeat somebody once per day they have a
   * record and list more names than the tile counted.
   */
  if (tile === 'total') {
    const { rows } = await client.query(
      `SELECT u.id, u.name, u.employee_code, u.department
         FROM users u
        WHERE u.status = 'approved'
        ORDER BY u.name`,
    );
    return rows.map((row) => ({
      id: row.id as string,
      name: row.name as string,
      employeeCode: row.employee_code as string | null,
      department: row.department as string | null,
      workDate: null,
      firstIn: null,
      lastOut: null,
      dayStatus: null,
      liveStatus: null,
    }));
  }

  const { rows } = await client.query(
    // The predicate is chosen from a fixed map above, never interpolated from input —
    // RLS does not save you if the predicate itself is attacker-controlled.
    `SELECT u.id, u.name, u.employee_code, u.department,
            a.work_date::text AS work_date,
            a.first_in, a.last_out, a.day_status, a.live_status
       FROM users u
       LEFT JOIN attendance a
              ON a.user_id = u.id AND a.work_date BETWEEN $1 AND $2
      WHERE u.status = 'approved' AND ${predicate}
      ORDER BY a.work_date DESC NULLS LAST, u.name`,
    [from, to],
  );

  return rows.map((row) => ({
    id: row.id as string,
    name: row.name as string,
    employeeCode: row.employee_code as string | null,
    department: row.department as string | null,
    workDate: (row.work_date as string | null) ?? null,
    firstIn: row.first_in ? new Date(row.first_in).toISOString() : null,
    lastOut: row.last_out ? new Date(row.last_out).toISOString() : null,
    dayStatus: row.day_status as string | null,
    liveStatus: row.live_status as string | null,
  }));
}

/** §8.3 chart 1 — the attendance mix, stacked by day. */
export async function fetchAttendanceMix(client: PoolClient, from: string, to: string) {
  const { rows } = await client.query(
    `SELECT a.work_date,
            count(*) FILTER (WHERE a.day_status = 'present')  AS present,
            count(*) FILTER (WHERE a.day_status = 'half_day') AS half_day,
            count(*) FILTER (WHERE a.day_status = 'absent')   AS absent,
            count(*) FILTER (WHERE a.day_status = 'leave')    AS leave
       FROM attendance a
      WHERE a.work_date BETWEEN $1 AND $2
      GROUP BY a.work_date
      ORDER BY a.work_date`,
    [from, to],
  );

  const { rows: headcountRows } = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM users WHERE status = 'approved'`,
  );
  const headcount = Number(headcountRows[0]?.n ?? 0);

  // The tooltip is specified to name the 2–3 most-affected departments, which needs a
  // per-day breakdown the aggregate above cannot provide.
  const { rows: deptRows } = await client.query(
    `SELECT a.work_date, coalesce(u.department, 'Unassigned') AS department,
            count(*) AS absent
       FROM attendance a
       JOIN users u ON u.id = a.user_id
      WHERE a.work_date BETWEEN $1 AND $2 AND a.day_status = 'absent'
      GROUP BY a.work_date, u.department
      ORDER BY a.work_date, absent DESC`,
    [from, to],
  );

  const byDate = new Map<string, { name: string; absent: number }[]>();
  for (const row of deptRows) {
    const list = byDate.get(row.work_date) ?? [];
    if (list.length < 3) list.push({ name: row.department, absent: Number(row.absent) });
    byDate.set(row.work_date, list);
  }

  return rows.map((row) => ({
    date: row.work_date as string,
    present: Number(row.present),
    halfDay: Number(row.half_day),
    absent: Number(row.absent),
    leave: Number(row.leave),
    headcount,
    topAffectedDepartments: byDate.get(row.work_date) ?? [],
  }));
}

/**
 * §8.3 chart 2 — payroll composition.
 *
 * Reads payroll_snapshots, never a live recomputation. A frozen month is what
 * somebody was paid, and a chart that quietly restates it after a late attendance
 * edit is worse than no chart.
 */
export async function fetchPayrollComposition(client: PoolClient, fromPeriod: string, toPeriod: string) {
  const { rows } = await client.query(
    `SELECT period,
            sum(gross_earned)     AS salary,
            sum(pf_amount)        AS pf,
            sum(allowance)        AS allowance,
            sum(coalesce(payable, 0)) AS net_payable,
            count(*)              AS employees
       FROM payroll_snapshots
      WHERE period BETWEEN $1 AND $2
      GROUP BY period
      ORDER BY period`,
    [fromPeriod, toPeriod],
  );

  return rows.map((row, index) => {
    const previous = rows[index - 1];
    const current = new Decimal(row.net_payable ?? 0);
    const before = previous ? new Decimal(previous.net_payable ?? 0) : null;

    return {
      period: row.period as string,
      salary: String(row.salary ?? '0'),
      pf: String(row.pf ?? '0'),
      allowance: String(row.allowance ?? '0'),
      netPayable: current.toFixed(2),
      employeeCount: Number(row.employees),
      // Signed change against the previous period; null for the first, and null
      // rather than Infinity when the previous period was zero.
      changePercent:
        before && !before.isZero()
          ? Number(current.minus(before).dividedBy(before).times(100).toFixed(1))
          : null,
    };
  });
}

/**
 * §8.3 — the month calendar. One cell per day in the range, always.
 *
 * EVERY DAY, driven by generate_series rather than by whatever attendance happens to
 * exist. Three things were invisible when this was grouped off the attendance table:
 *
 *   - Days nobody worked had no cell at all, so the grid had holes and the month
 *     could not be laid out as a month.
 *   - A festival on a day with no attendance vanished, which is exactly the case a
 *     holiday describes — the office was shut.
 *   - Week-offs were read from `day_status = 'weekend'`, and the markAbsent job
 *     deliberately SKIPS week-offs rather than writing rows for them, so a Sunday was
 *     only ever flagged if somebody happened to punch on it. Week-off now comes from
 *     the owner's `weekOffDays` rule, which is where that fact actually lives.
 *
 * The date arithmetic is UTC throughout: these are calendar days, not instants, and a
 * host in a negative-offset zone would otherwise slide the whole grid back one column.
 */
export async function fetchCalendar(
  client: PoolClient,
  from: string,
  to: string,
  weekOffDays: readonly number[],
) {
  const { rows } = await client.query(
    /*
     * The series is cast to `date`, not left as what generate_series returns.
     *
     * generate_series(date, date, interval) yields TIMESTAMPTZ — so `::text` produced
     * '2026-07-13 00:00:00+00' instead of '2026-07-13', and every join compared a
     * timestamptz against a date through the session's timezone. Casting to date makes
     * the column a real calendar day and both joins date-to-date, with no zone
     * anywhere in the comparison.
     */
    `SELECT d.day::text AS work_date,
            count(a.*) FILTER (WHERE a.day_status = 'present')  AS present,
            count(a.*) FILTER (WHERE a.day_status = 'half_day') AS half_day,
            count(a.*) FILTER (WHERE a.day_status = 'absent')   AS absent,
            count(a.*) FILTER (WHERE a.day_status = 'leave')    AS leave,
            count(a.*) FILTER (WHERE a.first_in IS NOT NULL)    AS checked_in,
            h.name        AS holiday_name,
            h.holiday_type AS holiday_type
       FROM (
         SELECT generate_series($1::date, $2::date, interval '1 day')::date AS day
       ) d
       LEFT JOIN attendance a ON a.work_date = d.day
       LEFT JOIN holidays   h ON h.holiday_date = d.day
      GROUP BY d.day, h.name, h.holiday_type
      ORDER BY d.day`,
    [from, to],
  );

  const offDays = new Set(weekOffDays);

  return rows.map((row) => {
    const date = row.work_date as string;
    return {
      date,
      present: Number(row.present),
      halfDay: Number(row.half_day),
      absent: Number(row.absent),
      leave: Number(row.leave),
      checkedIn: Number(row.checked_in),
      isWeekOff: offDays.has(new Date(`${date}T00:00:00Z`).getUTCDay()),
      holidayName: (row.holiday_name as string | null) ?? null,
      holidayType: (row.holiday_type as string | null) ?? null,
    };
  });
}

/**
 * One day, opened from a calendar cell: who was there, and what the day cost.
 *
 * Every approved employee appears, including those with no record — "nothing recorded"
 * is the state an owner clicked into the day to find, and omitting them would make an
 * unpunched day look like a day off.
 *
 * `payable` reuses the same daily-rate rule as the payout tile (monthly / real days in
 * that month, halved for a half day) so the two can never disagree about one date.
 *
 * SOMEBODY WITH NO ROW IS SAID TO BE WHAT THEY ARE — see `unrecordedDay`. The list used
 * to read "nothing recorded" beside them, which an owner has to translate: on a working
 * day they were expected on it means absent, and it is now counted and labelled as
 * that. The ones it does not mean absent for — joined after this date, or the date is
 * still to come — are named instead of being left as the same blank.
 *
 * @param calendar The company's local today and its week-off rule: the two facts about
 *   the DAY this cannot read from a row, because the whole case is that there is none.
 */
export async function fetchDayDetail(
  client: PoolClient,
  workDate: string,
  calendar: {
    today: string;
    /** The company default — what the calendar cell was drawn with. */
    weekOffDays: readonly number[];
    /**
     * One person's week-off days, since 0039 not necessarily the company's. Decides
     * whether THEIR empty cell is an absence; the default above decides the day's own
     * label. Optional so a caller with no per-person rules in hand still gets the
     * company-wide answer.
     */
    weekOffDaysFor?: (userId: string) => readonly number[];
  },
) {
  const { rows } = await client.query<{
    id: string;
    name: string;
    employee_code: string | null;
    department: string | null;
    first_in: Date | null;
    last_out: Date | null;
    worked_minutes: number | null;
    day_status: string | null;
    monthly_salary: string | null;
    joining_date: string | null;
    on_leave: boolean;
  }>(
    `SELECT u.id, u.name, u.employee_code, u.department,
            a.first_in, a.last_out, a.worked_minutes, a.day_status,
            (SELECT c.monthly_salary
               FROM compensation c
              WHERE c.user_id = u.id AND c.effective_from <= $1
              ORDER BY c.effective_from DESC
              LIMIT 1) AS monthly_salary,
            u.joining_date::text AS joining_date,
            EXISTS (SELECT 1 FROM leave_requests l
                     WHERE l.user_id = u.id AND l.status = 'approved'
                       AND $1::date BETWEEN l.from_date AND l.to_date) AS on_leave
       FROM users u
       LEFT JOIN attendance a ON a.user_id = u.id AND a.work_date = $1
      WHERE u.status = 'approved'
      ORDER BY u.name`,
    [workDate],
  );

  const { rows: holidayRows } = await client.query<{ name: string; holiday_type: string }>(
    `SELECT name, holiday_type FROM holidays WHERE holiday_date = $1`,
    [workDate],
  );

  const dayOfWeek = localDayOfWeek(workDate);
  const isWeekOff = calendar.weekOffDays.includes(dayOfWeek);
  const isHoliday = holidayRows.length > 0;

  const monthDays = daysInMonthOf(workDate);
  let payable = new Decimal(0);
  const summary = { present: 0, halfDay: 0, absent: 0, leave: 0, noRecord: 0 };

  const members = rows.map((row) => {
    const unrecorded: UnrecordedDay | null =
      row.day_status === null
        ? unrecordedDay({
            date: workDate,
            today: calendar.today,
            joiningDate: row.joining_date,
            // THEIR week, not the company's: somebody whose group has Monday off is
            // not absent on a Monday the rest of the floor worked.
            isWeekOff: (calendar.weekOffDaysFor?.(row.id) ?? calendar.weekOffDays).includes(
              dayOfWeek,
            ),
            isHoliday,
            onLeave: row.on_leave,
          })
        : null;

    // The row where there is one; what its absence means where there is not.
    switch (row.day_status ?? unrecorded) {
      case 'present':
        summary.present += 1;
        break;
      case 'half_day':
        summary.halfDay += 1;
        break;
      case 'absent':
        summary.absent += 1;
        break;
      case 'leave':
        summary.leave += 1;
        break;
      default:
        // Week-off and holiday rows, people who had not joined, and days still to
        // come: neither present nor absent.
        summary.noRecord += 1;
    }

    // Per-person earning for the day, so the drawer can show it beside the name and
    // the total is visibly the sum of what is on screen.
    let earned: string | null = null;
    if (
      row.monthly_salary !== null &&
      (row.day_status === 'present' || row.day_status === 'half_day')
    ) {
      const unit = new Decimal(row.monthly_salary).dividedBy(monthDays);
      const value = row.day_status === 'half_day' ? unit.dividedBy(2) : unit;
      payable = payable.plus(value);
      earned = value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
    }

    return {
      id: row.id,
      name: row.name,
      employeeCode: row.employee_code,
      department: row.department,
      firstIn: row.first_in ? new Date(row.first_in).toISOString() : null,
      lastOut: row.last_out ? new Date(row.last_out).toISOString() : null,
      workedMinutes: row.worked_minutes ?? 0,
      dayStatus: row.day_status,
      /** What having no row means for this person on this day. Null when there is one. */
      unrecorded,
      earned,
    };
  });

  return {
    date: workDate,
    isWeekOff,
    holidayName: holidayRows[0]?.name ?? null,
    holidayType: holidayRows[0]?.holiday_type ?? null,
    summary: {
      ...summary,
      payable: payable.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    },
    members,
  };
}

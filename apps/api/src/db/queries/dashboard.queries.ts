import type { PoolClient } from 'pg';
import Decimal from 'decimal.js';
import { formatInTimeZone } from 'date-fns-tz';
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

export interface DashboardCounts {
  totalEmployees: number;
  present: number;
  halfDay: number;
  absent: number;
  onLeave: number;
  checkedIn: number;
  checkedOut: number;
  currentlyLive: number;
  /** Came in after the shift start, by the rules each row was judged with. */
  late: number;
}

export interface DashboardKpis extends DashboardCounts {
  /** Null when the caller may not see money — a delegate without the Payroll area. */
  todaysPayout: string | null;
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
  /** False for a caller who may not see money: the payout is then null, not zero. */
  money = true,
): Promise<DashboardKpis> {
  return {
    ...(await fetchCounts(client, from, to, today)),
    todaysPayout: money ? await fetchPayout(client, from, to) : null,
  };
}

/** The eight counts alone — the tiles' query, reused for today and for a week ago. */
export async function fetchCounts(
  client: PoolClient,
  from: string,
  to: string,
  today: string,
): Promise<DashboardCounts> {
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
                          AND a.work_date = $3)                          AS currently_live,
       count(*) FILTER (WHERE a.is_late AND a.first_in IS NOT NULL)      AS late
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
    late: n('late'),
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
            count(a.*) FILTER (WHERE a.is_late AND a.first_in IS NOT NULL) AS late,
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
      late: Number(row.late),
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
    is_late: boolean | null;
    monthly_salary: string | null;
    joining_date: string | null;
    on_leave: boolean;
  }>(
    `SELECT u.id, u.name, u.employee_code, u.department,
            a.first_in, a.last_out, a.worked_minutes, a.day_status, a.is_late,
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
      /** Arrived after the shift start, by the rules that applied on the day. */
      isLate: row.is_late ?? false,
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


// ---------------------------------------------------------------------------
// The redesigned dashboard: now, needs-you, arrivals, departments, payroll net
// ---------------------------------------------------------------------------

/** 'YYYY-MM-DD' moved by whole days, in UTC — a calendar fact, not an instant. */
function shiftDate(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** 'YYYY-MM' moved by whole months. */
function shiftMonth(period: string, months: number): string {
  const [year = '2000', month = '01'] = period.split('-');
  const at = new Date(Date.UTC(Number(year), Number(month) - 1 + months, 1));
  return at.toISOString().slice(0, 7);
}

export interface NowSheet {
  /** The company's local today — what every number here is about. */
  date: string;
  /** The day the deltas compare against: the same weekday a week earlier. */
  comparedTo: string;
  headcount: number;
  /** Everybody not on approved leave — the "of N" in every cell. */
  expected: number;
  live: number;
  checkedIn: number;
  checkedOut: number;
  absent: number;
  onLeave: number;
  halfDay: number;
  /** Of `checkedIn`, the ones who arrived after the shift start. */
  late: number;
  /**
   * Today's count minus the same count a week ago. Null when the week-ago day had no
   * attendance at all — a week off, a holiday, or before the company existed — because
   * "+9 absent against nothing" is not a comparison. No delta for Live now: a count of
   * who is at work this minute has no week-ago twin.
   */
  deltas: {
    checkedIn: number | null;
    checkedOut: number | null;
    absent: number | null;
    onLeave: number | null;
    halfDay: number | null;
  };
}

/**
 * The "Now" sheet — always TODAY, whatever period the rest of the page is on. "Who is
 * in" has no meaning for March; it has one meaning, and that is this morning.
 */
export async function fetchNow(client: PoolClient, today: string): Promise<NowSheet> {
  const comparedTo = shiftDate(today, -7);
  const now = await fetchCounts(client, today, today, today);
  const then = await fetchCounts(client, comparedTo, comparedTo, today);
  const thenHadRows = then.present + then.halfDay + then.absent + then.onLeave > 0;
  const delta = (a: number, b: number) => (thenHadRows ? a - b : null);

  return {
    date: today,
    comparedTo,
    headcount: now.totalEmployees,
    expected: Math.max(0, now.totalEmployees - now.onLeave),
    live: now.currentlyLive,
    checkedIn: now.checkedIn,
    checkedOut: now.checkedOut,
    absent: now.absent,
    onLeave: now.onLeave,
    halfDay: now.halfDay,
    late: now.late,
    deltas: {
      checkedIn: delta(now.checkedIn, then.checkedIn),
      checkedOut: delta(now.checkedOut, then.checkedOut),
      absent: delta(now.absent, then.absent),
      onLeave: delta(now.onLeave, then.onLeave),
      halfDay: delta(now.halfDay, then.halfDay),
    },
  };
}

export interface NeedsYou {
  pendingJoins: number;
  pendingLeave: number;
  /** Today's late arrivals who have not said why. */
  lateNoReason: number;
  /** Unread device alerts addressed to this caller (0032). Zero for a delegate. */
  deviceAlerts: number;
  /** Approved staff with no salary on record. Null when the caller may not see money. */
  unsetSalary: number | null;
}

/**
 * What is waiting on the owner — counts only, each an indexed equality on a small
 * table, so this can ride on the 30-second refresh without being noticed.
 */
export async function fetchNeedsYou(
  client: PoolClient,
  today: string,
  money: boolean,
): Promise<NeedsYou> {
  const { rows } = await client.query<Record<string, string>>(
    `SELECT
       (SELECT count(*) FROM users WHERE status = 'pending')                      AS pending_joins,
       (SELECT count(*) FROM leave_requests WHERE status = 'pending')             AS pending_leave,
       (SELECT count(*) FROM attendance a
         WHERE a.work_date = $1 AND a.is_late
           AND NOT EXISTS (SELECT 1 FROM late_reasons lr WHERE lr.attendance_id = a.id))
                                                                                  AS late_no_reason,
       (SELECT count(*) FROM notifications
         WHERE read_at IS NULL AND kind LIKE 'shared_device%')                     AS device_alerts,
       (SELECT count(*) FROM users u
         WHERE u.status = 'approved'
           AND NOT EXISTS (SELECT 1 FROM compensation c
                            WHERE c.user_id = u.id AND c.monthly_salary IS NOT NULL
                              AND c.effective_from <= $1))                        AS unset_salary`,
    [today],
  );
  const row = rows[0] ?? {};
  const n = (key: string) => Number(row[key] ?? 0);
  return {
    pendingJoins: n('pending_joins'),
    pendingLeave: n('pending_leave'),
    lateNoReason: n('late_no_reason'),
    deviceAlerts: n('device_alerts'),
    unsetSalary: money ? n('unset_salary') : null,
  };
}

export interface ArrivalSlot {
  /** 'HH:MM' local, the start of a half hour. */
  time: string;
  /** Check-ins that landed in this half hour. */
  arrived: number;
  /** Check-ins by the end of it — the curve the chart draws. */
  cumulative: number;
}

/**
 * The day by the hour: when people arrived, in the COMPANY's zone, in half-hour steps.
 *
 * Every half hour from an hour before the shift starts (or the first arrival, if
 * earlier) to the last arrival — or to right now, when the day is today — is present,
 * including the empty ones, so the area has a continuous x-axis rather than a run of
 * only the busy slots. The running total is computed here, not in the browser: the
 * page draws numbers, it does not derive them.
 */
export async function fetchArrivals(
  client: PoolClient,
  date: string,
  timezone: string,
  workdayStart: string | null,
  isToday: boolean,
): Promise<ArrivalSlot[]> {
  const { rows } = await client.query<{ slot: string; arrived: string }>(
    `SELECT to_char(
              date_trunc('hour', a.first_in AT TIME ZONE $2)
              + (floor(extract(minute from (a.first_in AT TIME ZONE $2)) / 30)
                 * interval '30 minutes'),
              'HH24:MI')          AS slot,
            count(*)::text        AS arrived
       FROM attendance a
      WHERE a.work_date = $1 AND a.first_in IS NOT NULL
      GROUP BY slot
      ORDER BY slot`,
    [date, timezone],
  );

  const counts = new Map(rows.map((row) => [row.slot, Number(row.arrived)]));
  const toMinutes = (hhmm: string) => {
    const [h = '0', m = '0'] = hhmm.split(':');
    return Number(h) * 60 + Number(m);
  };
  const toLabel = (minutes: number) =>
    `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

  const first = rows[0]?.slot;
  const last = rows[rows.length - 1]?.slot;
  const startCandidates = [
    workdayStart ? toMinutes(workdayStart) - 60 : null,
    first ? toMinutes(first) : null,
  ].filter((n): n is number => n !== null);
  const endCandidates = [
    last ? toMinutes(last) : null,
    isToday ? toMinutes(formatInTimeZone(new Date(), timezone, 'HH:mm')) : null,
  ].filter((n): n is number => n !== null);

  if (startCandidates.length === 0 || endCandidates.length === 0) return [];

  // Snapped to the half hour, and never past the end of the day.
  const start = Math.max(0, Math.floor(Math.min(...startCandidates) / 30) * 30);
  const end = Math.min(23 * 60 + 30, Math.floor(Math.max(...endCandidates) / 30) * 30);

  const slots: ArrivalSlot[] = [];
  let cumulative = 0;
  for (let minute = start; minute <= end; minute += 30) {
    const time = toLabel(minute);
    const arrived = counts.get(time) ?? 0;
    cumulative += arrived;
    slots.push({ time, arrived, cumulative });
  }
  return slots;
}

export interface DepartmentRow {
  /** Null for staff with no department set. */
  name: string | null;
  headcount: number;
  /** Attended over expected across the period, as a whole percent; null with nobody expected. */
  rate: number | null;
  /** Person-days absent over the period. */
  absent: number;
  /** One rate per day for the fourteen days ending at the period's end (or today), oldest
      first; null for a day with nobody expected. */
  trend: (number | null)[];
  /** The 'YYYY-MM-DD' the trend ends on. */
  trendTo: string;
}

/**
 * The roster by department, judged the way the calendar judges a day: a finished day
 * by its statuses, today by its check-ins so far — so a department is not marked down
 * at ten in the morning for people who are on their way.
 */
export async function fetchDepartments(
  client: PoolClient,
  from: string,
  to: string,
  today: string,
): Promise<DepartmentRow[]> {
  const ATTENDED = `((a.work_date < $3 AND a.day_status IN ('present','half_day'))
                     OR (a.work_date = $3 AND a.first_in IS NOT NULL))`;
  const EXPECTED = `a.day_status IN ('present','half_day','absent')`;

  const { rows } = await client.query<Record<string, string | null>>(
    `SELECT u.department                                     AS department,
            count(DISTINCT u.id)::text                        AS headcount,
            count(a.*) FILTER (WHERE ${ATTENDED})::text       AS attended,
            count(a.*) FILTER (WHERE ${EXPECTED})::text       AS expected,
            count(a.*) FILTER (WHERE a.day_status = 'absent')::text AS absent
       FROM users u
       LEFT JOIN attendance a
              ON a.user_id = u.id AND a.work_date BETWEEN $1 AND $2
      WHERE u.status = 'approved'
      GROUP BY u.department
      ORDER BY u.department NULLS LAST`,
    [from, to, today],
  );

  const trendTo = to < today ? to : today;
  const trendFrom = shiftDate(trendTo, -13);
  const { rows: daily } = await client.query<{
    department: string | null;
    day: string;
    attended: string;
    expected: string;
  }>(
    `SELECT u.department                                 AS department,
            a.work_date::text                             AS day,
            count(*) FILTER (WHERE ${ATTENDED})::text     AS attended,
            count(*) FILTER (WHERE ${EXPECTED})::text     AS expected
       FROM attendance a
       JOIN users u ON u.id = a.user_id
      WHERE a.work_date BETWEEN $1 AND $2 AND u.status = 'approved'
      GROUP BY u.department, a.work_date`,
    [trendFrom, trendTo, today],
  );

  const byDept = new Map<string | null, Map<string, number | null>>();
  for (const row of daily) {
    const dept = row.department;
    const days = byDept.get(dept) ?? new Map<string, number | null>();
    const expected = Number(row.expected);
    days.set(
      row.day,
      expected > 0 ? Math.min(100, Math.round((Number(row.attended) / expected) * 100)) : null,
    );
    byDept.set(dept, days);
  }
  const trendDays = Array.from({ length: 14 }, (_, i) => shiftDate(trendFrom, i));

  return rows.map((row) => {
    const expected = Number(row.expected ?? 0);
    const attended = Number(row.attended ?? 0);
    const days = byDept.get(row.department ?? null);
    return {
      name: row.department ?? null,
      headcount: Number(row.headcount ?? 0),
      rate: expected > 0 ? Math.min(100, Math.round((attended / expected) * 100)) : null,
      absent: Number(row.absent ?? 0),
      trend: trendDays.map((day) => days?.get(day) ?? null),
      trendTo,
    };
  });
}

export interface PayrollNet {
  /** Net payable summed over the period's frozen months. */
  net: string;
  /** The same number of months immediately before; null when none were frozen. */
  previousNet: string | null;
}

/**
 * The headline over the payroll chart, from the same snapshots the chart reads — so
 * the number and the bars under it cannot disagree about a month.
 */
export async function fetchPayrollNet(
  client: PoolClient,
  fromPeriod: string,
  toPeriod: string,
): Promise<PayrollNet> {
  const sum = async (a: string, b: string) => {
    const { rows } = await client.query<{ net: string | null; n: string }>(
      `SELECT sum(coalesce(payable, 0))::text AS net, count(*)::text AS n
         FROM payroll_snapshots
        WHERE period BETWEEN $1 AND $2`,
      [a, b],
    );
    const row = rows[0];
    return {
      net: new Decimal(row?.net ?? 0).toFixed(2),
      frozen: Number(row?.n ?? 0) > 0,
    };
  };

  const [fy = '2000', fm = '01'] = fromPeriod.split('-');
  const [ty = '2000', tm = '01'] = toPeriod.split('-');
  const months = (Number(ty) - Number(fy)) * 12 + (Number(tm) - Number(fm)) + 1;
  const previousTo = shiftMonth(fromPeriod, -1);
  const previousFrom = shiftMonth(previousTo, -(months - 1));

  const current = await sum(fromPeriod, toPeriod);
  const previous = await sum(previousFrom, previousTo);
  return { net: current.net, previousNet: previous.frozen ? previous.net : null };
}

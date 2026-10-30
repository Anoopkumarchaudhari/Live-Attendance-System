import { formatDate, weekdayOf, weekdayShort } from './dates';
import { bandOf, summarise, viewOf, type Band, type CalendarDay } from './monthCalendar';

/**
 * The owner dashboard's rules, kept apart from how they are drawn
 * (app/owner/dashboard and components/console/dashboard) so each can be tested without
 * a DOM. Nothing here sums attendance: every count arrives from the server already
 * added up, and this file only decides what a number MEANS — which way is good news,
 * which month a day belongs to, which group a person's day falls in.
 */

// ---------------------------------------------------------------------------
// The "Now" sheet
// ---------------------------------------------------------------------------

export type NowCell = 'live' | 'checkedIn' | 'checkedOut' | 'absent' | 'onLeave' | 'halfDay';

export type DeltaTone = 'good' | 'bad' | 'flat';

/**
 * Which way is good news, per cell.
 *
 * More people in is good and more people absent is bad — those two are the whole
 * reason the chip exists. A half day is a day that fell short, so more of them is bad.
 * Checked out, on leave and live now carry no judgement: three more people having
 * left by now says nothing an owner should act on, and leave was agreed to.
 */
export function deltaTone(cell: NowCell, delta: number): DeltaTone {
  if (delta === 0) return 'flat';
  switch (cell) {
    case 'checkedIn':
      return delta > 0 ? 'good' : 'bad';
    case 'absent':
    case 'halfDay':
      return delta > 0 ? 'bad' : 'good';
    default:
      return 'flat';
  }
}

/** "▲ 2 vs last Thu" / "▼ 1 vs last Thu" / "same as last Thu". */
export function deltaLabel(delta: number, comparedTo: string): string {
  const day = weekdayShort(comparedTo);
  if (delta === 0) return `same as last ${day}`;
  return `${delta > 0 ? '▲' : '▼'} ${Math.abs(delta)} vs last ${day}`;
}

// ---------------------------------------------------------------------------
// The year view
// ---------------------------------------------------------------------------

export interface MiniMonth {
  /** 'YYYY-MM' */
  key: string;
  /** "Jan", "Feb" … */
  title: string;
  /** Blank cells before the 1st, so it lands under its real weekday. */
  leadingBlanks: number;
  days: CalendarDay[];
  /** The month's attendance rate over its finished working days, as the strip computes it. */
  rate: number | null;
  band: Band | null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A long range cut into calendar months, each with what the mini-grid needs. Months
 * come out in date order, which is the order the days arrived in.
 */
export function monthsOf(days: readonly CalendarDay[], today: string): MiniMonth[] {
  const buckets = new Map<string, CalendarDay[]>();
  for (const day of days) {
    const key = day.date.slice(0, 7);
    const list = buckets.get(key) ?? [];
    list.push(day);
    buckets.set(key, list);
  }

  return [...buckets.entries()].map(([key, monthDays]) => {
    const first = monthDays[0];
    const summary = summarise(monthDays, today);
    return {
      key,
      title: MONTHS[Number(key.slice(5, 7)) - 1] ?? key,
      leadingBlanks: first ? weekdayOf(first.date) : 0,
      days: monthDays,
      rate: summary.rate,
      band: summary.rate === null ? null : bandOf(summary.rate),
    };
  });
}

/** The band a single square in the year view takes, or null for one with no colour. */
export function squareBand(day: CalendarDay, today: string): Band | null {
  return viewOf(day, today).band;
}

// ---------------------------------------------------------------------------
// The day sheet
// ---------------------------------------------------------------------------

export interface DaySheetMember {
  dayStatus: string | null;
  isLate?: boolean | undefined;
  unrecorded?: 'absent' | 'leave' | 'before_joining' | 'upcoming' | null | undefined;
}

export type DayGroupKey = 'present' | 'half_day' | 'late' | 'absent' | 'leave' | 'other';

export interface DayGroup<T extends DaySheetMember> {
  key: DayGroupKey;
  label: string;
  members: T[];
}

const GROUP_ORDER: { key: DayGroupKey; label: string }[] = [
  { key: 'present', label: 'Present' },
  { key: 'half_day', label: 'Half day' },
  { key: 'late', label: 'Late' },
  { key: 'absent', label: 'Absent' },
  { key: 'leave', label: 'On leave' },
  { key: 'other', label: 'Not expected' },
];

/**
 * Which list on the day sheet a person belongs in.
 *
 * LATE IS PULLED OUT OF PRESENT. Somebody who came in late did come in, and the rate
 * counts them; but the question the day sheet answers is "who do I need to speak to",
 * and a late arrival belongs with the absences in that reading, not among the people
 * who were there on time. A person with no row is what the server says their absence
 * means (`unrecorded`): an expected person with no punch is absent, full stop.
 */
export function groupOf(member: DaySheetMember): DayGroupKey {
  const status = member.dayStatus ?? member.unrecorded;
  if ((status === 'present' || status === 'half_day') && member.isLate) return 'late';
  if (status === 'present') return 'present';
  if (status === 'half_day') return 'half_day';
  if (status === 'absent') return 'absent';
  if (status === 'leave') return 'leave';
  return 'other';
}

/** The sheet's groups in reading order, empty ones left out. */
export function groupDaySheet<T extends DaySheetMember>(members: readonly T[]): DayGroup<T>[] {
  const buckets = new Map<DayGroupKey, T[]>();
  for (const member of members) {
    const key = groupOf(member);
    const list = buckets.get(key) ?? [];
    list.push(member);
    buckets.set(key, list);
  }
  return GROUP_ORDER.flatMap(({ key, label }) => {
    const list = buckets.get(key);
    return list && list.length > 0 ? [{ key, label, members: list }] : [];
  });
}

// ---------------------------------------------------------------------------
// Departments
// ---------------------------------------------------------------------------

export interface DepartmentLike {
  name: string | null;
  rate: number | null;
}

/**
 * Worst first, so the problem is at the top; departments nobody was expected in come
 * after every judged one, and the unassigned bucket last of all — it is not a team.
 */
export function sortDepartments<T extends DepartmentLike>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    if ((a.name === null) !== (b.name === null)) return a.name === null ? 1 : -1;
    if ((a.rate === null) !== (b.rate === null)) return a.rate === null ? 1 : -1;
    if (a.rate !== null && b.rate !== null && a.rate !== b.rate) return a.rate - b.rate;
    return (a.name ?? '').localeCompare(b.name ?? '');
  });
}

/** True when nobody on the roster has a department — the card then has nothing to say. */
export function noDepartments(rows: readonly DepartmentLike[]): boolean {
  return rows.every((row) => row.name === null);
}

// ---------------------------------------------------------------------------
// Payroll
// ---------------------------------------------------------------------------

/**
 * Signed change of one money string against another, as a whole-ish percent. Null when
 * there is nothing to compare to, and null rather than Infinity when the previous
 * figure was zero.
 */
export function changePercent(current: string, previous: string | null): number | null {
  if (previous === null) return null;
  const before = Number(previous);
  if (!Number.isFinite(before) || before === 0) return null;
  const now = Number(current);
  if (!Number.isFinite(now)) return null;
  return Math.round(((now - before) / before) * 1000) / 10;
}

// ---------------------------------------------------------------------------
// The refresh label
// ---------------------------------------------------------------------------

/** "just now", "2 min ago", "1 hr ago" — what the label beside the refresh button says. */
export function refreshedLabel(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return `${hours} hr ago`;
}

// ---------------------------------------------------------------------------
// The attendance trend
// ---------------------------------------------------------------------------

export interface RatePoint {
  date: string;
  /** What the axis prints under the point: a day number, or a month's name. */
  label: string;
  /** What the tooltip calls it: "14-10-2026" or "Oct 2026". */
  title: string;
  /** Null leaves a GAP in the line: a week off or a holiday is not a zero. */
  rate: number | null;
  attended: number;
  expected: number;
  kind: string;
}

/** One point per day for the trend line, judged exactly as the calendar judges a cell. */
export function ratePoints(days: readonly CalendarDay[], today: string): RatePoint[] {
  return days.map((day) => {
    const view = viewOf(day, today);
    const judged = view.kind === 'working' || view.kind === 'today';
    return {
      date: day.date,
      label: day.date.slice(-2),
      title: formatDate(day.date),
      rate: judged ? view.rate : null,
      attended: view.attended,
      expected: view.expected,
      kind: view.kind,
    };
  });
}

/** Past this many days a point per day is a wall of noise, and the line plots months. */
export const TREND_MONTHLY_FROM = 63;

/**
 * The trend at the grain the range can carry: days for a month or a custom span, months
 * for a year. A monthly point is the month's own summary — the same figure the calendar
 * strip prints for it — so the two cannot disagree.
 */
export function trendPoints(days: readonly CalendarDay[], today: string): RatePoint[] {
  if (days.length < TREND_MONTHLY_FROM) return ratePoints(days, today);
  return monthsOf(days, today).map((month) => {
    const summary = summarise(month.days, today);
    return {
      date: `${month.key}-01`,
      label: month.title,
      title: `${month.title} ${month.key.slice(0, 4)}`,
      rate: summary.rate,
      attended: summary.attended,
      expected: summary.expected,
      kind: 'month',
    };
  });
}

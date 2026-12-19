/**
 * The owner's month calendar — what a day's numbers MEAN, kept apart from how they are
 * drawn (components/console/MonthCalendar.tsx) so the rule can be tested without a DOM.
 *
 * THE LOGIC IT REPLACES. A cell used to take the colour of the worst thing that happened
 * on it: one absence and the day was red, whether that was one person out of four or one
 * out of four hundred. For any company past a handful of staff that paints every working
 * day red, and a calendar that is red everywhere says nothing about where to look.
 *
 * A DAY IS NOW ITS ATTENDANCE RATE — of the people expected, how many came in — and the
 * colour is which band that falls in. The same fact reads correctly for five staff and
 * for fifty thousand, and the days that stand out are the ones that were actually
 * unusual.
 */

export interface CalendarDay {
  date: string;
  present: number;
  halfDay: number;
  absent: number;
  leave: number;
  /** People with a check-in on the day, whatever it was later classified as. */
  checkedIn?: number;
  /** Of those, how many arrived after the shift start. */
  late?: number;
  isWeekOff: boolean;
  holidayName: string | null;
  holidayType?: string | null;
}

/**
 * Where an attendance rate falls. Three, because the question a colour answers is
 * "is this day fine, worth a look, or a problem" — a finer scale is one nobody can name
 * the steps of.
 */
export type Band = 'good' | 'fair' | 'low';

/** At or above this share in, a day needs no attention. */
export const GOOD_FROM = 90;
/** Below this, enough people were missing that the day could not have run normally. */
export const FAIR_FROM = 75;

export function bandOf(rate: number): Band {
  if (rate >= GOOD_FROM) return 'good';
  if (rate >= FAIR_FROM) return 'fair';
  return 'low';
}

/**
 * What kind of cell a day is.
 *
 *   holiday   a festival — outranks everything, as it does on the employee's calendar:
 *             a holiday somebody worked is still a holiday
 *   weekoff   off by the owner's rule
 *   upcoming  not happened yet
 *   today     in progress, and judged differently — see `viewOf`
 *   working   a finished working day with people expected on it
 *   empty     a past working day with nobody on the roster yet
 */
export type DayKind = 'holiday' | 'weekoff' | 'upcoming' | 'today' | 'working' | 'empty';

export interface DayView {
  kind: DayKind;
  /** People who came in. */
  attended: number;
  /** People who were expected to. */
  expected: number;
  /** `attended / expected` as a whole percent. Null when nobody was expected. */
  rate: number | null;
  /** Null for a day that is not judged: today, and every non-working kind. */
  band: Band | null;
}

/**
 * One day, read.
 *
 * EXPECTED IS EVERYBODY NOT ON APPROVED LEAVE. Leave is an absence the owner agreed to,
 * so it is shown beside the rate and not counted against it: a day when two of twenty
 * were on leave and the other eighteen came in was a day with full attendance, and
 * drawing it as 90% would mark down a day on which nothing went wrong.
 *
 * A HALF DAY COUNTS AS IN. They came; how long they stayed is a different column.
 *
 * TODAY IS COUNTED BY CHECK-INS AND NOT GIVEN A BAND. Everybody's row for today is
 * written as 'absent' just after midnight and changes when they punch in — so until the
 * floor has arrived most rows read 'absent', because that is what somebody who is not
 * here yet is. Banding that at ten in the morning would turn every today red. So today
 * says how many are in SO FAR, and waits to be judged until it is over.
 */
export function viewOf(day: CalendarDay, today: string): DayView {
  const expected = day.present + day.halfDay + day.absent;
  const isToday = day.date === today;
  const attended = isToday ? (day.checkedIn ?? day.present + day.halfDay) : day.present + day.halfDay;
  // A check-in on leave or a week off can put `attended` past `expected`; a rate over
  // 100 would be a number nobody can read.
  const rate = expected > 0 ? Math.min(100, Math.round((attended / expected) * 100)) : null;

  const kind: DayKind = day.holidayName
    ? 'holiday'
    : day.date > today
      ? 'upcoming'
      : day.isWeekOff
        ? 'weekoff'
        : isToday
          ? 'today'
          : expected === 0 && day.leave === 0
            ? 'empty'
            : 'working';

  return {
    kind,
    attended,
    expected,
    rate,
    band: kind === 'working' && rate !== null ? bandOf(rate) : null,
  };
}

export interface MonthSummary {
  /** Finished working days. Today is not one yet. */
  workingDays: number;
  /** Across those days: everybody who came in over everybody expected. Null with none. */
  rate: number | null;
  /** Person-days, not people: one person out for three days is three. */
  absences: number;
  halfDays: number;
  leave: number;
  /** Late arrivals, counted the same way: one person late three times is three. */
  late: number;
  /** The working day with the lowest rate — the one worth opening first. */
  lowest: { date: string; rate: number } | null;
  /** The two totals the rate is made of, for anything that wants to say "x of y". */
  attended: number;
  expected: number;
}

/**
 * The month in four numbers, from the same days the grid draws.
 *
 * THE AVERAGE IS WEIGHTED BY HEADCOUNT — total in over total expected — not a mean of
 * the daily percentages. A company that grew from ten to forty during the month should
 * have its later, larger days count for more; averaging the percentages would let a
 * quiet Saturday with three people on it move the figure as much as a full Monday.
 *
 * `lowest` is only offered once there are two days to compare. The lowest of one is
 * just that day.
 */
export function summarise(days: readonly CalendarDay[], today: string): MonthSummary {
  let workingDays = 0;
  let attended = 0;
  let expected = 0;
  let absences = 0;
  let halfDays = 0;
  let leave = 0;
  let late = 0;
  let lowest: MonthSummary['lowest'] = null;

  for (const day of days) {
    const view = viewOf(day, today);
    if (view.kind !== 'working') continue;

    workingDays += 1;
    attended += view.attended;
    expected += view.expected;
    absences += day.absent;
    halfDays += day.halfDay;
    leave += day.leave;
    late += day.late ?? 0;

    // Strictly lower, so a tie keeps the EARLIER day — the first time it happened.
    if (view.rate !== null && (lowest === null || view.rate < lowest.rate)) {
      lowest = { date: day.date, rate: view.rate };
    }
  }

  return {
    workingDays,
    rate: expected > 0 ? Math.round((attended / expected) * 100) : null,
    absences,
    halfDays,
    leave,
    late,
    lowest: workingDays >= 2 ? lowest : null,
    attended,
    expected,
  };
}

/**
 * The widths of the bar under a cell, as whole percents that add up to exactly 100.
 *
 * Rounded with the remainder given to the largest share, because four independently
 * rounded percentages can sum to 99 or 101 — and one percent of a bar is a visible gap
 * at its end, or a segment pushed onto a second line.
 */
export function shares(day: CalendarDay): { present: number; half: number; leave: number; absent: number } {
  const parts = [day.present, day.halfDay, day.leave, day.absent];
  const total = parts.reduce((sum, n) => sum + n, 0);
  if (total === 0) return { present: 0, half: 0, leave: 0, absent: 0 };

  const widths = parts.map((n) => Math.floor((n / total) * 100));
  const spare = 100 - widths.reduce((sum, n) => sum + n, 0);
  const largest = parts.indexOf(Math.max(...parts));
  widths[largest] = (widths[largest] ?? 0) + spare;

  const [present = 0, half = 0, leave = 0, absent = 0] = widths;
  return { present, half, leave, absent };
}

/**
 * BUILT ONCE — see the note on `MONEY` in lib/useApi.ts for what constructing an Intl
 * formatter per cell costs.
 *
 * COMPACT, because a cell is about seventy pixels wide and a company of a hundred
 * thousand has six-digit counts. en-IN, so those read the way they are said here:
 * 1.2L, not 120K.
 */
const COMPACT = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });

/** Small numbers exactly, large ones compactly. */
export function compact(value: number): string {
  return value < 10_000 ? String(value) : COMPACT.format(value);
}

// ---------------------------------------------------------------------------
// What the month says besides its days
// ---------------------------------------------------------------------------

export interface WeekdayRate {
  /** 0 = Sunday, as everywhere else. */
  weekday: number;
  rate: number;
  /** How many finished working days the rate is made of. */
  days: number;
}

/**
 * Attendance by day of the week — "are Mondays the problem?", which a grid of thirty
 * cells holds and does not say.
 *
 * Total in over total expected, like the month's own rate, so a weekday is weighted by
 * the people on it. Weekdays nobody worked are left out rather than drawn as zero: a
 * Sunday off is not a Sunday nobody came.
 */
export function weekdayRates(days: readonly CalendarDay[], today: string): WeekdayRate[] {
  const totals = new Map<number, { attended: number; expected: number; days: number }>();
  for (const day of days) {
    const view = viewOf(day, today);
    if (view.kind !== 'working' || view.expected === 0) continue;
    const weekday = new Date(`${day.date}T00:00:00Z`).getUTCDay();
    const sum = totals.get(weekday) ?? { attended: 0, expected: 0, days: 0 };
    sum.attended += view.attended;
    sum.expected += view.expected;
    sum.days += 1;
    totals.set(weekday, sum);
  }
  return [...totals.entries()]
    .sort(([a], [b]) => a - b)
    .map(([weekday, sum]) => ({
      weekday,
      rate: Math.min(100, Math.round((sum.attended / sum.expected) * 100)),
      days: sum.days,
    }));
}

/** Below this gap the weekdays are the same, and naming a "worst" one invents a pattern. */
export const WEEKDAY_GAP = 5;

/**
 * The weekday worth mentioning, or null. Needs two weekdays, two of that weekday, and a
 * gap to the best one: a single bad Tuesday is a bad day, not a Tuesday problem.
 */
export function weakestWeekday(rates: readonly WeekdayRate[]): WeekdayRate | null {
  const seen = rates.filter((r) => r.days >= 2);
  if (seen.length < 2) return null;
  const best = Math.max(...seen.map((r) => r.rate));
  const worst = seen.reduce((low, r) => (r.rate < low.rate ? r : low));
  return best - worst.rate >= WEEKDAY_GAP ? worst : null;
}

export type UpcomingKind = 'holiday' | 'renewal' | 'leave';

export interface UpcomingItem {
  date: string;
  kind: UpcomingKind;
  text: string;
}

/**
 * What is already known about the days ahead, soonest first: holidays, subscriptions
 * running out, and days with people on approved leave.
 *
 * RUNS OF LEAVE ARE ONE LINE. Somebody away for a fortnight puts a count on ten cells,
 * and ten lines reading "1 on leave" would push the holiday behind them off the list;
 * the first day of an unbroken run with the same count stands for the run. A week off or
 * a holiday in the middle does not break it — nobody is recorded on leave on those.
 */
export function upcomingItems(
  input: {
    days: readonly CalendarDay[];
    holidays: readonly { date: string; name: string }[];
    renewals: readonly { date: string; name: string }[];
  },
  today: string,
  limit = 6,
): UpcomingItem[] {
  const items = new Map<string, UpcomingItem>();
  const add = (item: UpcomingItem) => {
    if (item.date >= today) items.set(`${item.date}|${item.kind}|${item.text}`, item);
  };

  for (const h of input.holidays) add({ date: h.date, kind: 'holiday', text: h.name });
  for (const r of input.renewals) add({ date: r.date, kind: 'renewal', text: `${r.name} expires` });

  let running = 0;
  for (const day of input.days) {
    if (day.date <= today || day.isWeekOff || day.holidayName) continue;
    if (day.leave > 0 && day.leave !== running) {
      add({ date: day.date, kind: 'leave', text: `${compact(day.leave)} on leave` });
    }
    running = day.leave;
  }

  return [...items.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind))
    .slice(0, limit);
}

/** 'YYYY-MM' moved by whole months — what the arrows beside the month's name do. */
export function shiftMonth(month: string, by: number): string {
  const [year = 2000, m = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, m - 1 + by, 1)).toISOString().slice(0, 7);
}

/**
 * WHEN AN AUTOMATIC CHECK-IN MAKES SENSE (phases 4 and 5). Pure, so it can be checked
 * without a phone.
 *
 * Being at the office is not the same as arriving for work: the night guard's colleague
 * who lives next door, somebody collecting a bag on their week off, a phone left on the
 * desk overnight. So the app only checks in by itself:
 *
 *   - on a working day (not one of the person's week-off days), and
 *   - from two hours before the start of work until the absent cutoff.
 *
 * Outside that the CHECK IN button still works; only the automatic tap is held back.
 * All times are the company's local time, from the rules.
 */

export interface WorkdayRules {
  /** 0 = Sunday. */
  weekOffDays: readonly number[];
  /** 'HH:MM' */
  workdayStart: string;
  /** 'HH:MM' */
  absentAfter: string;
}

/** How early before the start of work an automatic check-in may happen. */
export const EARLY_MINUTES = 120;

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** The company's local weekday (0 = Sunday) and minute of the day, at `now`. */
export function localClock(now: Date, timeZone: string): { weekday: number; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  // Some engines write midnight as 24 even with h23.
  const hour = Number(get('hour')) % 24;
  return { weekday, minutes: hour * 60 + Number(get('minute')) };
}

/** Whether an arrival at `at` is after the half-day time of a working day, as the server judges it. */
export function isLateAt(
  at: Date,
  rules: { weekOffDays: readonly number[]; halfDayAfter?: string; timezone: string },
): boolean {
  const { weekday, minutes } = localClock(at, rules.timezone);
  return !!rules.halfDayAfter && !rules.weekOffDays.includes(weekday) && minutes > minutesOf(rules.halfDayAfter);
}

export function autoCheckInAllowed(rules: WorkdayRules, now: Date, timeZone: string): boolean {
  const { weekday, minutes } = localClock(now, timeZone);
  if (weekday < 0 || rules.weekOffDays.includes(weekday)) return false;

  const start = (minutesOf(rules.workdayStart) - EARLY_MINUTES + 1440) % 1440;
  const end = minutesOf(rules.absentAfter);
  // A window that crosses midnight (a night shift starting at 22:00) wraps around.
  return start <= end ? minutes >= start && minutes <= end : minutes >= start || minutes <= end;
}

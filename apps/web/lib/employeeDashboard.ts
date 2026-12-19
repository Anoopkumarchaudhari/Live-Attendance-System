/**
 * What an employee's own days add up to, kept out of the panels so it can be tested.
 *
 * Summing here and not on the server is right for this one screen: these are one person's
 * rows, already sent for their calendar, and never more than a year of them.
 */

export interface OwnDay {
  date: string;
  dayStatus: string | null;
  unrecorded?: 'absent' | 'leave' | 'before_joining' | 'upcoming' | null;
  isWeekOff: boolean;
  holidayName: string | null;
  firstIn?: string | null;
  workedMinutes?: number;
  overtimeMinutes?: number;
  isLate?: boolean;
}

/**
 * Is there something to do this minute: a working day, no check-in, and nobody has agreed
 * they may stay away?
 *
 * 'absent' with no time on it counts as not yet: every row says absent from midnight until
 * the person arrives. A day marked absent AFTER a check-in is the rules' verdict, and
 * telling that person to check in again would be wrong.
 */
export function needsCheckIn(days: readonly OwnDay[], today: string): boolean {
  const day = days.find((d) => d.date === today);
  if (!day || day.firstIn || day.isWeekOff || day.holidayName) return false;
  return day.dayStatus === null
    ? day.unrecorded === 'absent' || day.unrecorded === 'upcoming' || !day.unrecorded
    : day.dayStatus === 'absent';
}

export interface OwnSums {
  lateDays: number;
  workedMinutes: number;
}

export function ownSums(days: readonly OwnDay[]): OwnSums {
  let lateDays = 0;
  let workedMinutes = 0;
  for (const day of days) {
    if (day.isLate) lateDays += 1;
    workedMinutes += day.workedMinutes ?? 0;
  }
  return { lateDays, workedMinutes };
}

export interface HoursPoint {
  date: string;
  minutes: number;
  /** Part of `minutes`, not on top of it. */
  overtime: number;
}

/** A month of bars is the most that stays readable on a phone. */
export const HOURS_DAYS = 31;

/**
 * One bar per finished day this person was expected on, the most recent month of them.
 *
 * Today is left out: its total is written at check-out, so it would be the shortest bar on
 * the chart every day until evening. A week off or a holiday appears only if it was worked.
 */
export function hoursPoints(days: readonly OwnDay[], today: string): HoursPoint[] {
  return days
    .filter((day) => {
      if (day.date >= today) return false;
      if ((day.workedMinutes ?? 0) > 0) return true;
      if (day.isWeekOff || day.holidayName) return false;
      return day.dayStatus === 'absent' || day.unrecorded === 'absent';
    })
    .slice(-HOURS_DAYS)
    .map((day) => {
      const minutes = day.workedMinutes ?? 0;
      return {
        date: day.date,
        minutes,
        overtime: Math.min(minutes, day.overtimeMinutes ?? 0),
      };
    });
}

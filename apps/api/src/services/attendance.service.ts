import { formatInTimeZone } from 'date-fns-tz';
import type { DayStatus, LiveStatus } from '@liveattendance/shared';

/**
 * Day-status derivation (§6.1) and the live-status machine (§6.2).
 *
 * Pure functions. Every input — the rules, the punches, the leave, the date — is an
 * argument, so a day can be re-derived years later from a stored rules_snapshot and
 * produce the same answer it did at the time.
 */

export interface DerivationRules {
  /** 0 = Sunday … 6 = Saturday, matching attendance_rules.week_off_days. */
  weekOffDays: number[];
  /** 'HH:MM' in the COMPANY'S local time. */
  halfDayAfter: string;
  absentAfter: string;
  minFullDayMinutes: number;
  minHalfDayMinutes: number;
  /** IANA zone from companies.timezone. Never a literal anywhere else. */
  timezone: string;
}

export interface PunchLike {
  punchType: 'in' | 'out';
  /** An instant. Stored as timestamptz; compared in the company's zone. */
  punchedAt: Date | string;
}

export interface LeaveLike {
  status: 'pending' | 'approved' | 'rejected';
  leaveType: 'paid' | 'unpaid' | 'sick';
}

export interface DerivationInput {
  /** 'YYYY-MM-DD' in the company's local calendar. */
  workDate: string;
  rules: DerivationRules;
  punches: PunchLike[];
  leave?: LeaveLike | null;
  holiday?: { name: string } | null;
}

export interface Derived {
  dayStatus: DayStatus;
  liveStatus: LiveStatus;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  isLate: boolean;
  lateByMinutes: number;
}

/**
 * §6.4 — the local day.
 *
 * Every instant is stored as timestamptz (UTC); the local date is derived with the
 * company's zone. A punch at 00:30 IST belongs to that IST date, not the previous UTC
 * one — get this wrong and a whole month shifts by a day.
 */
export function localDate(instant: Date | string, timezone: string): string {
  return formatInTimeZone(new Date(instant), timezone, 'yyyy-MM-dd');
}

/** Minutes since local midnight, for comparing an instant against an 'HH:MM' cutoff. */
export function localMinutes(instant: Date | string, timezone: string): number {
  const hhmm = formatInTimeZone(new Date(instant), timezone, 'HH:mm');
  return parseHhMm(hhmm);
}

export function parseHhMm(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new Error(`Not a time of day: ${value}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Day of week for a calendar date, 0 = Sunday.
 *
 * Takes NO timezone, deliberately. `workDate` is already a local calendar day, and
 * the day of week of '2026-07-29' is a calendar fact — it is a Wednesday everywhere.
 *
 * The previous implementation converted it to an instant (noon UTC) and formatted
 * that in the company's zone. That is correct for most of the world and wrong for
 * UTC+13 and UTC+14: noon UTC is already the next day in Kiritimati and Samoa, so
 * every date came back one day late. A company there with Sunday off would have had
 * its staff marked absent on Sundays and given Saturdays off instead — silently,
 * because nothing about it raises.
 */
export function localDayOfWeek(workDate: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(workDate);
  if (!match) throw new Error(`Not a calendar date: ${workDate}`);
  // UTC throughout, so the host's own zone cannot shift it either.
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
}

/**
 * The last calendar day of the month a date falls in.
 *
 * `Date.UTC(y, m, 0)` is the zeroth day of the FOLLOWING month, which is the last of
 * this one — and it knows about February. In UTC throughout, so no host zone can shift
 * a day key: these are calendar facts, not instants, exactly as `localDayOfWeek` above.
 *
 * Lived in employee.routes.ts until the leaderboard needed the same month boundary. One
 * definition rather than two, because two would eventually disagree about February.
 */
export function endOfMonth(date: string): string {
  const [year = '2000', month = '01'] = date.split('-');
  const last = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return `${year}-${month}-${String(last).padStart(2, '0')}`;
}

/**
 * Every calendar date from `from` to `to`, inclusive, oldest first.
 *
 * UTC arithmetic on plain date strings, exactly as `localDayOfWeek` and `endOfMonth`
 * above: these are calendar facts, not instants, so no host zone may shift one. The
 * dates handed in have already been resolved in the company's own timezone — this only
 * counts days between two of them, which is the same in every zone.
 *
 * `limit` is a backstop rather than a policy. Its callers derive `from` from data, and
 * a table that is empty or holds one absurd row would otherwise ask for a loop of
 * unbounded length; the cap turns that into a bounded amount of work.
 */
export function datesUpTo(from: string, to: string, limit = 366): string[] {
  const dates: string[] = [];
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(end.getTime())) return dates;

  while (cursor <= end && dates.length < limit) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

/**
 * §4.4 / §6.1 — worked minutes are a pure function of the punch set.
 *
 * Pairs each 'in' with the next 'out'. A trailing unpaired 'in' means the person is
 * still on the clock and contributes no completed minutes; a leading 'out' with no
 * 'in' before it is ignored rather than counted as negative time.
 */
export function totalWorkedMinutes(punches: PunchLike[]): number {
  const ordered = [...punches].sort(
    (a, b) => new Date(a.punchedAt).getTime() - new Date(b.punchedAt).getTime(),
  );

  let workedMs = 0;
  let openIn: number | null = null;
  for (const punch of ordered) {
    const at = new Date(punch.punchedAt).getTime();
    if (punch.punchType === 'in') {
      if (openIn === null) openIn = at;
    } else if (openIn !== null) {
      workedMs += Math.max(0, at - openIn);
      openIn = null;
    }
  }

  return Math.floor(workedMs / 60_000);
}

/**
 * §6.2 — the live-status machine.
 *
 *   not_started ──check-in──▶ live ──check-out──▶ checked_out ──re-check-in──▶ live
 *        └──────leave approved──────▶ leave
 */
export function deriveLiveStatus(punches: PunchLike[], leave?: LeaveLike | null): LiveStatus {
  if (leave?.status === 'approved') return 'leave';
  if (punches.length === 0) return 'not_started';

  const ordered = [...punches].sort(
    (a, b) => new Date(a.punchedAt).getTime() - new Date(b.punchedAt).getTime(),
  );
  const last = ordered[ordered.length - 1];
  return last?.punchType === 'in' ? 'live' : 'checked_out';
}

/**
 * §6.1 — the whole derivation.
 *
 * The order of the guards is the specification's and is load-bearing:
 *
 *   holiday > weekend > leave > absent(no punches) > cutoffs
 *
 * A holiday that falls on a Sunday reads as a holiday, and an approved leave on a
 * working day reads as leave even if the person also punched. Weekend and holiday
 * days are neither present nor absent, so they enter no payroll count at all (§5.5).
 */
export function deriveDayStatus(input: DerivationInput): Derived {
  const { workDate, rules, punches, leave, holiday } = input;

  const ordered = [...punches].sort(
    (a, b) => new Date(a.punchedAt).getTime() - new Date(b.punchedAt).getTime(),
  );
  const ins = ordered.filter((p) => p.punchType === 'in');
  const outs = ordered.filter((p) => p.punchType === 'out');

  const firstInPunch = ins[0];
  const lastOutPunch = outs[outs.length - 1];
  const firstIn = firstInPunch ? new Date(firstInPunch.punchedAt).toISOString() : null;
  const lastOut = lastOutPunch ? new Date(lastOutPunch.punchedAt).toISOString() : null;
  const workedMinutes = totalWorkedMinutes(ordered);
  const liveStatus = deriveLiveStatus(ordered, leave);

  const base = { firstIn, lastOut, workedMinutes, liveStatus };

  if (holiday) {
    return { ...base, dayStatus: 'holiday', isLate: false, lateByMinutes: 0 };
  }

  if (rules.weekOffDays.includes(localDayOfWeek(workDate))) {
    // The enum value is 'weekend'; the design token is named 'weekoff'. Both names
    // are in the spec — see DAY_STATUS_TOKEN in the tailwind preset.
    return { ...base, dayStatus: 'weekend', isLate: false, lateByMinutes: 0 };
  }

  if (leave?.status === 'approved') {
    return { ...base, dayStatus: 'leave', isLate: false, lateByMinutes: 0 };
  }

  // No punches at all on a working day. Absence is otherwise an absence of data,
  // which cannot be counted, charted or paid against — hence markAbsent.
  if (!firstInPunch) {
    return { ...base, dayStatus: 'absent', isLate: false, lateByMinutes: 0 };
  }

  const arrivalMinutes = localMinutes(firstInPunch.punchedAt, rules.timezone);
  const halfDayAfter = parseHhMm(rules.halfDayAfter);
  const absentAfter = parseHhMm(rules.absentAfter);

  const isLate = arrivalMinutes > halfDayAfter;
  const lateByMinutes = isLate ? arrivalMinutes - halfDayAfter : 0;

  // Arrived so late the day does not count at all, even though they did turn up.
  if (arrivalMinutes > absentAfter) {
    return { ...base, dayStatus: 'absent', isLate, lateByMinutes };
  }

  if (arrivalMinutes > halfDayAfter) {
    return { ...base, dayStatus: 'half_day', isLate, lateByMinutes };
  }

  // On time, but did not stay long enough for a full day. Checked after the arrival
  // cutoffs so that someone who arrived punctually and is still working is not
  // marked down mid-morning — worked minutes only settle once they check out.
  if (liveStatus === 'checked_out' && workedMinutes < rules.minFullDayMinutes) {
    return { ...base, dayStatus: 'half_day', isLate, lateByMinutes };
  }

  return { ...base, dayStatus: 'present', isLate, lateByMinutes };
}

/**
 * The subset of the rules that gets frozen onto every attendance row.
 *
 * INVARIANT 4: historic attendance is immutable with respect to rule changes. If the
 * owner moves the half-day cutoff from 09:15 to 09:30 in August, July's rows must not
 * silently re-derive to different statuses — so the row carries the rules that
 * applied on its own date.
 */
export function toRulesSnapshot(rules: DerivationRules): Record<string, unknown> {
  return {
    weekOffDays: rules.weekOffDays,
    halfDayAfter: rules.halfDayAfter,
    absentAfter: rules.absentAfter,
    minFullDayMinutes: rules.minFullDayMinutes,
    minHalfDayMinutes: rules.minHalfDayMinutes,
    timezone: rules.timezone,
  };
}

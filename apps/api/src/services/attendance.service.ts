import { formatInTimeZone } from 'date-fns-tz';
import type { DayStatus, LiveStatus, ReviewReason } from '@liveattendance/shared';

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
  /**
   * HOW LATE A SHIFT MAY RUN BEFORE A NEW DAY BEGINS — 'HH:MM' local, '04:00' by default.
   *
   * Nothing in THIS file reads it; the attachment decision it drives needs to know
   * whether a shift is open, which is a database question and lives in the drain
   * (offline/intents.ts). It is carried here because it is frozen into the same
   * rules_snapshot as everything else, and a rule that travels with the day is a rule
   * that cannot be changed out from under it.
   */
  nightCutoff?: string;
  /** Minutes past which a day is overtime. Defaults to a full day. */
  overtimeAfterMinutes?: number;
  /** The daily ceiling on overtime — the guard against a forgotten punch. */
  overtimeCapMinutes?: number;
  /** On: overtime waits for the owner. Off: the minutes stand on their own. */
  overtimeNeedsApproval?: boolean;
  /**
   * Minutes past a full day before "still at work?" is sent; 0 disables it. Nothing
   * here reads it either — it is frozen so the night job can ask each person at THEIR
   * grace (0039 lets groups differ) rather than at one company-wide figure.
   */
  checkoutReminderMinutes?: number;
}

export interface PunchLike {
  punchType: 'in' | 'out';
  /** An instant. Stored as timestamptz; compared in the company's zone. */
  punchedAt: Date | string;
  /**
   * WAS THIS PUNCH MADE AT THE WORKPLACE? `punches.flagged` — true when it landed
   * outside the geofence.
   *
   * It is here for exactly one purpose, and it is the answer to the hardest case in the
   * whole feature: somebody who left at 21:00, remembered at 02:00, and pressed CHECK
   * OUT from bed. That punch is real, it is honest, and it is not five hours of work —
   * so a check-out made away from the workplace closes the day and earns no overtime.
   *
   * To fake overtime you would then have to be standing at the office at 02:00, which
   * is not faking overtime.
   *
   * Optional because a synthesised punch has no geofence reading: an owner's correction
   * builds punch-shaped input out of two timestamps, and a time the owner typed is
   * trusted by construction rather than by where a phone was.
   */
  flagged?: boolean;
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
  /**
   * WHAT THE OWNER SAYS THIS DAY COUNTS AS — `attendance.status_override` (0033).
   *
   * An input, not something applied afterwards, for the same reason leave is one: the
   * day is re-derived every time a punch lands, and a decision that lived outside the
   * derivation would be undone by the next check-out. It also has to be decided BEFORE
   * overtime is, because overtime is earned on a present or half day and on nothing else.
   *
   * It overrules the CLOCK and the LEAVE REQUEST, and nothing else. Both of those are
   * accounts of one person's day, which is what the owner is correcting; a holiday and a
   * week-off are the calendar, and still come first.
   */
  statusOverride?: StatusOverride | null;
}

/**
 * The four things an owner can say about a person's day. Not 'weekend' or 'holiday' —
 * see status_override_is_a_choice in 0033.
 */
export type StatusOverride = 'present' | 'half_day' | 'absent' | 'leave';

export interface Derived {
  dayStatus: DayStatus;
  liveStatus: LiveStatus;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  isLate: boolean;
  lateByMinutes: number;
  /** Minutes worked beyond `overtimeAfterMinutes`, capped. Zero unless earned on site. */
  overtimeMinutes: number;
  /**
   * Why this day is waiting on a person, or null when it is not. Derivation can only
   * ever produce the two REASONS IT CAN SEE — an overtime day to approve, and a
   * check-out made away from the workplace. 'no_checkout' comes from the night job,
   * because a day still running at four in the afternoon is not a problem yet.
   */
  reviewReason: ReviewReason | null;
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
 * What a day with NO attendance row is, for one person.
 *
 *   upcoming        it has not happened yet
 *   before_joining  they were not on the roster that day
 *   leave           covered by approved leave
 *   absent          a working day they were expected on, with nothing recorded
 *   null            a week off or a holiday — the day is its own explanation
 *
 * "NOT MARKED" IS NOT A STATE ANYBODY CAN BE IN. A working day somebody was expected on
 * and did not record is an absence, and the nightly job says so (markAbsent.job.ts) —
 * but it says so at 00:15, and for a day it has not reached yet the calendars drew an
 * empty cell and called it "not marked". An owner reads that as a third thing, neither
 * present nor absent, and asks which it is. It was always going to be an absence.
 *
 * THE SAME PREDICATE AS THE JOB, clause for clause, so a screen says this afternoon
 * what the table will say tonight and the two cannot disagree once it has run: joined
 * on or before the day, no row, no approved leave, not a week off, not a holiday.
 *
 * THE TWO THAT ARE NOT ABSENCES are the reason this returns a word and not a boolean.
 * Somebody who joined on the 8th was not absent on the 1st, and nobody has missed a day
 * that is still to come — painting either red would put absences on a calendar that the
 * payroll, counting rows, knows nothing about. They are named so a screen can say which
 * kind of empty a cell is instead of leaving the reader to guess.
 *
 * A DISPLAY RULE ONLY. It writes nothing and no figure is computed from it: pay and
 * every count still come from rows, which is what keeps this from being a second,
 * slightly different definition of an absence.
 */
export type UnrecordedDay = 'absent' | 'leave' | 'before_joining' | 'upcoming';

export function unrecordedDay(day: {
  /** The day in question, and the company's local today. Both 'YYYY-MM-DD'. */
  date: string;
  today: string;
  /** NULL for an account that has never been given one — not yet on the roster. */
  joiningDate: string | null;
  isWeekOff: boolean;
  isHoliday: boolean;
  onLeave: boolean;
}): UnrecordedDay | null {
  // Plain string comparison: ISO dates sort as dates.
  if (day.date > day.today) return 'upcoming';
  if (day.joiningDate === null || day.date < day.joiningDate) return 'before_joining';
  if (day.isHoliday || day.isWeekOff) return null;
  if (day.onLeave) return 'leave';
  return 'absent';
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
 * Defaults for the overtime rules, for a snapshot written before 0025 existed.
 *
 * These MIRROR THE COLUMN DEFAULTS in that migration and must stay in step with them —
 * the two are read on different paths (a live rules row, and a row's frozen snapshot),
 * and a day derived from each should not be able to disagree with itself.
 */
export const OVERTIME_DEFAULTS = {
  nightCutoff: '04:00',
  /** A full day plus half an hour. See the migration for why the grace is not zero. */
  overtimeAfterMinutes: 510,
  overtimeCapMinutes: 240,
  overtimeNeedsApproval: true,
  checkoutReminderMinutes: 30,
} as const;

/**
 * Is this instant inside the window in which a shift may still belong to YESTERDAY?
 *
 * Pure, and separated out so the one comparison that decides which day a 01:00 punch
 * lands on can be read and tested on its own — the drain applies it, the night job
 * applies it, and the two must never disagree about where the boundary is.
 */
export function isBeforeNightCutoff(
  instant: Date | string,
  timezone: string,
  nightCutoff: string = OVERTIME_DEFAULTS.nightCutoff,
): boolean {
  return localMinutes(instant, timezone) < parseHhMm(nightCutoff);
}

/**
 * A calendar date shifted by whole days.
 *
 * UTC arithmetic, exactly as `localDayOfWeek` and `endOfMonth` above: these are calendar
 * facts, not instants, and the host's own zone must not be able to shift one.
 */
export function shiftIsoDate(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** The calendar day before this one. */
export function previousDate(workDate: string): string {
  return shiftIsoDate(workDate, -1);
}

/**
 * §6.8 — overtime, and the two ways a day can end up needing a person.
 *
 * THE RULE IN ONE LINE: minutes beyond a full day, capped, and only from a check-out
 * made at the workplace.
 *
 * Every clause below exists because of a specific way the naive version is wrong:
 *
 *   - `checked_out` only. A day still running has no end time, so any figure derived
 *     from it is a figure that will change. Somebody at their desk at 17:59 is not
 *     accruing overtime that vanishes when they leave at 18:00.
 *   - Present and half days only. A weekend, a holiday, an absence and an approved leave
 *     are not days whose length means anything (§5.5) — they enter no payroll count, so
 *     minutes recorded against them would be minutes with nowhere to go. A HALF DAY does
 *     count: somebody who arrived at 11:00 and left at 01:00 worked fourteen hours, and
 *     being late is already paid for by the half-day deduction.
 *   - The cap. This is the one clause that is about a BUG rather than a policy: a
 *     forgotten check-out that somehow reaches here with a real fourteen-hour span must
 *     not be able to produce a fourteen-hour bill.
 *   - The geofence. See PunchLike.flagged — this is the answer to the 02:00 tap from bed,
 *     and it is what makes a check-out evidence rather than merely a record.
 */
function deriveOvertime(input: {
  dayStatus: DayStatus;
  liveStatus: LiveStatus;
  workedMinutes: number;
  lastOutPunch: PunchLike | undefined;
  rules: DerivationRules;
}): { overtimeMinutes: number; reviewReason: ReviewReason | null } {
  const { dayStatus, liveStatus, workedMinutes, lastOutPunch, rules } = input;
  const none = { overtimeMinutes: 0, reviewReason: null };

  if (liveStatus !== 'checked_out') return none;
  if (dayStatus !== 'present' && dayStatus !== 'half_day') return none;

  const after = rules.overtimeAfterMinutes ?? OVERTIME_DEFAULTS.overtimeAfterMinutes;
  const cap = rules.overtimeCapMinutes ?? OVERTIME_DEFAULTS.overtimeCapMinutes;

  const beyond = workedMinutes - after;
  if (beyond <= 0) return none;

  /*
   * A CHECK-OUT MADE AWAY FROM THE WORKPLACE EARNS NOTHING — and note where this test
   * sits. It is BELOW the `beyond <= 0` line on purpose: an ordinary day where somebody
   * tapped out from the car park is nobody's problem and must not fill the owner's queue.
   * Only a day that is both long enough to be worth money AND ended somewhere other than
   * work is a question, and it is precisely the shape of "I forgot, and remembered at two
   * in the morning".
   */
  if (lastOutPunch?.flagged) {
    return { overtimeMinutes: 0, reviewReason: 'off_site_checkout' };
  }

  const overtimeMinutes = Math.min(beyond, cap);
  const needsApproval = rules.overtimeNeedsApproval ?? OVERTIME_DEFAULTS.overtimeNeedsApproval;

  return { overtimeMinutes, reviewReason: needsApproval ? 'overtime' : null };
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
 *   holiday > weekend > owner's correction > leave > absent(no punches) > cutoffs
 *
 * A holiday that falls on a Sunday reads as a holiday, and an approved leave on a
 * working day reads as leave even if the person also punched. Weekend and holiday
 * days are neither present nor absent, so they enter no payroll count at all (§5.5).
 */
export function deriveDayStatus(input: DerivationInput): Derived {
  const { workDate, rules, punches, leave, holiday, statusOverride } = input;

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

  /**
   * IS THIS PERSON ON LEAVE, as the day actually stands.
   *
   * An owner's correction REPLACES the request as the answer, in both directions:
   * corrected to leave, they are on leave though nobody filed anything; corrected to
   * anything else, they are not, even over a request that was approved. Without the
   * second half a day the owner had just marked present would go on reading as leave —
   * and locking the punch card — because of a request they had overruled.
   */
  const onLeave = statusOverride ? statusOverride === 'leave' : leave?.status === 'approved';
  const liveStatus: LiveStatus = onLeave ? 'leave' : deriveLiveStatus(ordered);

  /**
   * THE STATUS CHAIN IS UNCHANGED, and it is worth saying why it is now a nested
   * function rather than a run of early returns.
   *
   * Overtime is decided FROM the status — it applies to a present or half day and to
   * nothing else — so it cannot be computed until the chain has finished. Left as
   * early returns, every one of the eight exits below would have had to remember to
   * call deriveOvertime, and the one that forgot would silently pay nobody. The
   * precedence and the guards inside are exactly as they were.
   */
  const classify = (): { dayStatus: DayStatus; isLate: boolean; lateByMinutes: number } => {
    if (holiday) return { dayStatus: 'holiday', isLate: false, lateByMinutes: 0 };

    if (rules.weekOffDays.includes(localDayOfWeek(workDate))) {
      // The enum value is 'weekend'; the design token is named 'weekoff'. Both names
      // are in the spec — see DAY_STATUS_TOKEN in the tailwind preset.
      return { dayStatus: 'weekend', isLate: false, lateByMinutes: 0 };
    }

    if (onLeave) {
      return { dayStatus: 'leave', isLate: false, lateByMinutes: 0 };
    }

    // No punches at all on a working day. Absence is otherwise an absence of data,
    // which cannot be counted, charted or paid against — hence markAbsent. Unless the
    // owner has said what the day was: somebody sent to a client's site all day has no
    // punch to show and was not absent.
    if (!firstInPunch) {
      return {
        dayStatus: statusOverride ?? 'absent',
        isLate: false,
        lateByMinutes: 0,
      };
    }

    const arrivalMinutes = localMinutes(firstInPunch.punchedAt, rules.timezone);
    const halfDayAfter = parseHhMm(rules.halfDayAfter);
    const absentAfter = parseHhMm(rules.absentAfter);

    const isLate = arrivalMinutes > halfDayAfter;
    const lateByMinutes = isLate ? arrivalMinutes - halfDayAfter : 0;

    // Below the lateness arithmetic on purpose. The correction changes what the day
    // COUNTS as; it does not change when they arrived, and the row goes on saying both.
    if (statusOverride) {
      return { dayStatus: statusOverride, isLate, lateByMinutes };
    }

    // Arrived so late the day does not count at all, even though they did turn up.
    if (arrivalMinutes > absentAfter) {
      return { dayStatus: 'absent', isLate, lateByMinutes };
    }

    if (arrivalMinutes > halfDayAfter) {
      return { dayStatus: 'half_day', isLate, lateByMinutes };
    }

    // On time, but did not stay long enough for a full day. Checked after the arrival
    // cutoffs so that someone who arrived punctually and is still working is not
    // marked down mid-morning — worked minutes only settle once they check out.
    if (liveStatus === 'checked_out' && workedMinutes < rules.minFullDayMinutes) {
      return { dayStatus: 'half_day', isLate, lateByMinutes };
    }

    return { dayStatus: 'present', isLate, lateByMinutes };
  };

  const status = classify();

  return {
    firstIn,
    lastOut,
    workedMinutes,
    liveStatus,
    ...status,
    ...deriveOvertime({
      dayStatus: status.dayStatus,
      liveStatus,
      workedMinutes,
      lastOutPunch,
      rules,
    }),
  };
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
    /*
     * THE OVERTIME RULES TRAVEL WITH THE DAY TOO, for exactly the reason the cutoffs
     * do: raising the daily cap in December must not silently rewrite how much overtime
     * July recorded. `nightCutoff` is snapshotted even though nothing in this file
     * reads it — a punch queued offline on Tuesday drains on Thursday and has to be
     * filed against Tuesday's boundary, not the one the owner has since moved.
     */
    nightCutoff: rules.nightCutoff ?? OVERTIME_DEFAULTS.nightCutoff,
    overtimeAfterMinutes: rules.overtimeAfterMinutes ?? OVERTIME_DEFAULTS.overtimeAfterMinutes,
    overtimeCapMinutes: rules.overtimeCapMinutes ?? OVERTIME_DEFAULTS.overtimeCapMinutes,
    overtimeNeedsApproval:
      rules.overtimeNeedsApproval ?? OVERTIME_DEFAULTS.overtimeNeedsApproval,
    checkoutReminderMinutes:
      rules.checkoutReminderMinutes ?? OVERTIME_DEFAULTS.checkoutReminderMinutes,
  };
}

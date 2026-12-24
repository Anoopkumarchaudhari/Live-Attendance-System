import Decimal from 'decimal.js';

/**
 * The payroll engine (§5).
 *
 * A PURE FUNCTION. No I/O, no database access, and no Date.now() — every input
 * arrives as an argument. That is what makes it testable to the paisa, and what makes
 * a snapshot reproducible a year later from its stored breakdown.
 *
 * INVARIANT 7: money is NUMERIC(12,2) in the database and decimal.js in the engine,
 * never IEEE floats. 30000/31 is not representable in binary floating point, and the
 * error compounds through five operations into a figure somebody is paid.
 */

/**
 * A local Decimal constructor rather than the global one. Configuring the global
 * would reach into any other library that also uses decimal.js, and 34 significant
 * digits is well past what NUMERIC(12,2) can hold — intermediates never lose
 * precision before the single rounding at the end.
 */
const Money = Decimal.clone({
  precision: 34,
  rounding: Decimal.ROUND_HALF_UP,
  toExpNeg: -30,
  toExpPos: 30,
});

/**
 * 2 — week offs and holidays became PAID days.
 *
 * Version 1 counted only present, half and paid-leave days, so somebody with perfect
 * attendance in a Monday-to-Friday July received 23/31 of their salary: a monthly
 * figure that could never actually be paid out. For monthly-salaried staff the
 * non-working days are already inside the monthly number, and deducting for Sundays
 * is what a daily-wage engine does, not a salary one.
 *
 * The version exists so this cannot rewrite history: payroll_snapshots stores the
 * formula_version each frozen month was computed under, and a month already snapshotted
 * under 1 keeps its figures and its version.
 */
/**
 * 3 — APPROVED OVERTIME IS PAID.
 *
 * 0025 recorded overtime minutes and said plainly that paying them needed an hourly
 * rate the product did not have. 0039 gave the compensation row one: a flat price per
 * hour, or — the default — a rate DERIVED FROM THE SALARY the same way the daily rate
 * is. Each approved overtime day contributes
 *
 *     minutes ÷ 60 × overtime_rate                      when a rate is set, else
 *     minutes × (monthly ÷ days in month) ÷ full-day minutes
 *
 * where the full-day length is THE DAY'S OWN, from its rules_snapshot — somebody on a
 * seven-hour shift earns a seventh of their daily rate per hour, not an eighth. Only
 * APPROVED minutes count (`overtime_approved`), which is the switch the owner holds.
 *
 * Added to the payable AFTER PF: PF stays on gross earned, as note 1 says, because
 * overtime is extra pay for extra hours and not part of the wage PF is reckoned on.
 * Changing that would be another version.
 */
/**
 * 4 — A MONTH WHOSE SALARY STARTS PART-WAY IS PAID FROM THAT DAY.
 *
 * Approval writes a NULL placeholder row from the joining date, and the first salary is
 * usually set later, from that day. Up to 3 any stretch with no salary made the whole month
 * NULL, so everyone's first month showed a dash however long they had worked on a salary.
 * Now the days with a salary are paid, the days before it add nothing, and the month says
 * so (SALARY_STARTS_LATER). No salary at all in the period is still NULL, never zero.
 */
export const FORMULA_VERSION = 4;

/**
 * The open decisions from §5.1, recorded here because payroll_snapshots stores
 * formula_version and a later change must not silently restate history:
 *
 *   1. PF is computed on gross_earned, not on the full monthly salary. A
 *      half-attended month therefore contributes half the PF.
 *   2. Allowance is flat monthly, NOT prorated by attendance.
 *   3. Week offs and holidays are PAID: they count toward full_days at the full daily
 *      rate. Absences are what reduce pay, not the calendar.
 *   4. Approved overtime is paid per minute, at the row's rate or at the salary's
 *      implied hourly rate, outside the PF base.
 *
 * Changing any of them is a version bump, not an edit.
 */
export const FORMULA_NOTES = {
  pfBasis: 'gross_earned',
  allowanceProrated: false,
  nonWorkingDaysPaid: true,
  overtimePaid: 'approved_minutes',
  overtimeDefaultRate: 'daily_rate_per_full_day_hour',
} as const;

export type WarningFlag =
  | 'NO_SALARY_CONFIGURED'
  /** Some worked or paid days fall where no salary was set: they are not in the figure. */
  | 'SALARY_STARTS_LATER'
  | 'NEGATIVE_PAYABLE_CLAMPED'
  | 'ATTENDANCE_EXCEEDS_MONTH'
  | 'HALF_DAYS_EXCEED_PRESENT';

/** One stretch of the period under a single compensation row. */
export interface PayrollSegment {
  /** Calendar days this segment covers. Informational; the rate is monthly. */
  days: number;
  /** day_status IN ('present','half_day') within this segment. */
  presentDays: number;
  /** day_status = 'half_day' within this segment. Counted above AND subtracted. */
  halfDays: number;
  /** Approved paid leave within this segment, already clamped for the period. */
  paidLeaveDays: number;
  /**
   * Week offs and holidays falling in this segment, ON OR AFTER the joining date.
   *
   * Paid at the full daily rate (see FORMULA_NOTES). They can never overlap with
   * present days: deriveDayStatus classifies a week-off or holiday date as such even
   * when it was worked, so a Sunday shift is never counted twice.
   */
  weekOffDays: number;
  holidayDays: number;
  /** NULL means "not configured" — different from 0, and never rendered as 0. */
  monthlySalary: string | null;
  pfPercent: string;
  allowance: string;
  customAdditions: string;
  /**
   * The price of an hour of overtime under this row. NULL or absent: by salary — see
   * FORMULA_VERSION 3. Optional so a caller with no overtime to pay need not say so.
   */
  overtimeRate?: string | null;
  /**
   * Each APPROVED overtime day in this segment: its minutes, and how long a full day
   * was on that date (from the row's rules_snapshot). The day's own length is what the
   * by-salary rate divides by, which is why this is a list and not a total.
   */
  overtimeDays?: readonly OvertimeDay[];
}

export interface OvertimeDay {
  minutes: number;
  fullDayMinutes: number;
}

export interface PayrollComputation {
  /** Actual calendar length: 31 for July, 28 or 29 for February. Never 30. */
  daysInMonth: number;
  segments: PayrollSegment[];
}

export interface PayrollResult {
  /** null when no salary is configured. NEVER 0 — the UI renders an em dash. */
  payable: string | null;
  grossEarned: string;
  pfAmount: string;
  allowance: string;
  customAdditions: string;
  fullDays: string;
  presentDays: string;
  halfDays: string;
  paidLeaveDays: string;
  weekOffDays: string;
  holidayDays: string;
  /** Approved overtime across the period, as minutes and as money (2 dp). */
  overtimeMinutes: number;
  overtimePay: string;
  warningFlags: WarningFlag[];
  formulaVersion: number;
  /**
   * Full-precision intermediates, exactly as computed. Stored in
   * payroll_snapshots.breakdown so a figure can be re-derived and audited without
   * rerunning the engine — and so a rounding question years later has an answer.
   */
  breakdown: {
    perSegment: {
      unitSalary: string;
      fullDays: string;
      grossEarned: string;
      pfAmount: string;
      overtimePay: string;
    }[];
    grossEarnedExact: string;
    pfAmountExact: string;
    overtimePayExact: string;
    payableExact: string | null;
    notes: typeof FORMULA_NOTES;
  };
}

/** §5.1: min(approved paid leave taken, paid_leave_per_month). */
export function clampPaidLeave(taken: number, allowancePerMonth: number): number {
  return Math.min(taken, allowancePerMonth);
}

/** Actual calendar length of a 'YYYY-MM' period. */
export function daysInMonth(period: string): number {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) throw new Error(`Not a period key: ${period}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  // Day 0 of the next month is the last day of this one. UTC so the host's zone
  // cannot shift it — this is a calendar fact, not an instant.
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * §5.4 — effective-dated salary.
 *
 * Do NOT take a single salary figure. A raise effective 16 July computes days 1–15 at
 * the old rate and 16–31 at the new one, so the period is split at each
 * effective_from and each segment computed against its own compensation row.
 *
 * unit_salary is monthly_salary / days_in_month for EVERY segment — the full calendar
 * month, not the segment length. It is a daily rate, so dividing by the segment
 * length would pay a full month's salary for each segment.
 */
export function computePayroll(input: PayrollComputation): PayrollResult {
  const { daysInMonth: monthDays, segments } = input;

  if (!Number.isInteger(monthDays) || monthDays < 28 || monthDays > 31) {
    throw new Error(`daysInMonth must be a real calendar month length, got ${monthDays}`);
  }
  if (segments.length === 0) {
    throw new Error('computePayroll needs at least one compensation segment');
  }

  const warningFlags: WarningFlag[] = [];

  const totalPresent = segments.reduce((sum, s) => sum + s.presentDays, 0);
  const totalHalf = segments.reduce((sum, s) => sum + s.halfDays, 0);
  const totalPaidLeave = segments.reduce((sum, s) => sum + s.paidLeaveDays, 0);
  const totalWeekOff = segments.reduce((sum, s) => sum + s.weekOffDays, 0);
  const totalHoliday = segments.reduce((sum, s) => sum + s.holidayDays, 0);

  if (totalHalf > totalPresent) {
    // present_days already includes half days (day_status IN ('present','half_day')),
    // so this cannot happen from the §5.3 query. If it does, the counts are wrong and
    // full_days would go negative — flag rather than quietly pay a negative day.
    warningFlags.push('HALF_DAYS_EXCEED_PRESENT');
  }
  // Every paid category now counts toward the month, so the ceiling check has to
  // include them — otherwise a month that pays 31 days would never trip it.
  if (totalPresent + totalPaidLeave + totalWeekOff + totalHoliday > monthDays) {
    warningFlags.push('ATTENDANCE_EXCEEDS_MONTH');
  }

  // §5.5: NULL salary means not configured. With none in the whole period there is no
  // honest figure to report; with one for part of it, that part is paid (version 4).
  const salaryMissing = segments.every((s) => s.monthlySalary === null);
  const unpaidDays = segments.some(
    (s) =>
      s.monthlySalary === null &&
      s.presentDays + s.paidLeaveDays + s.weekOffDays + s.holidayDays + (s.overtimeDays?.length ?? 0) > 0,
  );
  if (!salaryMissing && unpaidDays) warningFlags.push('SALARY_STARTS_LATER');

  const monthDaysDec = new Money(monthDays);
  const perSegment: PayrollResult['breakdown']['perSegment'] = [];

  let grossExact = new Money(0);
  let pfExact = new Money(0);
  let overtimeExact = new Money(0);
  let overtimeMinutes = 0;
  let fullDaysTotal = new Money(0);

  for (const segment of segments) {
    // full_days = present − half + paid_leave + week_offs + holidays.
    //
    // Half days are counted in present AND subtracted here, then added back at half
    // rate below — that is precisely why they are not paid twice. Week offs and
    // holidays are whole paid days and cannot appear in present (deriveDayStatus
    // classifies those dates as weekend/holiday even when worked), so adding them
    // here cannot double-count either.
    const fullDays = new Money(segment.presentDays)
      .minus(segment.halfDays)
      .plus(segment.paidLeaveDays)
      .plus(segment.weekOffDays)
      .plus(segment.holidayDays);
    fullDaysTotal = fullDaysTotal.plus(fullDays);

    const unitSalary = segment.monthlySalary
      ? new Money(segment.monthlySalary).dividedBy(monthDaysDec)
      : new Money(0);

    // gross = full_days × unit + (half_days × unit) / 2
    const segmentGross = fullDays
      .times(unitSalary)
      .plus(new Money(segment.halfDays).times(unitSalary).dividedBy(2));

    // PF on gross earned, per segment, at that segment's rate — a raise that also
    // changes the PF percentage applies the new rate only to days after it.
    const segmentPf = segmentGross.times(new Money(segment.pfPercent)).dividedBy(100);

    /*
     * OVERTIME, DAY BY DAY — see FORMULA_VERSION 3. A flat rate prices the minutes
     * directly; the by-salary default divides the segment's daily rate by THAT DAY'S
     * full-day length, so the rate is per hour of a normal day as it stood on the date.
     * `fullDayMinutes` of zero cannot divide: a snapshot that says a full day is nothing
     * is a snapshot nobody wrote, and the schema default stands in for it.
     */
    let segmentOvertime = new Money(0);
    for (const day of segment.overtimeDays ?? []) {
      overtimeMinutes += day.minutes;
      if (segment.monthlySalary === null) continue;
      if (segment.overtimeRate !== null && segment.overtimeRate !== undefined) {
        segmentOvertime = segmentOvertime.plus(
          new Money(day.minutes).times(new Money(segment.overtimeRate)).dividedBy(60),
        );
      } else {
        const fullDay = day.fullDayMinutes > 0 ? day.fullDayMinutes : 480;
        segmentOvertime = segmentOvertime.plus(
          unitSalary.times(day.minutes).dividedBy(fullDay),
        );
      }
    }

    grossExact = grossExact.plus(segmentGross);
    pfExact = pfExact.plus(segmentPf);
    overtimeExact = overtimeExact.plus(segmentOvertime);

    perSegment.push({
      unitSalary: unitSalary.toString(),
      fullDays: fullDays.toString(),
      grossEarned: segmentGross.toString(),
      pfAmount: segmentPf.toString(),
      overtimePay: segmentOvertime.toString(),
    });
  }

  /**
   * Allowance is flat monthly and NOT prorated (§5.1), so it is applied once for the
   * period rather than summed across segments — summing would pay it twice for
   * anyone who got a raise. The value comes from the segment in force at the end of
   * the period, which is the row the owner most recently set.
   */
  const lastSegment = segments[segments.length - 1];
  if (!lastSegment) throw new Error('unreachable: segments verified non-empty above');

  const allowance = new Money(lastSegment.allowance);
  const customAdditions = new Money(lastSegment.customAdditions);

  // payable = gross + allowance + custom + overtime − pf, from FULL-PRECISION terms.
  // Rounding the intermediates first would drift by a paisa or two per month.
  const payableExact = grossExact
    .plus(allowance)
    .plus(customAdditions)
    .plus(overtimeExact)
    .minus(pfExact);

  let payable: Decimal | null = null;
  if (!salaryMissing) {
    // §5.5: round ONLY the final payable, half-up, 2 dp.
    payable = payableExact.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    if (payable.isNegative()) {
      // Possible when a custom field is a deduction. Clamp and flag rather than
      // handing somebody a negative payslip.
      warningFlags.push('NEGATIVE_PAYABLE_CLAMPED');
      payable = new Money(0);
    }
  } else {
    warningFlags.push('NO_SALARY_CONFIGURED');
  }

  const round2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

  return {
    payable: payable ? payable.toFixed(2) : null,
    grossEarned: salaryMissing ? '0.00' : round2(grossExact),
    pfAmount: salaryMissing ? '0.00' : round2(pfExact),
    allowance: round2(allowance),
    customAdditions: round2(customAdditions),
    fullDays: fullDaysTotal.toString(),
    presentDays: String(totalPresent),
    halfDays: String(totalHalf),
    paidLeaveDays: String(totalPaidLeave),
    weekOffDays: String(totalWeekOff),
    holidayDays: String(totalHoliday),
    overtimeMinutes,
    // Reported like gross: a month with no salary has no honest overtime figure either,
    // even under a flat rate, because the payable it would feed is null.
    overtimePay: salaryMissing ? '0.00' : round2(overtimeExact),
    warningFlags,
    formulaVersion: FORMULA_VERSION,
    breakdown: {
      perSegment,
      grossEarnedExact: grossExact.toString(),
      pfAmountExact: pfExact.toString(),
      overtimePayExact: overtimeExact.toString(),
      payableExact: salaryMissing ? null : payableExact.toString(),
      notes: FORMULA_NOTES,
    },
  };
}

/** A day that contributes to pay, and how. */
export type PaidDayKind = 'present' | 'half_day' | 'paid_leave' | 'week_off' | 'holiday';

/**
 * Splits a period at each effective_from and attributes each paid day to the right side.
 *
 * `dayStatuses` is a map from ISO date to that day's kind, so a raise on the 16th
 * counts the 15th against the old rate and the 16th against the new one — including
 * the week offs, which are paid days like any other since formula version 2.
 *
 * ABSENT DAYS AND DAYS BEFORE JOINING ARE SIMPLY ABSENT FROM THE MAP. The caller
 * decides what belongs in it; anything not in it contributes to no segment. That is
 * how a Sunday before somebody's start date stays unpaid without this function needing
 * to know their joining date.
 */
export interface CompensationRow {
  effectiveFrom: string;
  monthlySalary: string | null;
  pfPercent: string;
  allowance: string;
  customAdditions: string;
  /** See PayrollSegment.overtimeRate. Absent means by salary. */
  overtimeRate?: string | null;
}

export function buildSegments(
  periodStart: string,
  periodEnd: string,
  rows: CompensationRow[],
  dayStatuses: Map<string, PaidDayKind>,
  /**
   * Approved overtime by date, attributed to the segment the date falls in exactly as
   * the paid days are — so a rate changed on the 16th prices the 15th's hours at the
   * old figure. Optional: a caller with nothing to pay passes nothing.
   */
  overtimeDays: ReadonlyMap<string, OvertimeDay> = new Map(),
): PayrollSegment[] {
  if (rows.length === 0) {
    throw new Error('buildSegments needs at least one compensation row');
  }

  const ordered = [...rows].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));

  // Each segment runs from its own effective_from (clamped to the period start) to
  // the day before the next one. The earliest row covers everything before it too:
  // a salary set in January is the salary in force on 1 July.
  const boundaries = ordered.map((row, index) => {
    const start = row.effectiveFrom < periodStart ? periodStart : row.effectiveFrom;
    const next = ordered[index + 1];
    const end = next
      ? previousDay(next.effectiveFrom > periodEnd ? addDay(periodEnd) : next.effectiveFrom)
      : periodEnd;
    return { row, start, end };
  });

  return boundaries
    .filter((b) => b.start <= b.end && b.start <= periodEnd)
    .map(({ row, start, end }) => {
      let presentDays = 0;
      let halfDays = 0;
      let paidLeaveDays = 0;
      let weekOffDays = 0;
      let holidayDays = 0;

      for (const [date, status] of dayStatuses) {
        if (date < start || date > end) continue;
        if (status === 'present') presentDays += 1;
        else if (status === 'half_day') {
          presentDays += 1; // present_days includes half days
          halfDays += 1;
        } else if (status === 'week_off') weekOffDays += 1;
        else if (status === 'holiday') holidayDays += 1;
        else paidLeaveDays += 1;
      }

      const overtime: OvertimeDay[] = [];
      for (const [date, day] of overtimeDays) {
        if (date < start || date > end) continue;
        overtime.push(day);
      }

      return {
        days: daysBetween(start, end),
        presentDays,
        halfDays,
        paidLeaveDays,
        weekOffDays,
        holidayDays,
        monthlySalary: row.monthlySalary,
        pfPercent: row.pfPercent,
        allowance: row.allowance,
        customAdditions: row.customAdditions,
        overtimeRate: row.overtimeRate ?? null,
        overtimeDays: overtime,
      };
    });
}

/** What one day earned: its share of the salary plus its approved overtime. */
export interface EarnedDay {
  date: string;
  /** Null for a date with overtime but no paid day of its own. */
  kind: PaidDayKind | null;
  /** 2 dp, before PF and allowance, which are monthly. Null when no salary is set. */
  amount: string | null;
}

/**
 * The month's gross and overtime, day by day, for the salary screens.
 *
 * Each day is computePayroll over that one date, so it is the same formula and not a
 * second one. Days are rounded for display; the month is still rounded once, so the days
 * can differ from it by a few paise.
 */
export function earnedByDay(
  monthDays: number,
  rows: CompensationRow[],
  dayStatuses: ReadonlyMap<string, PaidDayKind>,
  overtimeDays: ReadonlyMap<string, OvertimeDay> = new Map(),
): EarnedDay[] {
  const dates = [...new Set([...dayStatuses.keys(), ...overtimeDays.keys()])].sort();
  return dates.flatMap((date) => {
    const kind = dayStatuses.get(date) ?? null;
    const overtime = overtimeDays.get(date);
    const segments = buildSegments(
      date,
      date,
      rows,
      new Map(kind ? [[date, kind]] : []),
      new Map(overtime ? [[date, overtime]] : []),
    );
    // Before the first pay record: the month pays nothing for it either.
    if (segments.length === 0) return [];
    const result = computePayroll({ daysInMonth: monthDays, segments });
    return [
      {
        date,
        kind,
        amount:
          result.payable === null
            ? null
            : new Money(result.breakdown.grossEarnedExact)
                .plus(result.breakdown.overtimePayExact)
                .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
                .toFixed(2),
      },
    ];
  });
}

/** Date helpers on plain 'YYYY-MM-DD' keys, in UTC so no zone can shift a day. */
function toUtc(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

function format(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDay(date: string): string {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + 1);
  return format(d);
}

function previousDay(date: string): string {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() - 1);
  return format(d);
}

function daysBetween(start: string, end: string): number {
  return Math.round((toUtc(end).getTime() - toUtc(start).getTime()) / 86_400_000) + 1;
}

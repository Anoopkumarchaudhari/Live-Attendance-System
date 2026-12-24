import type { PoolClient } from 'pg';
import Decimal from 'decimal.js';
import { IsoDate } from '@liveattendance/shared';
import { AppError } from '../plugins/errorHandler.plugin.js';
import {
  buildSegments,
  clampPaidLeave,
  computePayroll,
  daysInMonth,
  earnedByDay,
  type EarnedDay,
  type PaidDayKind,
  type WarningFlag,
} from './payroll.service.js';
import {
  fetchApprovedOvertime,
  fetchAttendanceCounts,
  fetchCompensationSegments,
  fetchDayStatuses,
  fetchNonWorkingDays,
  fetchPaidLeaveTaken,
} from '../db/queries/payroll.queries.js';

/**
 * The salary screen's figures, for one person over any range.
 *
 * IT DOES NOT IMPLEMENT THE FORMULA. computePayroll does, and this assembles its
 * inputs — because a second implementation of "what is this person owed" is how the
 * dashboard, the payslip and the frozen snapshot start disagreeing about the same
 * month, and the disagreement surfaces as a wrong number on somebody's payslip rather
 * than as a failing test.
 *
 * WHY IT WORKS MONTH BY MONTH. The daily rate is `monthly_salary / days in THAT
 * month` — 31 in July, 28 or 29 in February. A range that spans months has no single
 * divisor, so each calendar month is computed on its own and the results are summed.
 * A partial month (a custom range ending mid-month) still divides by the real length
 * of that month; only the days inside the range are counted. Anything else would pay
 * a February day at a July rate.
 */

export interface SalaryMonth {
  /** 'YYYY-MM'. */
  period: string;
  /** The part of this month inside the requested range. */
  from: string;
  to: string;
  daysInMonth: number;

  presentDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  /** Approved PAID leave, after clamping to the monthly allowance (§5.1). */
  paidLeaveDays: number;
  /** Non-working days from the owner's week-off rule — Sundays, usually. */
  weekOffDays: number;
  holidayDays: number;

  monthlySalary: string | null;
  pfPercent: string;
  allowance: string;
  /**
   * Approved overtime this month and what it paid (FORMULA_VERSION 3). `overtimeRate` is
   * the row in force at the end of the month: a price per hour, or null for "by salary".
   */
  overtimeMinutes: number;
  overtimePay: string;
  overtimeRate: string | null;

  /** monthly_salary / daysInMonth, at full precision — the workings, not a rounding. */
  unitSalary: string;
  /** present − half + paid_leave. */
  fullDays: string;
  grossEarned: string;
  pfAmount: string;
  /** null when no salary is configured — an em dash on screen, never a zero (§5.5). */
  payable: string | null;
  warningFlags: WarningFlag[];
  /** What each day earned, oldest first, up to today. Empty unless asked for (`byDay`). */
  days: EarnedDay[];
}

export interface SalaryResult {
  from: string;
  to: string;
  months: SalaryMonth[];
  totals: {
    presentDays: number;
    halfDays: number;
    absentDays: number;
    leaveDays: number;
    paidLeaveDays: number;
    weekOffDays: number;
    holidayDays: number;
    overtimeMinutes: number;
    overtimePay: string;
    grossEarned: string;
    pfAmount: string;
    allowance: string;
    payable: string | null;
  };
}

/**
 * The month / year / custom filter, resolved to a from-to pair.
 *
 * Lives beside the engine rather than in either route, so "this month" cannot come to
 * mean one thing on the owner's salary screen and another on the employee's. Takes a
 * plain query object rather than a request, so it stays testable without Fastify.
 *
 * Defaults to the current month in the COMPANY's zone: a browser in another timezone
 * must not decide which month somebody's pay is shown for.
 */
export function resolveSalaryRange(
  query: Record<string, string | undefined>,
  today: string,
): { from: string; to: string } {
  const period = query.period ?? today.slice(0, 7);
  const from = query.from ?? `${period}-01`;
  const to = query.to ?? `${period}-${String(daysInMonth(period)).padStart(2, '0')}`;

  IsoDate.parse(from);
  IsoDate.parse(to);
  if (from > to) {
    throw new AppError(400, 'BAD_PERIOD', 'The start date must not be after the end date.');
  }
  return { from, to };
}

/** Calendar months touched by a range, each clipped to it. */
function monthWindows(from: string, to: string): { period: string; from: string; to: string }[] {
  const windows: { period: string; from: string; to: string }[] = [];
  const cursor = new Date(`${from.slice(0, 7)}-01T00:00:00Z`);
  const end = new Date(`${to.slice(0, 7)}-01T00:00:00Z`);

  while (cursor <= end) {
    const period = cursor.toISOString().slice(0, 7);
    const monthStart = `${period}-01`;
    const monthEnd = `${period}-${String(daysInMonth(period)).padStart(2, '0')}`;
    windows.push({
      period,
      from: monthStart < from ? from : monthStart,
      to: monthEnd > to ? to : monthEnd,
    });
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }

  return windows;
}

export async function computeSalary(
  client: PoolClient,
  input: {
    userId: string;
    from: string;
    to: string;
    weekOffDays: readonly number[];
    /** attendance_rules.paid_leave_per_month — the cap, applied per month. */
    paidLeavePerMonth: number;
    /** The company's local date: nothing after it has been earned yet. */
    today: string;
    /** Also each day's earnings: for one person's screen, not a register of thousands. */
    byDay?: boolean;
  },
): Promise<SalaryResult> {
  const months: SalaryMonth[] = [];

  /**
   * Nobody is paid for the Sundays before they were hired.
   *
   * Week offs are derived from the calendar rather than from attendance rows, so
   * without this a person who joined on the 20th would be paid for every Sunday since
   * the 1st. Present days cannot have this problem — they only exist from the day
   * somebody starts punching.
   */
  const { rows: joining } = await client.query<{ joining_date: string | null }>(
    `SELECT joining_date::text AS joining_date FROM users WHERE id = $1`,
    [input.userId],
  );
  const joiningDate = joining[0]?.joining_date ?? null;

  let grossTotal = new Decimal(0);
  let pfTotal = new Decimal(0);
  let allowanceTotal = new Decimal(0);
  let overtimeTotal = new Decimal(0);
  let payableTotal = new Decimal(0);
  let anyPayable = false;

  for (const window of monthWindows(input.from, input.to)) {
    /*
     * EARNED SO FAR. Week offs and holidays come from the calendar, so without this the
     * 1st of the month already paid every Sunday and holiday still to come, and the
     * figure did not grow with the days worked. A finished month is not affected.
     */
    const until = window.to < input.today ? window.to : input.today;
    const counts = await fetchAttendanceCounts(client, input.userId, window.from, until);
    const compensation = await fetchCompensationSegments(
      client,
      input.userId,
      window.from,
      window.to,
    );
    // Approved overtime, dated, so a rate changed mid-month prices each day under the
    // row that was in force on it — the same split the paid days get.
    const overtime = await fetchApprovedOvertime(client, input.userId, window.from, until);
    const overtimeMinutes = [...overtime.values()].reduce((sum, day) => sum + day.minutes, 0);

    // The allowance cap is monthly, so it is applied per month rather than once
    // across a year — otherwise eleven months of leave would ride on January's cap.
    const paidLeaveDays = clampPaidLeave(
      await fetchPaidLeaveTaken(client, input.userId, window.from, until),
      input.paidLeavePerMonth,
    );

    const nonWorking = await fetchNonWorkingDays(client, {
      from: window.from,
      to: until,
      weekOffDays: input.weekOffDays,
      notBefore: joiningDate,
    });
    const weekOffDays = [...nonWorking.values()].filter((k) => k === 'week_off').length;
    const holidayDays = [...nonWorking.values()].filter((k) => k === 'holiday').length;

    if (compensation.length === 0) {
      /*
       * Nobody has ever set a salary for this person. That is "not configured", not
       * zero (§5.5), and computePayroll refuses an empty segment list — so the month
       * is reported with its attendance and a null payable rather than a fabricated
       * figure or a 500.
       */
      months.push({
        period: window.period,
        from: window.from,
        to: window.to,
        daysInMonth: daysInMonth(window.period),
        presentDays: counts.presentDays,
        halfDays: counts.halfDays,
        absentDays: counts.absentDays,
        leaveDays: counts.leaveDays,
        paidLeaveDays,
        weekOffDays,
        holidayDays,
        monthlySalary: null,
        pfPercent: '0',
        allowance: '0.00',
        // The minutes are a fact about the month; the money is not, with no salary to
        // derive a rate from and no payable for it to join.
        overtimeMinutes,
        overtimePay: '0.00',
        overtimeRate: null,
        unitSalary: '0',
        fullDays: String(counts.presentDays - counts.halfDays + paidLeaveDays),
        grossEarned: '0.00',
        pfAmount: '0.00',
        payable: null,
        warningFlags: ['NO_SALARY_CONFIGURED'],
        days: [],
      });
      continue;
    }

    /*
     * Day kinds are what let a mid-month raise attribute the 15th to the old rate and
     * the 16th to the new one (§5.4). Week offs and holidays go into the same map
     * because since formula version 2 they are paid days too, and a raise mid-month
     * has to split them at the same boundary as everything else.
     *
     * Attendance wins on a collision. A date can only be a week off if nobody worked
     * it — deriveDayStatus classifies a worked Sunday as 'weekend', not 'present' —
     * but writing attendance second keeps that guarantee local rather than implied.
     */
    const dayStatuses = new Map<string, PaidDayKind>(nonWorking);
    for (const [date, kind] of await fetchDayStatuses(
      client,
      input.userId,
      window.from,
      until,
    )) {
      dayStatuses.set(date, kind);
    }

    const segments = buildSegments(window.from, window.to, compensation, dayStatuses, overtime);
    const monthDays = daysInMonth(window.period);
    const result = computePayroll({ daysInMonth: monthDays, segments });

    const effective = compensation[compensation.length - 1];
    const unitSalary = effective?.monthlySalary
      ? new Decimal(effective.monthlySalary).dividedBy(monthDays).toString()
      : '0';

    months.push({
      period: window.period,
      from: window.from,
      to: window.to,
      daysInMonth: monthDays,
      presentDays: counts.presentDays,
      halfDays: counts.halfDays,
      absentDays: counts.absentDays,
      leaveDays: counts.leaveDays,
      paidLeaveDays,
      weekOffDays,
      holidayDays,
      monthlySalary: effective?.monthlySalary ?? null,
      pfPercent: effective?.pfPercent ?? '0',
      allowance: result.allowance,
      overtimeMinutes: result.overtimeMinutes,
      overtimePay: result.overtimePay,
      overtimeRate: effective?.overtimeRate ?? null,
      unitSalary,
      fullDays: result.fullDays,
      grossEarned: result.grossEarned,
      pfAmount: result.pfAmount,
      payable: result.payable,
      warningFlags: result.warningFlags,
      days: input.byDay ? earnedByDay(monthDays, compensation, dayStatuses, overtime) : [],
    });

    grossTotal = grossTotal.plus(result.grossEarned);
    pfTotal = pfTotal.plus(result.pfAmount);
    allowanceTotal = allowanceTotal.plus(result.allowance);
    overtimeTotal = overtimeTotal.plus(result.overtimePay);
    if (result.payable !== null) {
      payableTotal = payableTotal.plus(result.payable);
      anyPayable = true;
    }
  }

  const sum = (pick: (m: SalaryMonth) => number) => months.reduce((n, m) => n + pick(m), 0);
  const round2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

  return {
    from: input.from,
    to: input.to,
    months,
    totals: {
      presentDays: sum((m) => m.presentDays),
      halfDays: sum((m) => m.halfDays),
      absentDays: sum((m) => m.absentDays),
      leaveDays: sum((m) => m.leaveDays),
      paidLeaveDays: sum((m) => m.paidLeaveDays),
      weekOffDays: sum((m) => m.weekOffDays),
      holidayDays: sum((m) => m.holidayDays),
      overtimeMinutes: sum((m) => m.overtimeMinutes),
      overtimePay: round2(overtimeTotal),
      grossEarned: round2(grossTotal),
      pfAmount: round2(pfTotal),
      allowance: round2(allowanceTotal),
      // Null rather than zero when no month in the range had a salary configured.
      payable: anyPayable ? round2(payableTotal) : null,
    },
  };
}

/**
 * Phase 5 Definition of Done.
 *
 *   - All three §5.2 table cases pass TO THE PAISA
 *   - All six §5.5 edge cases tested
 *   - A mid-month raise splits correctly
 *
 * No database and no container: the engine is a pure function, which is the entire
 * point of §5. If any test here needs I/O, the engine has stopped being one.
 */

import { describe, expect, it } from 'vitest';
import {
  buildSegments,
  clampPaidLeave,
  computePayroll,
  daysInMonth,
  earnedByDay,
  type PayrollSegment,
} from '../src/services/payroll.service.js';

/**
 * noUncheckedIndexedAccess is on and `!` is banned by lint, so these narrow with a
 * real check. A failure here means the test's own premise is wrong, which is worth
 * an explicit error rather than a confusing "cannot read property of undefined".
 */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`expected an element at index ${index}`);
  return item;
}

function present(value: string | null): string {
  if (value === null) throw new Error('expected a value, got null');
  return value;
}

/**
 * A single-compensation-row period, which is the ordinary case.
 *
 * weekOffDays and holidayDays default to 0 so the §5.2 cases below keep testing the
 * WORKED part of the formula in isolation — a case that also paid eight Sundays would
 * be checking two things at once and telling you neither clearly. They have their own
 * cases further down.
 */
function oneSegment(over: Partial<PayrollSegment> = {}): PayrollSegment {
  return {
    days: 31,
    presentDays: 0,
    halfDays: 0,
    paidLeaveDays: 0,
    weekOffDays: 0,
    holidayDays: 0,
    monthlySalary: '0',
    pfPercent: '0',
    allowance: '0',
    customAdditions: '0',
    ...over,
  };
}

// ---------------------------------------------------------------------------
// §5.2 — the table. Implemented first, verified to the paisa.
// ---------------------------------------------------------------------------

describe('§5.2 the payroll table', () => {
  it('case 1 — Jul 2026, 31 days, 30000, 24 present, 2 half, 1 paid leave, 12% PF, 1500 allowance', () => {
    const result = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({
          presentDays: 24,
          halfDays: 2,
          paidLeaveDays: 1,
          monthlySalary: '30000',
          pfPercent: '12',
          allowance: '1500',
        }),
      ],
    });

    // unit  = 30000/31 = 967.7419...
    // full  = 24 − 2 + 1 = 23
    // gross = 23 × 967.7419 + (2 × 967.7419)/2 = 23225.81
    // pf    = 23225.81 × 0.12 = 2787.10
    // pay   = 23225.81 + 1500 − 2787.10
    expect(result.payable).toBe('21938.71');
    expect(result.grossEarned).toBe('23225.81');
    expect(result.pfAmount).toBe('2787.10');
    expect(result.fullDays).toBe('23');
    expect(result.warningFlags).toEqual([]);
  });

  it('case 2 — Feb 2028, 29 days, 22000, 20 present, no half, no leave, no PF, no allowance', () => {
    const result = computePayroll({
      daysInMonth: 29,
      segments: [oneSegment({ days: 29, presentDays: 20, monthlySalary: '22000' })],
    });

    // Leap February. Not 28, and certainly not 30.
    expect(result.payable).toBe('15172.41');
    expect(result.pfAmount).toBe('0.00');
  });

  it('case 3 — Sep 2026, 30 days, 45000, 22 present, 6 half, 12% PF, 2000 allowance + 800 custom', () => {
    const result = computePayroll({
      daysInMonth: 30,
      segments: [
        oneSegment({
          days: 30,
          presentDays: 22,
          halfDays: 6,
          monthlySalary: '45000',
          pfPercent: '12',
          allowance: '2000',
          customAdditions: '800',
        }),
      ],
    });

    // unit = 1500 exactly; full = 22 − 6 = 16
    // gross = 16×1500 + (6×1500)/2 = 24000 + 4500 = 28500
    // pf = 3420; pay = 28500 + 2000 + 800 − 3420
    expect(result.payable).toBe('27880.00');
    expect(result.grossEarned).toBe('28500.00');
    expect(result.pfAmount).toBe('3420.00');
  });
});

// ---------------------------------------------------------------------------
// §5.5 — the six edge cases
// ---------------------------------------------------------------------------

describe('§5.5 edge case 1: arithmetic never touches IEEE floats', () => {
  it('computes a third of a rupee without drift', () => {
    // 0.1 + 0.2 !== 0.3 in binary floating point. This is the whole reason for
    // decimal.js: an engine built on Number would be wrong by fractions of a paisa
    // per operation and compound them into somebody's salary.
    const result = computePayroll({
      daysInMonth: 30,
      segments: [oneSegment({ days: 30, presentDays: 3, monthlySalary: '1' })],
    });
    // 1/30 × 3 = 0.1 exactly
    expect(result.payable).toBe('0.10');
  });

  it('keeps a recurring division exact through every intermediate', () => {
    const result = computePayroll({
      daysInMonth: 31,
      segments: [oneSegment({ presentDays: 31, monthlySalary: '100000' })],
    });
    // 100000/31 × 31 must be exactly 100000, not 99999.99 or 100000.01.
    expect(result.payable).toBe('100000.00');
  });
});

describe('§5.5 edge case 2: rounding', () => {
  it('rounds only the final payable, half-up, to 2 dp', () => {
    const result = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({ presentDays: 24, halfDays: 2, paidLeaveDays: 1, monthlySalary: '30000', pfPercent: '12', allowance: '1500' }),
      ],
    });

    // The intermediates are kept at full precision and are NOT the rounded values.
    expect(result.breakdown.grossEarnedExact.startsWith('23225.8064516')).toBe(true);
    expect(present(result.breakdown.payableExact).startsWith('21938.7096774')).toBe(true);
    expect(result.payable).toBe('21938.71');
  });

  it('rounds half-up rather than half-even', () => {
    // 1/8 of a rupee: 0.125 must go to 0.13, not to 0.12 as banker's rounding would.
    const result = computePayroll({
      daysInMonth: 28,
      segments: [oneSegment({ days: 28, presentDays: 28, monthlySalary: '0', customAdditions: '0.125' })],
    });
    expect(result.payable).toBe('0.13');
  });

  it('does not round gross and PF before subtracting them', () => {
    // Constructed so the two roundings do NOT cancel, which is the only way to
    // observe the difference:
    //   gross = 10000/30      = 333.333...
    //   pf    = 50% of gross  = 166.666...
    //   pay   = 166.666...    -> 166.67   (round the difference)
    //   but round-first: 333.33 − 166.67 = 166.66   (a paisa lost)
    const result = computePayroll({
      daysInMonth: 30,
      segments: [
        oneSegment({ days: 30, presentDays: 1, monthlySalary: '10000', pfPercent: '50' }),
      ],
    });

    expect(result.payable).toBe('166.67');
    // The displayed intermediates are the rounded ones a round-first engine would
    // have subtracted — proof the payable did not come from them.
    expect(result.grossEarned).toBe('333.33');
    expect(result.pfAmount).toBe('166.67');
    expect(result.breakdown.grossEarnedExact.startsWith('333.3333')).toBe(true);
  });
});

describe('§5.5 edge case 3: no salary set', () => {
  it('returns null, never 0', () => {
    const result = computePayroll({
      daysInMonth: 31,
      segments: [oneSegment({ presentDays: 20, monthlySalary: null })],
    });

    // NULL means "not configured", which the UI renders as an em dash and a Set
    // button. Zero is a legitimate salary and must never be confused with an unset
    // one — that confusion is somebody being told they earned nothing.
    expect(result.payable).toBeNull();
    expect(result.warningFlags).toContain('NO_SALARY_CONFIGURED');
  });

  it('distinguishes an unset salary from a genuine zero', () => {
    const zero = computePayroll({
      daysInMonth: 31,
      segments: [oneSegment({ presentDays: 20, monthlySalary: '0' })],
    });
    expect(zero.payable).toBe('0.00');
    expect(zero.warningFlags).not.toContain('NO_SALARY_CONFIGURED');
  });

  it('pays from the day the salary starts, and says the earlier days are not in it', () => {
    const placeholder = oneSegment({ presentDays: 10, monthlySalary: null, overtimeRate: '100', overtimeDays: [{ minutes: 60, fullDayMinutes: 480 }] });
    const result = computePayroll({
      daysInMonth: 31,
      segments: [placeholder, oneSegment({ presentDays: 10, monthlySalary: '31000' })],
    });
    expect(result.payable).toBe('10000.00');
    expect(result.warningFlags).toEqual(['SALARY_STARTS_LATER']);
  });

  it('says nothing when no day falls before the salary', () => {
    const result = computePayroll({
      daysInMonth: 31,
      segments: [oneSegment({ monthlySalary: null }), oneSegment({ presentDays: 10, monthlySalary: '31000' })],
    });
    expect(result.payable).toBe('10000.00');
    expect(result.warningFlags).toEqual([]);
  });
});

describe('§5.5 edge case 4: joined mid-month', () => {
  it('excludes days before joining rather than counting them absent', () => {
    // Joined on the 16th of a 31-day month and worked every day since. Days 1–15 are
    // neither present nor absent — they are not the person's days at all.
    const result = computePayroll({
      daysInMonth: 31,
      segments: [oneSegment({ presentDays: 16, monthlySalary: '31000' })],
    });

    // 31000/31 = 1000/day × 16 days.
    expect(result.payable).toBe('16000.00');
    expect(result.warningFlags).toEqual([]);
  });
});

describe('§5.5 edge case 5: negative payable', () => {
  it('clamps to zero and flags it', () => {
    // A custom field can be a deduction. Without the clamp this is a negative payslip.
    const result = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({ presentDays: 2, monthlySalary: '31000', customAdditions: '-5000' }),
      ],
    });

    expect(result.payable).toBe('0.00');
    expect(result.warningFlags).toContain('NEGATIVE_PAYABLE_CLAMPED');
    // The real figure is still recorded, so the clamp is visible rather than silent.
    expect(present(result.breakdown.payableExact).startsWith('-3000')).toBe(true);
  });
});

describe('§5.5 edge case 6: weekends and holidays are PAID (formula version 2)', () => {
  /**
   * THE CASE THAT FORCED THE VERSION BUMP.
   *
   * Version 1 counted only worked days, so a 31-day month with 22 working days paid
   * 22/31 of the salary even when every one of them was attended — a monthly figure
   * that could never actually be received. Non-working days are already inside a
   * monthly salary; absences are what reduce it, not the calendar.
   */
  it('pays the full monthly salary for perfect attendance', () => {
    const result = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({
          presentDays: 22,
          weekOffDays: 8,
          holidayDays: 1,
          monthlySalary: '31000',
        }),
      ],
    });

    // 22 + 8 + 1 = 31 full days at 1000/day.
    expect(result.fullDays).toBe('31');
    expect(result.payable).toBe('31000.00');
    expect(result.presentDays).toBe('22');
    expect(result.weekOffDays).toBe('8');
    expect(result.holidayDays).toBe('1');
    expect(result.warningFlags).toEqual([]);
  });

  it('still deducts for absences — the calendar is paid, absence is not', () => {
    // Same month, but three working days were missed. Only those three come off.
    const result = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({
          presentDays: 19,
          weekOffDays: 8,
          holidayDays: 1,
          monthlySalary: '31000',
        }),
      ],
    });

    expect(result.fullDays).toBe('28');
    expect(result.payable).toBe('28000.00');
  });

  it('flags a month whose paid days exceed its length', () => {
    // The ceiling check has to count every paid category now, or a month paying more
    // days than it has would pass silently.
    const result = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({ presentDays: 25, weekOffDays: 8, holidayDays: 2, monthlySalary: '31000' }),
      ],
    });

    expect(result.warningFlags).toContain('ATTENDANCE_EXCEEDS_MONTH');
  });
});

// ---------------------------------------------------------------------------
// §5.4 — effective-dated salary
// ---------------------------------------------------------------------------

describe('§5.4 a mid-month raise splits the period', () => {
  it('computes days 1–15 at the old rate and 16–31 at the new one', () => {
    // The spec's own example. 31-day month, raise effective 16 July.
    // Old 31000 (1000/day) for 15 worked days, new 62000 (2000/day) for 16.
    const result = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({ days: 15, presentDays: 15, monthlySalary: '31000' }),
        oneSegment({ days: 16, presentDays: 16, monthlySalary: '62000' }),
      ],
    });

    // 15×1000 + 16×2000 = 15000 + 32000
    expect(result.payable).toBe('47000.00');
    expect(result.breakdown.perSegment).toHaveLength(2);
    expect(at(result.breakdown.perSegment, 0).unitSalary).toBe('1000');
    expect(at(result.breakdown.perSegment, 1).unitSalary).toBe('2000');
  });

  it('divides by the calendar month, not the segment length', () => {
    // The trap: dividing 31000 by a 15-day segment would pay 2066/day for the first
    // half and hand out roughly two months' salary for one month of work.
    const split = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({ days: 15, presentDays: 15, monthlySalary: '31000' }),
        oneSegment({ days: 16, presentDays: 16, monthlySalary: '31000' }),
      ],
    });
    const whole = computePayroll({
      daysInMonth: 31,
      segments: [oneSegment({ presentDays: 31, monthlySalary: '31000' })],
    });

    // Splitting a period without changing the salary must change nothing.
    expect(split.payable).toBe(whole.payable);
    expect(split.payable).toBe('31000.00');
  });

  it('applies each segment its own PF rate', () => {
    const result = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({ days: 15, presentDays: 15, monthlySalary: '31000', pfPercent: '0' }),
        oneSegment({ days: 16, presentDays: 16, monthlySalary: '31000', pfPercent: '12' }),
      ],
    });

    // PF applies only to the 16 days after the change: 16000 × 0.12 = 1920.
    expect(result.pfAmount).toBe('1920.00');
    expect(result.payable).toBe('29080.00');
  });

  it('does not pay the allowance twice across a split', () => {
    // Allowance is flat monthly and not prorated, so it is applied once — taken from
    // the row in force at the end of the period. Summing across segments would pay
    // it once per raise.
    const result = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({ days: 15, presentDays: 15, monthlySalary: '31000', allowance: '1000' }),
        oneSegment({ days: 16, presentDays: 16, monthlySalary: '31000', allowance: '2000' }),
      ],
    });

    expect(result.allowance).toBe('2000.00');
    expect(result.payable).toBe('33000.00');
  });
});

describe('buildSegments splits attendance at the raise date', () => {
  const attendance = new Map<string, 'present' | 'half_day' | 'paid_leave'>();
  for (let day = 1; day <= 31; day++) {
    attendance.set(`2026-07-${String(day).padStart(2, '0')}`, 'present');
  }

  it('puts each day on the correct side of the boundary', () => {
    const segments = buildSegments(
      '2026-07-01',
      '2026-07-31',
      [
        { effectiveFrom: '2026-01-01', monthlySalary: '31000', pfPercent: '0', allowance: '0', customAdditions: '0' },
        { effectiveFrom: '2026-07-16', monthlySalary: '62000', pfPercent: '0', allowance: '0', customAdditions: '0' },
      ],
      attendance,
    );

    expect(segments).toHaveLength(2);
    // Days 1–15 against the old row, 16–31 against the new one.
    expect(at(segments, 0).presentDays).toBe(15);
    expect(at(segments, 1).presentDays).toBe(16);
    expect(computePayroll({ daysInMonth: 31, segments }).payable).toBe('47000.00');
  });

  it('lets an earlier row cover the start of the period', () => {
    // A salary set in January is the salary in force on 1 July; the row does not have
    // to start inside the period.
    const segments = buildSegments(
      '2026-07-01',
      '2026-07-31',
      [{ effectiveFrom: '2026-01-01', monthlySalary: '31000', pfPercent: '0', allowance: '0', customAdditions: '0' }],
      attendance,
    );
    expect(segments).toHaveLength(1);
    expect(at(segments, 0).presentDays).toBe(31);
  });

  it('counts a half day in both present and half', () => {
    const mixed = new Map(attendance);
    mixed.set('2026-07-20', 'half_day');

    const segments = buildSegments(
      '2026-07-01',
      '2026-07-31',
      [{ effectiveFrom: '2026-01-01', monthlySalary: '31000', pfPercent: '0', allowance: '0', customAdditions: '0' }],
      mixed,
    );

    expect(at(segments, 0).presentDays).toBe(31);
    expect(at(segments, 0).halfDays).toBe(1);
    // 30 full days + one half: 30000 + 500.
    expect(computePayroll({ daysInMonth: 31, segments }).payable).toBe('30500.00');
  });
});

// ---------------------------------------------------------------------------

describe('helpers', () => {
  it('daysInMonth uses the real calendar length', () => {
    expect(daysInMonth('2026-07')).toBe(31);
    expect(daysInMonth('2026-02')).toBe(28);
    expect(daysInMonth('2028-02')).toBe(29); // leap
    expect(daysInMonth('2026-09')).toBe(30);
    // Century rule: 2100 is not a leap year.
    expect(daysInMonth('2100-02')).toBe(28);
  });

  it('clampPaidLeave caps at the monthly allowance', () => {
    expect(clampPaidLeave(3, 2)).toBe(2);
    expect(clampPaidLeave(1, 2)).toBe(1);
    expect(clampPaidLeave(0, 0)).toBe(0);
  });

  it('rejects an impossible month length rather than computing nonsense', () => {
    expect(() =>
      computePayroll({ daysInMonth: 30.5, segments: [oneSegment()] }),
    ).toThrow(/calendar month length/);
    // The classic bug this guards: hardcoding 30.
    expect(() => computePayroll({ daysInMonth: 0, segments: [oneSegment()] })).toThrow();
  });

  it('flags counts that exceed the month', () => {
    const result = computePayroll({
      daysInMonth: 28,
      segments: [oneSegment({ days: 28, presentDays: 30, monthlySalary: '28000' })],
    });
    expect(result.warningFlags).toContain('ATTENDANCE_EXCEEDS_MONTH');
  });
});

describe('the engine is genuinely pure', () => {
  it('returns the same result for the same input, every time', () => {
    const input = {
      daysInMonth: 31,
      segments: [
        oneSegment({ presentDays: 24, halfDays: 2, paidLeaveDays: 1, monthlySalary: '30000', pfPercent: '12', allowance: '1500' }),
      ],
    };
    const first = computePayroll(input);
    const second = computePayroll(structuredClone(input));
    expect(second).toEqual(first);
  });

  it('does not mutate its input', () => {
    const input = {
      daysInMonth: 31,
      segments: [oneSegment({ presentDays: 10, monthlySalary: '30000' })],
    };
    const snapshot = structuredClone(input);
    computePayroll(input);
    expect(input).toEqual(snapshot);
  });
});

/**
 * FORMULA VERSION 3 — approved overtime is paid.
 *
 * Two rates, and the by-salary one is the interesting case: it divides THE DAY'S OWN
 * full-day length into the daily rate, so a seven-hour shift's hour is worth more than an
 * eight-hour shift's from the same monthly salary. PF stays on gross earned; overtime is
 * extra pay outside it.
 */
describe('FORMULA_VERSION 3: approved overtime is paid', () => {
  // 31,000 over 31 days: a daily rate of exactly 1,000, so every figure below is legible.
  const base = { days: 31, presentDays: 1, monthlySalary: '31000' };

  it('prices a flat rate per hour', () => {
    const result = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({
          ...base,
          overtimeRate: '100.00',
          overtimeDays: [{ minutes: 90, fullDayMinutes: 480 }],
        }),
      ],
    });
    expect(result.overtimeMinutes).toBe(90);
    expect(result.overtimePay).toBe('150.00');
    expect(result.payable).toBe('1150.00');
    expect(result.formulaVersion).toBe(4);
  });

  it('derives the rate from the salary and the day’s own full-day length', () => {
    const eightHour = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({ ...base, overtimeRate: null, overtimeDays: [{ minutes: 120, fullDayMinutes: 480 }] }),
      ],
    });
    // 1,000 a day over eight hours is 125 an hour; two hours is 250.
    expect(eightHour.overtimePay).toBe('250.00');

    const sevenHour = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({ ...base, overtimeDays: [{ minutes: 120, fullDayMinutes: 420 }] }),
      ],
    });
    // The same two hours on a seven-hour day: 1,000 ÷ 7 × 2 = 285.714…, rounded once.
    expect(sevenHour.overtimePay).toBe('285.71');
    expect(sevenHour.payable).toBe('1285.71');
  });

  it('keeps PF on gross earned, not on overtime', () => {
    const result = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({
          ...base,
          pfPercent: '12',
          overtimeDays: [{ minutes: 120, fullDayMinutes: 480 }],
        }),
      ],
    });
    expect(result.pfAmount).toBe('120.00'); // 12% of 1,000, untouched by the 250
    expect(result.payable).toBe('1130.00'); // 1,000 + 250 − 120
  });

  it('pays nothing, and reports null, when no salary is set — even under a flat rate', () => {
    const result = computePayroll({
      daysInMonth: 31,
      segments: [
        oneSegment({
          ...base,
          monthlySalary: null,
          overtimeRate: '100.00',
          overtimeDays: [{ minutes: 60, fullDayMinutes: 480 }],
        }),
      ],
    });
    expect(result.payable).toBeNull();
    expect(result.overtimePay).toBe('0.00');
    // The minutes are still a fact about the month.
    expect(result.overtimeMinutes).toBe(60);
  });

  it('attributes each overtime day to the pay record in force on it', () => {
    const segments = buildSegments(
      '2026-07-01',
      '2026-07-31',
      [
        { effectiveFrom: '2026-01-01', monthlySalary: '31000', pfPercent: '0', allowance: '0', customAdditions: '0', overtimeRate: null },
        { effectiveFrom: '2026-07-16', monthlySalary: '31000', pfPercent: '0', allowance: '0', customAdditions: '0', overtimeRate: '200.00' },
      ],
      new Map(),
      new Map([
        ['2026-07-10', { minutes: 60, fullDayMinutes: 480 }],
        ['2026-07-20', { minutes: 60, fullDayMinutes: 480 }],
      ]),
    );
    expect(at(segments, 0).overtimeDays).toEqual([{ minutes: 60, fullDayMinutes: 480 }]);
    expect(at(segments, 0).overtimeRate).toBeNull();
    expect(at(segments, 1).overtimeDays).toEqual([{ minutes: 60, fullDayMinutes: 480 }]);
    expect(at(segments, 1).overtimeRate).toBe('200.00');

    const result = computePayroll({ daysInMonth: 31, segments });
    // One hour by salary (31,000 ÷ 31 ÷ 8 = 125) plus one hour at the new flat 200.
    expect(result.overtimePay).toBe('325.00');
    expect(result.overtimeMinutes).toBe(120);
  });
});

// ---------------------------------------------------------------------------
// The salary screens' day-by-day list
// ---------------------------------------------------------------------------

describe('earnedByDay', () => {
  const pay = (effectiveFrom: string, monthlySalary: string) => ({
    effectiveFrom,
    monthlySalary,
    pfPercent: '12',
    allowance: '1500',
    customAdditions: '0',
  });
  const amounts = (days: ReturnType<typeof earnedByDay>) => days.map((d) => [d.date, d.kind, d.amount]);

  it('pays each day its share, half for a half day, in date order', () => {
    const days = earnedByDay(31, [pay('2026-01-01', '31000')], new Map([
      ['2026-07-03', 'half_day'],
      ['2026-07-01', 'present'],
      ['2026-07-05', 'week_off'],
    ]));
    expect(amounts(days)).toEqual([
      ['2026-07-01', 'present', '1000.00'],
      ['2026-07-03', 'half_day', '500.00'],
      ['2026-07-05', 'week_off', '1000.00'],
    ]);
  });

  it('uses the salary in force on that day', () => {
    const days = earnedByDay(31, [pay('2026-01-01', '31000'), pay('2026-07-16', '62000')], new Map([
      ['2026-07-15', 'present'],
      ['2026-07-16', 'present'],
    ]));
    expect(days.map((d) => d.amount)).toEqual(['1000.00', '2000.00']);
  });

  it('has no amount for a day before the salary was set', () => {
    const days = earnedByDay(31, [{ ...pay('2026-04-07', '0'), monthlySalary: null }, pay('2026-07-16', '31000')], new Map([
      ['2026-07-15', 'present'],
      ['2026-07-16', 'present'],
    ]));
    expect(days.map((d) => d.amount)).toEqual([null, '1000.00']);
  });

  it('adds approved overtime, also on a day with no pay of its own', () => {
    const days = earnedByDay(
      31,
      [{ ...pay('2026-01-01', '31000'), overtimeRate: '100' }],
      new Map([['2026-07-01', 'present']]),
      new Map([
        ['2026-07-01', { minutes: 60, fullDayMinutes: 480 }],
        ['2026-07-02', { minutes: 30, fullDayMinutes: 480 }],
      ]),
    );
    expect(amounts(days)).toEqual([
      ['2026-07-01', 'present', '1100.00'],
      ['2026-07-02', null, '50.00'],
    ]);
  });

  it('adds up to the month, within a paisa a day', () => {
    const statuses = new Map(
      Array.from({ length: 24 }, (_, i) => [`2026-07-${String(i + 1).padStart(2, '0')}`, 'present'] as const),
    );
    const sum = earnedByDay(31, [pay('2026-01-01', '30000')], statuses).reduce((n, d) => n + Number(d.amount), 0);
    const month = computePayroll({
      daysInMonth: 31,
      segments: buildSegments('2026-07-01', '2026-07-31', [pay('2026-01-01', '30000')], statuses),
    });
    expect(Math.abs(sum - Number(month.grossEarned))).toBeLessThan(0.24);
  });
});

import { describe, expect, it } from 'vitest';
import { amountInWords, slipFigures } from '../lib/payslip';
import type { SalaryMonth, SalaryTotals } from '../components/console/SalaryBreakdown';

/**
 * A salary slip is a sum somebody will check with a calculator. The claim worth pinning
 * is that gross earnings less total deductions is always the payable printed below them.
 */

const month = (over: Partial<SalaryMonth> = {}): SalaryMonth => ({
  period: '2026-10',
  from: '2026-10-01',
  to: '2026-10-31',
  daysInMonth: 31,
  presentDays: 22,
  halfDays: 0,
  absentDays: 4,
  leaveDays: 0,
  paidLeaveDays: 0,
  weekOffDays: 4,
  holidayDays: 1,
  monthlySalary: '30000.00',
  pfPercent: '12.00',
  allowance: '1000.00',
  overtimeMinutes: 0,
  overtimePay: '0.00',
  overtimeRate: null,
  unitSalary: '967.7419354838709677',
  fullDays: '27',
  grossEarned: '26129.03',
  pfAmount: '3135.48',
  payable: '23993.55',
  warningFlags: [],
  ...over,
});

const figures = (months: SalaryMonth[], payable: string | null) =>
  slipFigures({ months, totals: { payable } as SalaryTotals });

const paise = (amount: string) => Math.round(Number(amount) * 100);
const balances = (f: ReturnType<typeof slipFigures>) =>
  f !== null && paise(f.gross) - paise(f.totalDeductions) === paise(f.net);

describe('slipFigures', () => {
  it('sets a month out as earnings against deductions', () => {
    const f = figures([month()], '23993.55');
    expect(f).toEqual({
      earnings: { salary: '26129.03', allowance: '1000.00', overtime: '0.00', other: null },
      gross: '27129.03',
      deductions: { pf: '3135.48', other: null },
      totalDeductions: '3135.48',
      net: '23993.55',
      pfPercent: '12',
      clamped: false,
    });
    expect(balances(f)).toBe(true);
  });

  it('absorbs a paisa of rounding in the gross rather than printing a wrong sum', () => {
    const f = figures([month({ payable: '23993.56' })], '23993.56');
    expect(f?.gross).toBe('27129.04');
    expect(f?.earnings.other).toBeNull();
    expect(balances(f)).toBe(true);
  });

  it('gives a custom amount on the pay record a line of its own, either way', () => {
    const added = figures([month({ payable: '24493.55' })], '24493.55');
    expect(added?.earnings.other).toBe('500.00');
    expect(balances(added)).toBe(true);

    const taken = figures([month({ payable: '23493.55' })], '23493.55');
    expect(taken?.deductions.other).toBe('500.00');
    expect(taken?.totalDeductions).toBe('3635.48');
    expect(balances(taken)).toBe(true);
  });

  it('leaves out a month with no salary set, allowance and all', () => {
    const unset = month({
      monthlySalary: null,
      payable: null,
      grossEarned: '0.00',
      pfAmount: '0.00',
    });
    const f = figures([month(), unset], '23993.55');
    expect(f?.earnings.allowance).toBe('1000.00');
    expect(balances(f)).toBe(true);
  });

  it('names no PF rate when it changed partway', () => {
    const f = figures([month(), month({ pfPercent: '10' })], '47987.10');
    expect(f?.pfPercent).toBeNull();
  });

  it('does not invent an earning for a payable held at zero', () => {
    const held = month({ payable: '0.00', warningFlags: ['NEGATIVE_PAYABLE_CLAMPED'] });
    const f = figures([held], '0.00');
    expect(f?.clamped).toBe(true);
    expect(f?.earnings.other).toBeNull();
    expect(f?.gross).toBe('27129.03');
  });

  it('has nothing to total when no salary was ever set', () => {
    expect(figures([month({ payable: null })], null)).toBeNull();
  });
});

describe('amountInWords', () => {
  it.each([
    ['0.00', 'Rupees Zero Only'],
    ['0.05', 'Rupees Zero and Five Paise Only'],
    ['15.00', 'Rupees Fifteen Only'],
    ['20.00', 'Rupees Twenty Only'],
    ['100.00', 'Rupees One Hundred Only'],
    [
      '23993.55',
      'Rupees Twenty Three Thousand Nine Hundred Ninety Three and Fifty Five Paise Only',
    ],
    ['100005.50', 'Rupees One Lakh Five and Fifty Paise Only'],
    [
      '12345678.00',
      'Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight Only',
    ],
  ])('%s', (amount, expected) => {
    expect(amountInWords(amount)).toBe(expected);
  });
});

import { describe, expect, it } from 'vitest';
import { compensationInForce, hourlyBySalary } from '../lib/compensation';

const row = (effectiveFrom: string, pfPercent: string) => ({ effectiveFrom, pfPercent });

describe('compensationInForce', () => {
  it('returns the latest row that has already started', () => {
    // Newest first, as the API orders them.
    const history = [row('2026-12-01', '0'), row('2026-06-01', '12'), row('2026-01-01', '10')];
    expect(compensationInForce(history, '2026-11-26')?.pfPercent).toBe('12');
  });

  it('counts a row starting today as in force', () => {
    const history = [row('2026-11-26', '8'), row('2026-01-01', '10')];
    expect(compensationInForce(history, '2026-11-26')?.pfPercent).toBe('8');
  });

  it('falls back to a future-dated row rather than to nothing', () => {
    const history = [row('2027-01-01', '12')];
    expect(compensationInForce(history, '2026-11-26')?.pfPercent).toBe('12');
  });

  it('is null for an empty history', () => {
    expect(compensationInForce([], '2026-11-26')).toBeNull();
  });
});

describe('hourlyBySalary', () => {
  it('spreads the monthly figure over the month the company is in', () => {
    // 30,000 over November (30 days) at 8h a day = 125.00 an hour.
    expect(hourlyBySalary('30000', 480, '2026-11-26')).toBe('125.00');
    // The same salary in a 31-day month is a little less.
    expect(hourlyBySalary('30000', 480, '2026-12-05')).toBe('120.97');
  });

  it('uses the company date, not the browser clock', () => {
    // February: 28 days. A browser still on 31 January would have divided by 31.
    expect(hourlyBySalary('28000', 480, '2026-02-01')).toBe('125.00');
  });

  it('is null without a usable salary', () => {
    expect(hourlyBySalary('', 480, '2026-11-26')).toBeNull();
    expect(hourlyBySalary('0', 480, '2026-11-26')).toBeNull();
    expect(hourlyBySalary('abc', 480, '2026-11-26')).toBeNull();
  });

  it('treats a nonsense full-day length as eight hours', () => {
    expect(hourlyBySalary('30000', 0, '2026-11-26')).toBe('125.00');
  });

  it('is null for a malformed date', () => {
    expect(hourlyBySalary('30000', 480, 'Nov')).toBeNull();
  });
});

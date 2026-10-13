/**
 * The date arithmetic behind a subscription's next expiry (0037).
 *
 * The form offers these dates and the owner usually accepts them, so a wrong one is a
 * renewal recorded against a day nobody chose. The cases that matter are the calendar's
 * awkward ones: the end of a short month, the leap day, and a count that runs across the
 * year.
 */

import { describe, expect, it } from 'vitest';
import { addCycle, cycleMonths, suggestedRenewalExpiry } from '@liveattendance/shared';

describe('one billing period on', () => {
  it('adds any number of months', () => {
    expect(addCycle('2026-10-12', 'monthly', 1)).toBe('2026-11-12');
    expect(addCycle('2026-10-12', 'monthly', 2)).toBe('2026-12-12');
    expect(addCycle('2026-10-12', 'monthly', 5)).toBe('2027-03-12');
    expect(addCycle('2026-10-12', 'monthly', 27)).toBe('2029-01-12');
  });

  it('adds any number of years', () => {
    expect(addCycle('2026-10-12', 'yearly', 1)).toBe('2027-10-12');
    expect(addCycle('2026-10-12', 'yearly', 3)).toBe('2029-10-12');
  });

  it('lands on the last day of a shorter month rather than spilling into the next', () => {
    expect(addCycle('2026-01-31', 'monthly', 1)).toBe('2026-02-28');
    expect(addCycle('2027-12-31', 'monthly', 2)).toBe('2028-02-29');
    expect(addCycle('2026-08-31', 'monthly', 1)).toBe('2026-09-30');
  });

  it('moves a leap day to 28 February in a year that has none', () => {
    expect(addCycle('2024-02-29', 'yearly', 1)).toBe('2025-02-28');
    expect(addCycle('2024-02-29', 'yearly', 4)).toBe('2028-02-29');
  });

  it('has no next date for a one-time purchase or pay-per-use', () => {
    expect(addCycle('2026-10-12', 'one_time', 1)).toBeNull();
    expect(addCycle('2026-10-12', 'pay_per_use', 1)).toBeNull();
  });

  it('counts the months in a period, for the yearly cost', () => {
    expect(cycleMonths('monthly', 3)).toBe(3);
    expect(cycleMonths('yearly', 2)).toBe(24);
    expect(cycleMonths('one_time', 1)).toBeNull();
    expect(cycleMonths('pay_per_use', 1)).toBeNull();
  });
});

describe('the renewal the form suggests', () => {
  const today = '2026-10-12';

  it('runs on from the current expiry while it is still in force', () => {
    expect(suggestedRenewalExpiry('2026-10-20', 'yearly', 2, today)).toBe('2028-10-20');
  });

  it('runs from today once it has lapsed', () => {
    expect(suggestedRenewalExpiry('2026-09-01', 'monthly', 3, today)).toBe('2027-01-12');
    expect(suggestedRenewalExpiry(null, 'monthly', 1, today)).toBe('2026-11-12');
  });

  it('suggests nothing for a cycle with no term', () => {
    expect(suggestedRenewalExpiry('2027-01-01', 'pay_per_use', 1, today)).toBeNull();
  });
});

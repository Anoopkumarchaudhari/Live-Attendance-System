import { describe, expect, it } from 'vitest';
import {
  formatDate,
  formatDateTime,
  weekdayName,
  weekdayOf,
} from '../lib/dates';

/**
 * One date format across both consoles, and a weekday that is right everywhere.
 *
 * These are cheap to test and expensive to get wrong: a date is the one field on these
 * screens that can be WRONG WITHOUT LOOKING WRONG. 08-05-2026 for the fifth of August is
 * a real date in the same month, and nobody reading a payslip would think to question it.
 */

describe('formatDate', () => {
  it('writes a calendar day as dd-mm-yyyy', () => {
    expect(formatDate('2026-08-05')).toBe('05-08-2026');
    expect(formatDate('2026-12-31')).toBe('31-12-2026');
    // Zero-padded, always: an unpadded 5-8-2026 breaks the tabular alignment every
    // attendance column is built on.
    expect(formatDate('2026-01-01')).toBe('01-01-2026');
  });

  /**
   * A CALENDAR DAY IS NOT AN INSTANT. '2026-08-05' is the fifth of August in every zone
   * on earth, so no conversion may be applied to it — the same string must come back
   * whatever the host or the company is set to, or a whole month of attendance rows
   * shifts by a day for anyone west of UTC.
   */
  it('never shifts a calendar day, whatever zone is passed', () => {
    expect(formatDate('2026-08-05', 'Pacific/Kiritimati')).toBe('05-08-2026');
    expect(formatDate('2026-08-05', 'America/Los_Angeles')).toBe('05-08-2026');
    expect(formatDate('2026-08-05', 'Asia/Kolkata')).toBe('05-08-2026');
  });

  /** An instant genuinely has a zone, and 00:30 IST is still the 4th in UTC. */
  it('resolves an instant in the zone it is given', () => {
    const justAfterMidnightIST = '2026-08-04T19:00:00Z';
    expect(formatDate(justAfterMidnightIST, 'Asia/Kolkata')).toBe('05-08-2026');
    expect(formatDate(justAfterMidnightIST, 'UTC')).toBe('04-08-2026');
  });

  it('shows an em dash for nothing, never a placeholder date', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDate(undefined)).toBe('—');
    expect(formatDate('')).toBe('—');
  });

  it('returns unparseable input untouched rather than "Invalid Date"', () => {
    expect(formatDate('not a date')).toBe('not a date');
  });
});

describe('formatDateTime', () => {
  it('writes dd-mm-yyyy HH:mm in 24-hour time', () => {
    expect(formatDateTime('2026-08-05T09:12:00Z', 'UTC')).toBe('05-08-2026 09:12');
    // 18:30 UTC is 00:00 the next day in IST — the date has to move with the time.
    expect(formatDateTime('2026-08-04T18:30:00Z', 'Asia/Kolkata')).toBe('05-08-2026 00:00');
  });

  it('shows an em dash for nothing', () => {
    expect(formatDateTime(null)).toBe('—');
  });
});

describe('weekdayOf / weekdayName', () => {
  it('names the day a calendar date fell on', () => {
    // 2026-08-02 is a Sunday and 2026-07-29 a Wednesday. Everywhere.
    expect(weekdayOf('2026-08-02')).toBe(0);
    expect(weekdayName('2026-08-02')).toBe('Sunday');
    expect(weekdayOf('2026-07-29')).toBe(3);
    expect(weekdayName('2026-07-29')).toBe('Wednesday');
    expect(weekdayName('2026-08-01')).toBe('Saturday');
  });

  /**
   * REGRESSION GUARD. `new Date('2026-08-02')` is midnight UTC, which is still the 1st
   * of August in any negative-offset zone — read with getDay() rather than getUTCDay(),
   * every cell in the calendar would be labelled with the previous day's name, and the
   * grid would be one column out without anything looking broken.
   */
  it('is computed from the date parts, not from a local-time parse', () => {
    expect(weekdayOf('2026-08-02')).toBe(new Date(Date.UTC(2026, 7, 2)).getUTCDay());
  });
});

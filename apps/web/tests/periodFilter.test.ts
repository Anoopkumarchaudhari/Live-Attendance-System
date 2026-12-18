import { describe, expect, it } from 'vitest';
import {
  dayPeriod,
  isDateValue,
  isMonthValue,
  isQueryablePeriod,
  monthPeriod,
  periodOf,
  periodQuery,
  todayPeriod,
  yearPeriod,
} from '../components/console/PeriodFilter';

/**
 * The native month and date controls promise a shape and, on desktop Firefox and
 * Safari, do not keep it: `type="month"` is a free text box there. These are the checks
 * that stand between a half-typed "2026-1" and a request the server can only refuse.
 */
describe('isMonthValue / isDateValue', () => {
  it('accepts what the controls are supposed to produce', () => {
    expect(isMonthValue('2026-11')).toBe(true);
    expect(isMonthValue('2026-01')).toBe(true);
    expect(isDateValue('2026-11-26')).toBe(true);
    expect(isDateValue('2026-02-29')).toBe(true);
  });

  it('refuses the shapes a free text box produces', () => {
    expect(isMonthValue('2026-13')).toBe(false);
    expect(isMonthValue('Nov')).toBe(false);
    expect(isMonthValue('2026-1')).toBe(false);
    expect(isMonthValue('')).toBe(false);
    expect(isDateValue('2026-11-32')).toBe(false);
    expect(isDateValue('26-11-2026')).toBe(false);
    expect(isDateValue('2026-11')).toBe(false);
  });
});

/**
 * `periodOf` is the inverse of the four period constructors, and it is what lets the
 * SERVER own the default span while the control still opens on the right mode.
 *
 * Its failure mode is quiet: get it wrong and the filter shows "Custom" with two date
 * boxes over a range nobody chose, which reads as somebody having left the screen in a
 * odd state rather than as a default.
 */

const TODAY = '2026-08-08';

describe('periodOf', () => {
  it('recognises a whole month, which is what /me/attendance now defaults to', () => {
    const august = monthPeriod('2026-08');
    expect(periodOf(august.from, august.to)).toEqual(august);
    expect(periodOf(august.from, august.to).mode).toBe('month');
  });

  it('recognises a short month, so February is not read as a custom range', () => {
    const february = monthPeriod('2026-02');
    expect(february.to).toBe('2026-02-28');
    expect(periodOf(february.from, february.to).mode).toBe('month');
  });

  it('recognises a whole year', () => {
    const year = yearPeriod('2026');
    expect(periodOf(year.from, year.to)).toEqual(year);
  });

  it('recognises today as a day', () => {
    expect(periodOf(TODAY, TODAY)).toEqual(todayPeriod(TODAY));
    expect(todayPeriod(TODAY).mode).toBe('day');
  });

  it('calls any other single day a day too, never a custom range', () => {
    /*
     * Day has a date box of its own, so a one-day span is always that mode — the
     * server's default of "today" and a hand-picked Tuesday come up on the same
     * control, with the date box saying which.
     */
    const period = periodOf('2026-08-04', '2026-08-04');
    expect(period).toEqual(dayPeriod('2026-08-04'));
    expect(period.mode).toBe('day');
    expect(period.from).toBe('2026-08-04');
    expect(period.to).toBe('2026-08-04');
  });

  it('falls back to custom for a range that is neither', () => {
    // The old six-day default, and any hand-picked span.
    expect(periodOf('2026-08-03', '2026-08-08').mode).toBe('custom');
    // A month-length range that does not start on the 1st is not a month.
    expect(periodOf('2026-08-02', '2026-08-31').mode).toBe('custom');
    // A full month's start with the wrong end is not one either.
    expect(periodOf('2026-08-01', '2026-08-30').mode).toBe('custom');
  });

  it('round-trips every constructor it is the inverse of', () => {
    for (const built of [
      todayPeriod(TODAY),
      dayPeriod('2026-02-29'),
      monthPeriod('2026-01'),
      monthPeriod('2024-02'), // a leap February
      monthPeriod('2026-12'),
      yearPeriod('2025'),
    ]) {
      expect(periodOf(built.from, built.to)).toEqual(built);
    }
  });
});

/**
 * WHY THIS EXISTS: `<input type="date">` commits on every digit.
 *
 * Typing "21" into the day box passes through the 2nd on the way to the 21st. With the
 * other end of the range already on the 21st, that intermediate value is a range ending
 * before it starts — and the page used to send it straight to a server whose only
 * possible reply is "the start date must not be after the end date". The person was
 * told off for typing the first half of a number, and could not get to the second half
 * without reading an error first.
 */
describe('periodQuery', () => {
  it("asks for nothing while a date is half-typed", () => {
    // What the box holds after the first digit of "21", with To already on the 21st.
    const midTyping = { mode: 'custom' as const, from: '2026-08-21', to: '2026-08-02' };
    expect(isQueryablePeriod(midTyping)).toBe(false);
    // null is useApi's "do not fetch", which holds the rows already on screen.
    expect(periodQuery(midTyping)).toBeNull();
  });

  it('asks again the moment the second digit lands', () => {
    const finished = { mode: 'custom' as const, from: '2026-08-21', to: '2026-08-21' };
    expect(periodQuery(finished)).toBe('?from=2026-08-21&to=2026-08-21');
  });

  /**
   * The two ways of having no range mean OPPOSITE things, and collapsing them either
   * suppresses the very first load or fires a request the server must refuse.
   */
  it('distinguishes "no period yet" from "a period that makes no sense"', () => {
    expect(periodQuery(null)).toBe('');
    expect(periodQuery({ mode: 'custom', from: '2026-08-21', to: '2026-08-02' })).toBeNull();
  });

  it('passes every ordinary range straight through', () => {
    expect(periodQuery(todayPeriod('2026-08-08'))).toBe(
      '?from=2026-08-08&to=2026-08-08',
    );
    expect(periodQuery(dayPeriod('2026-08-04'))).toBe(
      '?from=2026-08-04&to=2026-08-04',
    );
    expect(periodQuery(monthPeriod('2026-02'))).toBe(
      '?from=2026-02-01&to=2026-02-28',
    );
    expect(periodQuery(yearPeriod('2026'))).toBe('?from=2026-01-01&to=2026-12-31');
  });
});

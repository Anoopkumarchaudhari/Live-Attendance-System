import { describe, expect, it } from 'vitest';
import {
  monthPeriod,
  periodOf,
  todayPeriod,
  yearPeriod,
} from '../components/console/PeriodFilter';

/**
 * `periodOf` is the inverse of the four period constructors, and it is what lets the
 * SERVER own the default span while the control still opens on the right segment.
 *
 * Its failure mode is quiet: get it wrong and the filter shows "Custom" with two date
 * boxes over a range nobody chose, which reads as somebody having left the screen in a
 * odd state rather than as a default.
 */

const TODAY = '2026-08-08';

describe('periodOf', () => {
  it('recognises a whole month, which is what /me/attendance now defaults to', () => {
    const august = monthPeriod('2026-08');
    expect(periodOf(august.from, august.to, TODAY)).toEqual(august);
    expect(periodOf(august.from, august.to, TODAY).mode).toBe('month');
  });

  it('recognises a short month, so February is not read as a custom range', () => {
    const february = monthPeriod('2026-02');
    expect(february.to).toBe('2026-02-28');
    expect(periodOf(february.from, february.to, TODAY).mode).toBe('month');
  });

  it('recognises a whole year', () => {
    const year = yearPeriod('2026');
    expect(periodOf(year.from, year.to, TODAY)).toEqual(year);
  });

  it('recognises today', () => {
    expect(periodOf(TODAY, TODAY, TODAY)).toEqual(todayPeriod(TODAY));
  });

  it('calls a single day that is NOT today a custom range', () => {
    /*
     * The Today segment means "the company's current day". Labelling some other single
     * date with it would leave the control claiming a day the table is not showing —
     * and the moment the date rolled over, silently changing which.
     */
    const period = periodOf('2026-08-04', '2026-08-04', TODAY);
    expect(period.mode).toBe('custom');
    expect(period.from).toBe('2026-08-04');
  });

  it('falls back to custom for a range that is neither', () => {
    // The old six-day default, and any hand-picked span.
    expect(periodOf('2026-08-03', '2026-08-08', TODAY).mode).toBe('custom');
    // A month-length range that does not start on the 1st is not a month.
    expect(periodOf('2026-08-02', '2026-08-31', TODAY).mode).toBe('custom');
    // A full month's start with the wrong end is not one either.
    expect(periodOf('2026-08-01', '2026-08-30', TODAY).mode).toBe('custom');
  });

  it('round-trips every constructor it is the inverse of', () => {
    for (const built of [
      todayPeriod(TODAY),
      monthPeriod('2026-01'),
      monthPeriod('2024-02'), // a leap February
      monthPeriod('2026-12'),
      yearPeriod('2025'),
    ]) {
      expect(periodOf(built.from, built.to, TODAY)).toEqual(built);
    }
  });
});

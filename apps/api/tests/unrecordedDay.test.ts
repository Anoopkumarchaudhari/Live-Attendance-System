/**
 * What a day with no attendance row is.
 *
 * The rule has to be the nightly absence job's, clause for clause, or a calendar would
 * say this afternoon something the table will not say tonight. Each case below is one of
 * that job's clauses, plus the two days it never touches and that must NOT be drawn as
 * absences: the ones before somebody joined, and the ones still to come.
 */

import { describe, expect, it } from 'vitest';
import { unrecordedDay } from '../src/services/attendance.service.js';

/** A plain working day, mid-month, for somebody who has been here since the 1st. */
const day = (over: Partial<Parameters<typeof unrecordedDay>[0]> = {}) => ({
  date: '2026-10-07',
  today: '2026-10-08',
  joiningDate: '2026-10-01',
  isWeekOff: false,
  isHoliday: false,
  onLeave: false,
  ...over,
});

describe('a day with nothing recorded', () => {
  it('is an ABSENCE on a working day the person was expected on', () => {
    expect(unrecordedDay(day())).toBe('absent');
  });

  it('is an absence today as well — the job marks today at a quarter past midnight', () => {
    expect(unrecordedDay(day({ date: '2026-10-08' }))).toBe('absent');
  });

  it('is an absence on the very day they joined', () => {
    expect(unrecordedDay(day({ date: '2026-10-01' }))).toBe('absent');
  });
});

describe('the days that are NOT absences', () => {
  it('a day before they joined', () => {
    // Somebody who joined on the 8th was not absent on the 7th.
    expect(unrecordedDay(day({ joiningDate: '2026-10-08' }))).toBe('before_joining');
  });

  it('any day, for an account with no joining date at all', () => {
    expect(unrecordedDay(day({ joiningDate: null }))).toBe('before_joining');
  });

  it('a day that has not happened yet', () => {
    expect(unrecordedDay(day({ date: '2026-10-09' }))).toBe('upcoming');
  });

  it('a day still to come is upcoming even before the joining date', () => {
    // "Not happened" is the stronger statement, and the one a blank cell should make.
    expect(unrecordedDay(day({ date: '2026-10-20', joiningDate: '2026-10-25' }))).toBe(
      'upcoming',
    );
  });

  it('a day covered by approved leave', () => {
    expect(unrecordedDay(day({ onLeave: true }))).toBe('leave');
  });

  it('a week off or a holiday is its own explanation', () => {
    expect(unrecordedDay(day({ isWeekOff: true }))).toBeNull();
    expect(unrecordedDay(day({ isHoliday: true }))).toBeNull();
    // And leave on a week off is still a week off: it was never a working day to take.
    expect(unrecordedDay(day({ isWeekOff: true, onLeave: true }))).toBeNull();
  });

  it('a week off before joining is still "before joining", not a day off they had', () => {
    expect(unrecordedDay(day({ isWeekOff: true, joiningDate: '2026-10-08' }))).toBe(
      'before_joining',
    );
  });
});

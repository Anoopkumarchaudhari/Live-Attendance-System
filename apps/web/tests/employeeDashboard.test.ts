/** What an employee's dashboard works out from their own days. */

import { describe, expect, it } from 'vitest';
import { hoursPoints, needsCheckIn, ownSums, type OwnDay } from '../lib/employeeDashboard';

const TODAY = '2026-12-16';

const day = (date: string, over: Partial<OwnDay> = {}): OwnDay => ({
  date,
  dayStatus: 'present',
  isWeekOff: false,
  holidayName: null,
  ...over,
});

describe('is there a check-in to do', () => {
  const today = (over: Partial<OwnDay>) => needsCheckIn([day(TODAY, over)], TODAY);

  it('yes on a working day with nothing recorded — every row says absent from midnight', () => {
    expect(today({ dayStatus: 'absent' })).toBe(true);
    expect(today({ dayStatus: null, unrecorded: 'upcoming' })).toBe(true);
  });

  it('no once they are in, even where the rules call the day an absence', () => {
    expect(today({ dayStatus: 'absent', firstIn: `${TODAY}T09:00:00Z` })).toBe(false);
  });

  it('no on leave, a week off, a holiday, or before they joined', () => {
    expect(today({ dayStatus: 'leave' })).toBe(false);
    expect(today({ dayStatus: null, unrecorded: 'leave' })).toBe(false);
    expect(today({ dayStatus: null, unrecorded: 'before_joining' })).toBe(false);
    expect(today({ dayStatus: 'absent', isWeekOff: true })).toBe(false);
    expect(today({ dayStatus: 'absent', holidayName: 'Diwali' })).toBe(false);
  });

  it('says nothing when the period on screen does not hold today', () => {
    expect(needsCheckIn([day('2026-11-30', { dayStatus: 'absent' })], TODAY)).toBe(false);
  });
});

describe('hours', () => {
  it('adds up the late days and the minutes', () => {
    expect(
      ownSums([
        day('2026-12-01', { workedMinutes: 480, isLate: true }),
        day('2026-12-02', { workedMinutes: 500 }),
        day('2026-12-03'),
      ]),
    ).toEqual({ lateDays: 1, workedMinutes: 980 });
  });

  it('draws finished days only: an absence as zero, days off not at all', () => {
    const points = hoursPoints(
      [
        day('2026-12-10', { workedMinutes: 480 }),
        day('2026-12-11', { dayStatus: 'absent' }),
        day('2026-12-12', { dayStatus: 'leave' }),
        day('2026-12-13', { dayStatus: null, isWeekOff: true }),
        day(TODAY, { workedMinutes: 120 }),
      ],
      TODAY,
    );
    expect(points.map((p) => [p.date, p.minutes])).toEqual([
      ['2026-12-10', 480],
      ['2026-12-11', 0],
    ]);
  });

  it('keeps a week off that was worked, and overtime inside the total', () => {
    const [point] = hoursPoints(
      [day('2026-12-13', { isWeekOff: true, workedMinutes: 200, overtimeMinutes: 300 })],
      TODAY,
    );
    expect(point).toEqual({ date: '2026-12-13', minutes: 200, overtime: 200 });
  });
});

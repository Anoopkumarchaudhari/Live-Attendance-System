/**
 * The owner's month calendar — what a day's numbers mean.
 *
 * The rule under test replaced "a day is the colour of the worst thing on it", so the
 * cases that matter are the ones that rule got wrong: one absence in a large company,
 * leave that was agreed to, and a today that has barely started.
 */

import { describe, expect, it } from 'vitest';
import {
  bandOf,
  compact,
  shares,
  shiftMonth,
  summarise,
  upcomingItems,
  viewOf,
  weakestWeekday,
  weekdayRates,
  type CalendarDay,
} from '../lib/monthCalendar';

const TODAY = '2026-10-08';

const day = (date: string, over: Partial<CalendarDay> = {}): CalendarDay => ({
  date,
  present: 0,
  halfDay: 0,
  absent: 0,
  leave: 0,
  isWeekOff: false,
  holidayName: null,
  ...over,
});

describe('a day is its attendance rate', () => {
  it('one absence in four hundred is a good day, not a red one', () => {
    const view = viewOf(day('2026-10-05', { present: 399, absent: 1 }), TODAY);
    expect(view.rate).toBe(100);
    expect(view.band).toBe('good');
  });

  it('counts a half day as having come in', () => {
    const view = viewOf(day('2026-10-05', { present: 8, halfDay: 2 }), TODAY);
    expect(view.attended).toBe(10);
    expect(view.rate).toBe(100);
  });

  it('does not count approved leave against the day', () => {
    // Eighteen came in and two were on leave the owner had agreed to: full attendance.
    const view = viewOf(day('2026-10-05', { present: 18, leave: 2 }), TODAY);
    expect(view.expected).toBe(18);
    expect(view.rate).toBe(100);
    expect(view.band).toBe('good');
  });

  it('puts the rate in one of three bands', () => {
    expect(bandOf(100)).toBe('good');
    expect(bandOf(90)).toBe('good');
    expect(bandOf(89)).toBe('fair');
    expect(bandOf(75)).toBe('fair');
    expect(bandOf(74)).toBe('low');
    expect(bandOf(0)).toBe('low');
  });

  it('a day everybody missed is low, not blank', () => {
    const view = viewOf(day('2026-10-05', { absent: 6 }), TODAY);
    expect(view.kind).toBe('working');
    expect(view.rate).toBe(0);
    expect(view.band).toBe('low');
  });

  it('never reports more than 100%', () => {
    // A check-in by somebody on leave puts attended past expected on today's count.
    const view = viewOf(day(TODAY, { present: 3, leave: 2, checkedIn: 5 }), TODAY);
    expect(view.rate).toBe(100);
  });
});

describe('what kind of cell a day is', () => {
  it('a festival outranks everything, including a week off', () => {
    const view = viewOf(day('2026-10-04', { holidayName: 'Dussehra', isWeekOff: true }), TODAY);
    expect(view.kind).toBe('holiday');
    expect(view.band).toBeNull();
  });

  it('a week off is not judged', () => {
    const view = viewOf(day('2026-10-04', { isWeekOff: true }), TODAY);
    expect(view.kind).toBe('weekoff');
    expect(view.band).toBeNull();
  });

  it('a day still to come is upcoming, even when it will be a week off', () => {
    expect(viewOf(day('2026-10-09'), TODAY).kind).toBe('upcoming');
    expect(viewOf(day('2026-10-11', { isWeekOff: true }), TODAY).kind).toBe('upcoming');
  });

  it('a past working day with nobody on the roster is empty, not a 0% day', () => {
    const view = viewOf(day('2026-10-01'), TODAY);
    expect(view.kind).toBe('empty');
    expect(view.rate).toBeNull();
    expect(view.band).toBeNull();
  });

  it('a day with only people on leave is still a working day', () => {
    const view = viewOf(day('2026-10-05', { leave: 3 }), TODAY);
    expect(view.kind).toBe('working');
    expect(view.rate).toBeNull();
    expect(view.band).toBeNull();
  });
});

describe('today is in progress', () => {
  it('counts who has checked in so far, not who has been classified', () => {
    // At ten in the morning most rows still read 'absent' — that is what somebody who
    // has not arrived yet is. Two of six have checked in.
    const view = viewOf(day(TODAY, { absent: 6, checkedIn: 2 }), TODAY);
    expect(view.kind).toBe('today');
    expect(view.attended).toBe(2);
    expect(view.expected).toBe(6);
    expect(view.rate).toBe(33);
  });

  it('is NOT given a band, so it cannot be red before the day is over', () => {
    expect(viewOf(day(TODAY, { absent: 6, checkedIn: 0 }), TODAY).band).toBeNull();
  });
});

describe('the month in four numbers', () => {
  const month: CalendarDay[] = [
    day('2026-10-01', { present: 10 }),
    day('2026-10-02', { holidayName: 'Gandhi Jayanti' }),
    day('2026-10-03', { present: 7, halfDay: 1, absent: 2 }),
    day('2026-10-04', { isWeekOff: true }),
    day('2026-10-05', { present: 5, absent: 5, leave: 1 }),
    day('2026-10-06', { present: 30, absent: 10 }),
    day('2026-10-07', { present: 40 }),
    // Today, barely started: must not drag the month down.
    day(TODAY, { absent: 40, checkedIn: 1 }),
    day('2026-10-09'),
  ];

  const summary = summarise(month, TODAY);

  it('counts finished working days only', () => {
    // The 1st, 3rd, 5th, 6th and 7th. Not the holiday, the Sunday, today or tomorrow.
    expect(summary.workingDays).toBe(5);
  });

  it('weights the average by headcount, not by day', () => {
    // In: 10 + 8 + 5 + 30 + 40 = 93. Expected: 10 + 10 + 10 + 40 + 40 = 110.
    expect(summary.rate).toBe(85);
    // A plain mean of the daily percentages would have said 81.
  });

  it('adds up absences, half days and leave as person-days', () => {
    expect(summary.absences).toBe(17);
    expect(summary.halfDays).toBe(1);
    expect(summary.leave).toBe(1);
  });

  it('names the lowest day', () => {
    expect(summary.lowest).toEqual({ date: '2026-10-05', rate: 50 });
  });

  it('keeps the EARLIER day when two tie for lowest', () => {
    const tied = summarise(
      [day('2026-10-05', { present: 1, absent: 1 }), day('2026-10-06', { present: 2, absent: 2 })],
      TODAY,
    );
    expect(tied.lowest?.date).toBe('2026-10-05');
  });

  it('offers no lowest day until there are two to compare', () => {
    expect(summarise([day('2026-10-05', { present: 1, absent: 1 })], TODAY).lowest).toBeNull();
  });

  it('has no rate for a month with nothing in it', () => {
    const empty = summarise([day('2026-10-09'), day('2026-10-10')], TODAY);
    expect(empty.workingDays).toBe(0);
    expect(empty.rate).toBeNull();
  });
});

describe('the bar under a cell', () => {
  it('always adds up to exactly 100', () => {
    for (const parts of [
      [1, 1, 1, 0],
      [1, 1, 1, 1],
      [7, 1, 0, 2],
      [333, 333, 0, 334],
      [99_999, 0, 0, 1],
    ]) {
      const [present = 0, halfDay = 0, leave = 0, absent = 0] = parts;
      const width = shares(day('2026-10-05', { present, halfDay, leave, absent }));
      expect(width.present + width.half + width.leave + width.absent, parts.join('/')).toBe(100);
    }
  });

  it('is empty for a day with nobody on it', () => {
    expect(shares(day('2026-10-05'))).toEqual({ present: 0, half: 0, leave: 0, absent: 0 });
  });
});

describe('counts that fit in a cell', () => {
  it('prints small numbers exactly', () => {
    expect(compact(0)).toBe('0');
    expect(compact(9_999)).toBe('9999');
  });

  it('shortens the counts of a very large company', () => {
    expect(compact(100_000).length).toBeLessThanOrEqual(4);
    expect(compact(98_200).length).toBeLessThanOrEqual(6);
  });
});

describe('what the month says besides its days', () => {
  it('adds up late arrivals', () => {
    const month = summarise(
      [
        day('2026-10-05', { present: 9, absent: 1, late: 3 }),
        day('2026-10-06', { present: 10, late: 2 }),
      ],
      TODAY,
    );
    expect(month.late).toBe(5);
  });

  it('weighs a weekday by the people on it, and leaves out days nobody was due', () => {
    const rates = weekdayRates(
      [
        day('2026-09-28', { present: 90, absent: 10 }),
        day('2026-10-05', { present: 1, absent: 9 }),
        day('2026-10-04', { isWeekOff: true }),
        day(TODAY, { present: 1, absent: 99 }),
      ],
      TODAY,
    );
    expect(rates).toEqual([{ weekday: 1, rate: 83, days: 2 }]);
  });

  it('names a weak weekday only when it is a pattern', () => {
    const rate = (weekday: number, value: number, days: number) => ({ weekday, rate: value, days });
    expect(weakestWeekday([rate(1, 74, 2), rate(2, 95, 2)])?.weekday).toBe(1);
    // One bad Monday is a bad day.
    expect(weakestWeekday([rate(1, 74, 1), rate(2, 95, 2)])).toBeNull();
    // Two points apart is not a difference.
    expect(weakestWeekday([rate(1, 93, 2), rate(2, 95, 2)])).toBeNull();
  });

  it('lists what is coming, soonest first, and a fortnight of leave once', () => {
    const items = upcomingItems(
      {
        days: [
          day('2026-10-07', { leave: 4 }),
          day('2026-10-09', { leave: 1 }),
          day('2026-10-10', { leave: 1 }),
          day('2026-10-11', { isWeekOff: true }),
          day('2026-10-12', { leave: 1 }),
          day('2026-10-13', { leave: 3 }),
        ],
        holidays: [{ date: '2026-10-20', name: 'Dussehra' }],
        renewals: [
          { date: '2026-10-12', name: 'Domain' },
          { date: '2026-10-01', name: 'Already gone' },
        ],
      },
      TODAY,
    );
    expect(items.map((i) => `${i.date} ${i.text}`)).toEqual([
      '2026-10-09 1 on leave',
      '2026-10-12 Domain expires',
      '2026-10-13 3 on leave',
      '2026-10-20 Dussehra',
    ]);
  });

  it('moves by whole months across a year end', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
  });
});

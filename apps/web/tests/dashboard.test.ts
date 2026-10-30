/**
 * The owner dashboard's rules — what a number means, never what it adds up to.
 */

import { describe, expect, it } from 'vitest';
import {
  changePercent,
  deltaLabel,
  deltaTone,
  groupDaySheet,
  groupOf,
  monthsOf,
  noDepartments,
  ratePoints,
  refreshedLabel,
  sortDepartments,
  trendPoints,
} from '../lib/dashboard';
import type { CalendarDay } from '../lib/monthCalendar';

const TODAY = '2026-10-29';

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

describe('the delta chip knows which way is good news', () => {
  it('more people in is good, more absent is bad', () => {
    expect(deltaTone('checkedIn', 3)).toBe('good');
    expect(deltaTone('checkedIn', -3)).toBe('bad');
    expect(deltaTone('absent', 2)).toBe('bad');
    expect(deltaTone('absent', -2)).toBe('good');
    expect(deltaTone('halfDay', 1)).toBe('bad');
  });

  it('passes no judgement on leave, checked out or live', () => {
    expect(deltaTone('onLeave', 4)).toBe('flat');
    expect(deltaTone('checkedOut', -4)).toBe('flat');
    expect(deltaTone('live', 9)).toBe('flat');
  });

  it('is flat at zero whatever the cell', () => {
    expect(deltaTone('absent', 0)).toBe('flat');
  });

  it('names the weekday it compares against', () => {
    // 2026-10-22 is a Thursday.
    expect(deltaLabel(2, '2026-10-22')).toBe('▲ 2 vs last Thu');
    expect(deltaLabel(-1, '2026-10-22')).toBe('▼ 1 vs last Thu');
    expect(deltaLabel(0, '2026-10-22')).toBe('same as last Thu');
  });
});

describe('the year view cuts a range into months', () => {
  it('buckets days by month, in order, with the blanks the first day needs', () => {
    const days = [
      day('2026-08-30', { present: 10 }),
      day('2026-08-31', { present: 10 }),
      day('2026-09-01', { present: 9, absent: 1 }),
      day('2026-09-02', { present: 10 }),
    ];
    const months = monthsOf(days, TODAY);
    expect(months.map((m) => m.key)).toEqual(['2026-08', '2026-09']);
    expect(months[0]?.title).toBe('Aug');
    // 30 August 2026 is a Sunday: no blanks. 1 September is a Tuesday: two.
    expect(months[0]?.leadingBlanks).toBe(0);
    expect(months[1]?.leadingBlanks).toBe(2);
    expect(months[1]?.days.length).toBe(2);
  });

  it('judges each month the way the strip does', () => {
    const months = monthsOf(
      [day('2026-09-01', { present: 6, absent: 4 }), day('2026-09-02', { present: 7, absent: 3 })],
      TODAY,
    );
    expect(months[0]?.rate).toBe(65);
    expect(months[0]?.band).toBe('low');
  });
});

describe('the day sheet groups people by what they need', () => {
  it('pulls late arrivals out of the present list', () => {
    expect(groupOf({ dayStatus: 'present', isLate: true })).toBe('late');
    expect(groupOf({ dayStatus: 'half_day', isLate: true })).toBe('late');
    expect(groupOf({ dayStatus: 'present', isLate: false })).toBe('present');
  });

  it('reads what an empty row means from the server', () => {
    expect(groupOf({ dayStatus: null, unrecorded: 'absent' })).toBe('absent');
    expect(groupOf({ dayStatus: null, unrecorded: 'leave' })).toBe('leave');
    expect(groupOf({ dayStatus: null, unrecorded: 'before_joining' })).toBe('other');
    expect(groupOf({ dayStatus: null, unrecorded: null })).toBe('other');
  });

  it('lists only the groups that have somebody in them, in reading order', () => {
    const groups = groupDaySheet([
      { dayStatus: 'absent' },
      { dayStatus: 'present', isLate: true },
      { dayStatus: 'present' },
      { dayStatus: 'present' },
    ]);
    expect(groups.map((g) => g.key)).toEqual(['present', 'late', 'absent']);
    expect(groups[0]?.members.length).toBe(2);
  });
});

describe('departments are sorted worst first', () => {
  it('puts the lowest rate on top, unjudged ones after, and unassigned last', () => {
    const rows = sortDepartments([
      { name: 'Sales', rate: 92 },
      { name: null, rate: 40 },
      { name: 'Floor', rate: 71 },
      { name: 'New', rate: null },
      { name: 'Admin', rate: 71 },
    ]);
    expect(rows.map((r) => r.name)).toEqual(['Admin', 'Floor', 'Sales', 'New', null]);
  });

  it('knows when nobody has a department at all', () => {
    expect(noDepartments([{ name: null, rate: 80 }])).toBe(true);
    expect(noDepartments([{ name: null, rate: 80 }, { name: 'Ops', rate: 80 }])).toBe(false);
    expect(noDepartments([])).toBe(true);
  });
});

describe('payroll change', () => {
  it('is a signed percent against the previous period', () => {
    expect(changePercent('110000.00', '100000.00')).toBe(10);
    expect(changePercent('95000.00', '100000.00')).toBe(-5);
    expect(changePercent('100333.00', '100000.00')).toBe(0.3);
  });

  it('is null with nothing to compare to, and null rather than infinite against zero', () => {
    expect(changePercent('100.00', null)).toBeNull();
    expect(changePercent('100.00', '0.00')).toBeNull();
  });
});

describe('the refresh label', () => {
  it('rounds to what a person would say', () => {
    const now = 1_000_000;
    expect(refreshedLabel(now - 5_000, now)).toBe('just now');
    expect(refreshedLabel(now - 150_000, now)).toBe('3 min ago');
    expect(refreshedLabel(now - 2 * 3_600_000, now)).toBe('2 hr ago');
  });
});

describe('the trend line', () => {
  it('leaves a gap on a week off or holiday rather than drawing a zero', () => {
    const points = ratePoints(
      [
        day('2026-10-25', { isWeekOff: true }),
        day('2026-10-26', { present: 9, absent: 1 }),
        day('2026-10-27', { holidayName: 'Diwali' }),
      ],
      TODAY,
    );
    expect(points.map((p) => p.rate)).toEqual([null, 90, null]);
    expect(points[1]?.label).toBe('26');
  });

  it('plots a year as months, each the month\'s own summary', () => {
    const days: CalendarDay[] = [];
    for (let i = 0; i < 90; i += 1) {
      const d = new Date(Date.UTC(2026, 0, 1 + i));
      days.push(day(d.toISOString().slice(0, 10), { present: 9, absent: 1 }));
    }
    const points = trendPoints(days, TODAY);
    expect(points.map((p) => p.label)).toEqual(['Jan', 'Feb', 'Mar']);
    expect(points[0]?.title).toBe('Jan 2026');
    expect(points[0]?.rate).toBe(90);
    expect(points[0]?.kind).toBe('month');
    // Short ranges stay daily.
    expect(trendPoints(days.slice(0, 10), TODAY)).toHaveLength(10);
  });
});

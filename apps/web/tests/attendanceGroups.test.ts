import { describe, expect, it } from 'vitest';
import {
  flattenGroups,
  groupAttendance,
  rowUnit,
  type GroupableRow,
} from '../lib/attendanceGroups';

/**
 * Grouping decides what the table, the CSV and the printed sheet all say — they share
 * this one function precisely so they cannot disagree about an employee's total. The
 * failure modes are quiet: a group that silently swallows another person's rows, or an
 * order that reshuffles whenever a filter changes.
 */

const row = (over: Partial<GroupableRow> = {}): GroupableRow => ({
  workDate: '2026-08-07',
  userId: 'u1',
  name: 'Anoop Kumar',
  employeeCode: 'EMP1001',
  department: 'Floor',
  workedMinutes: 480,
  dayStatus: 'present',
  ...over,
});

describe('groupAttendance', () => {
  it('returns null when nothing is grouped', () => {
    // Null, not one group wrapping everything — the caller renders its ordinary flat
    // table, and an unlabelled section would be a heading over the whole month.
    expect(groupAttendance([row()], 'none')).toBeNull();
  });

  it('groups a month by date, newest first', () => {
    const groups = groupAttendance(
      [
        row({ workDate: '2026-08-05' }),
        row({ workDate: '2026-08-07' }),
        row({ workDate: '2026-08-06' }),
      ],
      'date',
    );

    // Matches the ungrouped order and the way the period reads.
    expect(groups?.map((g) => g.key)).toEqual(['2026-08-07', '2026-08-06', '2026-08-05']);
  });

  it('groups by employee, alphabetically', () => {
    const groups = groupAttendance(
      [
        row({ userId: 'u2', name: 'Zara', employeeCode: 'EMP1002' }),
        row({ userId: 'u1', name: 'Anoop Kumar' }),
      ],
      'employee',
    );

    expect(groups?.map((g) => g.label)).toEqual([
      'Anoop Kumar · EMP1001',
      'Zara · EMP1002',
    ]);
  });

  /**
   * THE ONE THAT WOULD BE WRONG IN A WAY NOBODY SEES. Two people can share a name, and
   * a group keyed on the label would merge their months into one section whose totals
   * belong to neither of them.
   */
  it('separates two employees who share a name', () => {
    const groups = groupAttendance(
      [
        row({ userId: 'u1', name: 'Anoop Kumar', employeeCode: 'EMP1001' }),
        row({ userId: 'u2', name: 'Anoop Kumar', employeeCode: 'EMP1007' }),
      ],
      'employee',
    );

    expect(groups).toHaveLength(2);
    expect(groups?.every((g) => g.rows.length === 1)).toBe(true);
  });

  it('gives rows without a department a group of their own rather than dropping them', () => {
    const groups = groupAttendance(
      [row({ department: 'Floor' }), row({ department: null })],
      'department',
    );

    expect(groups?.map((g) => g.label).sort()).toEqual(['Floor', 'No department']);
    // Every row still accounted for — this table's whole job is to miss nothing.
    expect(groups?.reduce((n, g) => n + g.rows.length, 0)).toBe(2);
  });

  it('summarises each group, and calls out absences', () => {
    const groups = groupAttendance(
      [
        row({ workedMinutes: 480, dayStatus: 'present' }),
        row({ workDate: '2026-08-06', workedMinutes: 0, dayStatus: 'absent' }),
      ],
      'employee',
    );

    // hh:mm, matching the column the heading sits over — see formatWorkedHours.
    expect(groups?.[0]?.meta).toBe('2 days · 08:00 hrs · 1 absent');
  });

  it('leaves the absence clause off a clean group', () => {
    const groups = groupAttendance([row()], 'employee');
    expect(groups?.[0]?.meta).toBe('1 day · 08:00 hrs');
  });

  it('loses no rows, whichever way it groups', () => {
    const rows = [
      row({ workDate: '2026-08-05', userId: 'u1', department: 'Floor' }),
      row({ workDate: '2026-08-05', userId: 'u2', name: 'Zara', department: null }),
      row({ workDate: '2026-08-06', userId: 'u1', department: 'Floor' }),
    ];

    for (const by of ['date', 'employee', 'department'] as const) {
      const groups = groupAttendance(rows, by);
      expect(flattenGroups(groups, rows), by).toHaveLength(rows.length);
    }
  });
});

describe('flattenGroups', () => {
  it('falls back to the ungrouped rows when there are no groups', () => {
    const rows = [row()];
    expect(flattenGroups(null, rows)).toEqual(rows);
  });

  it('returns rows in the grouped order, which is what the exports write', () => {
    const rows = [
      row({ workDate: '2026-08-05' }),
      row({ workDate: '2026-08-07' }),
    ];
    const flat = flattenGroups(groupAttendance(rows, 'date'), rows);

    // Newest first, so the file matches the table it was downloaded from.
    expect(flat.map((r) => r.workDate)).toEqual(['2026-08-07', '2026-08-05']);
  });
});

/**
 * The word beside the count on the download button and the printed sheet.
 *
 * It said "days" while counting ROWS, and a row is one person's day — so five staff on
 * a single date offered "Download 5 days", and three weeks across a roster read
 * "71 days": a number matching neither the range on screen nor anything below it.
 */
describe('rowUnit', () => {
  const day = (userId: string, name: string, workDate: string) => ({
    userId,
    name,
    workDate,
  });

  it('does not call five people on one date five days', () => {
    const oneDate = ['a', 'b', 'c', 'd', 'e'].map((id) =>
      day(id, `Person ${id}`, '2026-08-21'),
    );
    expect(rowUnit(oneDate)).toBe('records');
  });

  it('still says days when the table holds one person', () => {
    const mine = ['2026-08-19', '2026-08-20', '2026-08-21'].map((d) =>
      day('a', 'Priya', d),
    );
    expect(rowUnit(mine)).toBe('days');
  });

  /** The employee's own history carries no userId — every row there is theirs. */
  it('reads an id-less roster as one person', () => {
    expect(rowUnit([{ name: 'Priya' }, { name: 'Priya' }])).toBe('days');
  });

  it('gets the singular right on both sides', () => {
    expect(rowUnit([day('a', 'Priya', '2026-08-21')])).toBe('day');
    // One row survived a filter over a table that holds several people.
    expect(rowUnit([{ userId: 'a', name: 'Priya' }])).toBe('day');
  });

  it('counts nothing as days, not records', () => {
    expect(rowUnit([])).toBe('days');
  });
});

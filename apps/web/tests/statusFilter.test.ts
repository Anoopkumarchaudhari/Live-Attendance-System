import { describe, expect, it } from 'vitest';
import { matchesStatus, tallyByStatus } from '../components/console/StatusFilter';

/**
 * The filter's two pure parts.
 *
 * Worth pinning because both have a failure mode that reads as working: a `matchesStatus`
 * that treats the empty set as "match nothing" shows a blank table on a screen nobody has
 * touched, and a tally that omits zeroes makes chips appear and disappear as the period
 * moves, which is a control you cannot learn.
 */

const rows = [
  { dayStatus: 'present' },
  { dayStatus: 'present' },
  { dayStatus: 'half_day' },
  { dayStatus: 'absent' },
  { dayStatus: 'leave' },
];

describe('matchesStatus', () => {
  it('matches everything when nothing is selected', () => {
    // EMPTY MEANS ALL. This is the state the page opens in, so getting it backwards
    // means the table is blank before anybody has pressed anything.
    const none = new Set<string>();
    for (const row of rows) {
      expect(matchesStatus(none, row.dayStatus)).toBe(true);
    }
  });

  it('matches only what is selected', () => {
    const absentOnly = new Set(['absent']);
    expect(matchesStatus(absentOnly, 'absent')).toBe(true);
    expect(matchesStatus(absentOnly, 'present')).toBe(false);
  });

  it('is a union across several ticks, not an intersection', () => {
    // Two boxes ticked means "either of these". An intersection would match nothing at
    // all, since a day has exactly one status.
    const either = new Set(['absent', 'half_day']);
    expect(matchesStatus(either, 'absent')).toBe(true);
    expect(matchesStatus(either, 'half_day')).toBe(true);
    expect(matchesStatus(either, 'leave')).toBe(false);
  });
});

describe('tallyByStatus', () => {
  it('counts each status', () => {
    const counts = tallyByStatus(rows);
    expect(counts.present).toBe(2);
    expect(counts.half_day).toBe(1);
    expect(counts.absent).toBe(1);
    expect(counts.leave).toBe(1);
  });

  it('reports zero rather than nothing for a status with no rows', () => {
    // A chip reading "Absent 0" is useful. A chip that vanished is a control that
    // changes shape as you use it.
    const counts = tallyByStatus([{ dayStatus: 'present' }]);
    expect(counts.absent).toBe(0);
    expect(counts.weekend).toBe(0);
    expect(counts.holiday).toBe(0);
  });

  it('survives an empty list and an unknown status', () => {
    expect(tallyByStatus([]).present).toBe(0);
    // The API sends a string, not a union — a status this build has never heard of must
    // not throw on a screen whose job is to display it.
    expect(tallyByStatus([{ dayStatus: 'something_new' }]).something_new).toBe(1);
  });
});

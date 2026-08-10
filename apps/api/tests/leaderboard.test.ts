import { describe, expect, it } from 'vitest';
import {
  MIN_RANKED_DAYS,
  rankAll,
  scoreOne,
  type LeaderboardInput,
} from '../src/services/leaderboard.service.js';

/**
 * The ranking arithmetic.
 *
 * NO DATABASE, because none of it needs one — every input is an argument, which is what
 * makes a past month's rank reproducible. What is asserted here is mostly the FAIRNESS
 * rules, because those are the ones somebody will dispute: an award is a public
 * decision, and "the system worked it out" is not an answer to "why not me".
 */

const base: LeaderboardInput = {
  userId: 'u1',
  name: 'Anoop Kumar',
  employeeCode: 'EMP1001',
  department: 'Data',
  expectedDays: 22,
  presentDays: 22,
  halfDays: 0,
  absentDays: 0,
  leaveDays: 0,
  lateDays: 0,
  workedMinutes: 22 * 480,
  fullDayMinutes: 480,
};

const row = (overrides: Partial<LeaderboardInput>): LeaderboardInput => ({
  ...base,
  ...overrides,
});

describe('scoreOne', () => {
  it('gives a perfect month 100', () => {
    const result = scoreOne(base);
    expect(result.score).toBe(100);
    expect(result.parts).toEqual({ attendance: 100, punctuality: 100, hours: 100 });
  });

  it('counts a half day as half a day', () => {
    // Not present (which would make the cutoff meaningless) and not absent (which would
    // make a fifteen-minute delay cost the same as not turning up).
    const result = scoreOne(row({ presentDays: 20, halfDays: 2, workedMinutes: 21 * 480 }));
    expect(result.parts.attendance).toBe(95.5); // (20 + 1) / 22
  });

  it('DOES NOT PUNISH APPROVED LEAVE', async () => {
    /*
     * The rule the owner chose, and the one staff will check. Leave days are removed
     * from what was expected rather than scored as a miss — so somebody who worked
     * every day they were asked to scores the same whether or not they took leave.
     */
    const noLeave = scoreOne(row({ expectedDays: 22, presentDays: 22, workedMinutes: 22 * 480 }));
    const withLeave = scoreOne(
      row({ expectedDays: 17, presentDays: 17, leaveDays: 5, workedMinutes: 17 * 480 }),
    );

    expect(withLeave.score).toBe(noLeave.score);
    expect(withLeave.score).toBe(100);
  });

  it('does punish an unapproved absence', () => {
    // The distinction the whole rule rests on: leave was granted, absence was not.
    const result = scoreOne(
      row({ presentDays: 17, absentDays: 5, workedMinutes: 17 * 480 }),
    );
    expect(result.parts.attendance).toBeCloseTo(77.3, 1);
    expect(result.score).toBeLessThan(100);
  });

  it('DOES NOT REWARD OVERTIME', () => {
    /*
     * Hours are capped at a full day. Ranking staff by hours present with no ceiling is
     * a machine for producing burnout and dishonest punches — and it would let one
     * fourteen-hour week beat a month of turning up on time.
     */
    const normal = scoreOne(base);
    const marathon = scoreOne(row({ workedMinutes: 22 * 720 }));

    expect(marathon.parts.hours).toBe(100);
    expect(marathon.score).toBe(normal.score);
  });

  it('scores a short day proportionally', () => {
    const result = scoreOne(row({ workedMinutes: 22 * 240 }));
    expect(result.parts.hours).toBe(50);
  });

  it('measures punctuality against days worked, not days expected', () => {
    /*
     * Otherwise an absence is counted twice — once in attendance and again here — and
     * two people with identical records separate on which component happens to weigh
     * more. Eleven worked days, two of them late.
     */
    const result = scoreOne(
      row({ expectedDays: 22, presentDays: 11, absentDays: 11, lateDays: 2, workedMinutes: 11 * 480 }),
    );
    expect(result.parts.punctuality).toBeCloseTo(81.8, 1); // (11 - 2) / 11
  });

  it('will not rank somebody who barely appears in the month', () => {
    // Two perfect days would otherwise top the table, and a new joiner beating the
    // whole company on their second day is how a leaderboard loses its authority.
    const result = scoreOne(
      row({ expectedDays: 2, presentDays: 2, workedMinutes: 2 * 480 }),
    );
    expect(result.ranked).toBe(false);
    expect(result.score).toBeNull();
    expect(MIN_RANKED_DAYS).toBeGreaterThan(2);
  });

  it('does not divide by zero for somebody with no expected days', () => {
    const result = scoreOne(
      row({ expectedDays: 0, presentDays: 0, workedMinutes: 0, leaveDays: 22 }),
    );
    expect(result.score).toBeNull();
    expect(result.parts.attendance).toBe(0);
    expect(result.averageMinutes).toBe(0);
  });
});

describe('rankAll', () => {
  it('orders by score and numbers from one', () => {
    const ranked = rankAll([
      row({ userId: 'b', name: 'Second', presentDays: 20, absentDays: 2, workedMinutes: 20 * 480 }),
      row({ userId: 'a', name: 'First' }),
    ]);

    expect(ranked.map((r) => r.name)).toEqual(['First', 'Second']);
    expect(ranked.map((r) => r.rank)).toEqual([1, 2]);
  });

  it('BREAKS A TIE THE SAME WAY EVERY TIME', () => {
    /*
     * Ties are common — a small team in a good month puts three people on 100.0 — and an
     * award has to go to one of them for a reason that can be repeated out loud. Fewest
     * absences, then most hours, then name: total, so the answer never depends on what
     * order the database happened to return.
     */
    const first = rankAll([
      row({ userId: 'a', name: 'Aisha' }),
      row({ userId: 'b', name: 'Bala' }),
      row({ userId: 'c', name: 'Chandra' }),
    ]);
    const again = rankAll([
      row({ userId: 'c', name: 'Chandra' }),
      row({ userId: 'a', name: 'Aisha' }),
      row({ userId: 'b', name: 'Bala' }),
    ]);

    expect(first.map((r) => r.name)).toEqual(['Aisha', 'Bala', 'Chandra']);
    expect(again.map((r) => r.name)).toEqual(first.map((r) => r.name));
  });

  it('prefers fewer absences over more hours when scores tie', () => {
    const ranked = rankAll([
      row({ userId: 'a', name: 'Longer days', absentDays: 1, workedMinutes: 22 * 600 }),
      row({ userId: 'b', name: 'Fewer misses', absentDays: 0, workedMinutes: 22 * 480 }),
    ]);
    expect(ranked[0]?.name).toBe('Fewer misses');
  });

  it('lists unranked people last, keeping them visible', () => {
    // Missing entirely reads as a bug to the owner looking for a new joiner.
    const ranked = rankAll([
      row({ userId: 'new', name: 'Just joined', expectedDays: 2, presentDays: 2, workedMinutes: 960 }),
      row({ userId: 'old', name: 'Full month' }),
    ]);

    expect(ranked.map((r) => r.name)).toEqual(['Full month', 'Just joined']);
    expect(ranked[1]?.rank).toBeNull();
    expect(ranked[1]?.ranked).toBe(false);
  });
});

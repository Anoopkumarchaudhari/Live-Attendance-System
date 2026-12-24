import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';

/**
 * A running month pays what is earned up to today, no database needed: the queries are
 * replaced by one person who came every working day of July 2026 and is off on Sundays.
 */
const between = (from: string, to: string) =>
  Array.from({ length: 31 }, (_, i) => `2026-07-${String(i + 1).padStart(2, '0')}`).filter((d) => d >= from && d <= to);
const sunday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() === 0;

vi.mock('../src/db/queries/payroll.queries.js', () => ({
  fetchAttendanceCounts: async (_c: unknown, _u: string, from: string, to: string) => ({
    presentDays: between(from, to).filter((d) => !sunday(d)).length,
    halfDays: 0,
    absentDays: 0,
    leaveDays: 0,
  }),
  fetchCompensationSegments: async () => [
    { effectiveFrom: '2026-01-01', monthlySalary: '31000', pfPercent: '0', allowance: '0', customAdditions: '0' },
  ],
  fetchApprovedOvertime: async () => new Map(),
  fetchPaidLeaveTaken: async () => 0,
  fetchNonWorkingDays: async (_c: unknown, input: { from: string; to: string }) =>
    new Map(between(input.from, input.to).filter(sunday).map((d) => [d, 'week_off'])),
  fetchDayStatuses: async (_c: unknown, _u: string, from: string, to: string) =>
    new Map(between(from, to).filter((d) => !sunday(d)).map((d) => [d, 'present'])),
}));

const client = { query: async () => ({ rows: [{ joining_date: null }] }) } as unknown as PoolClient;

async function july(today: string, byDay = true) {
  const { computeSalary } = await import('../src/services/salary.service.js');
  return computeSalary(client, {
    userId: 'u',
    from: '2026-07-01',
    to: '2026-07-31',
    weekOffDays: [0],
    paidLeavePerMonth: 0,
    today,
    byDay,
  });
}

describe('salary of a running month', () => {
  it('starts at one day and grows by one day', async () => {
    expect((await july('2026-07-01')).totals.payable).toBe('1000.00');
    expect((await july('2026-07-02')).totals.payable).toBe('2000.00');
  });

  it('pays only the Sundays that have passed', async () => {
    const { totals, months } = await july('2026-07-10');
    expect(totals.weekOffDays).toBe(1);
    expect(totals.payable).toBe('10000.00');
    expect(months[0]?.days).toHaveLength(10);
  });

  it('is the full salary once the month is over', async () => {
    expect((await july('2026-08-15')).totals.payable).toBe('31000.00');
  });

  it('leaves the daily list out of a register', async () => {
    expect((await july('2026-07-10', false)).months[0]?.days).toEqual([]);
  });
});

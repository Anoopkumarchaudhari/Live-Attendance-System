/**
 * §5.6 — snapshots, against a real database.
 *
 * The engine itself is covered by payroll.test.ts with no I/O. What needs a database
 * is the part that cannot be unit-tested: the §5.3 counts query returning what the
 * engine expects, and the freeze actually being a freeze.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  previousPeriod,
  runPayrollSnapshot,
  snapshotCompany,
} from '../src/jobs/payrollSnapshot.job.js';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';
import { FORMULA_NOTES } from '../src/services/payroll.service.js';

let h: Harness;
let companyId = '';
let ownerId = '';

const PASSWORD = 'a-sufficiently-long-password';
const PERIOD = '2026-07';

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Payroll Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@payroll.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@payroll.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@payroll.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@payroll.test'),
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });

  const { rows } = await h.superuser.query(
    `SELECT c.id AS company_id, u.id AS user_id
       FROM companies c JOIN users u ON u.company_id = c.id
      WHERE c.name = 'Payroll Works' AND u.role = 'owner'`,
  );
  companyId = rows[0].company_id;
  ownerId = rows[0].user_id;

  /**
   * PIN THE JOINING DATE, or this suite expires.
   *
   * Provisioning sets joining_date to current_date, but PERIOD is a fixed month. The
   * snapshot job only considers people who had joined by the end of the period, so on
   * any day after that month the fixture's owner is excluded and the job writes
   * nothing — the whole file fails on the calendar rather than on the code. Pinning it
   * before the period starts makes the suite mean the same thing whenever it runs.
   */
  await h.superuser.query(`UPDATE users SET joining_date = '2026-06-01' WHERE id = $1`, [
    ownerId,
  ]);

  // 24 present, 2 half days, 1 paid leave — the §5.2 case 1 shape, so the integration
  // path must reproduce the same figure the pure engine already proved.
  await h.superuser.query(
    `INSERT INTO compensation (company_id, user_id, monthly_salary, pf_percent, allowance, effective_from)
     VALUES ($1, $2, 30000, 12, 1500, '2026-01-01')`,
    [companyId, ownerId],
  );

  const insertDay = async (date: string, status: string) =>
    h.superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
       VALUES ($1, $2, $3, $4, '{}'::jsonb)
       ON CONFLICT (company_id, user_id, work_date) DO UPDATE SET day_status = EXCLUDED.day_status`,
      [companyId, ownerId, date, status],
    );

  const day = (n: number) => `2026-07-${String(n).padStart(2, '0')}`;
  for (let n = 1; n <= 22; n++) await insertDay(day(n), 'present');
  for (let n = 23; n <= 24; n++) await insertDay(day(n), 'half_day');
  await insertDay(day(25), 'leave');
  for (let n = 26; n <= 28; n++) await insertDay(day(n), 'absent');
  for (let n = 29; n <= 31; n++) await insertDay(day(n), 'weekend');

  // One approved PAID leave day, so it earns a full day rather than nothing.
  await h.superuser.query(
    `INSERT INTO leave_requests (company_id, user_id, from_date, to_date, leave_type, status)
     VALUES ($1, $2, $3, $3, 'paid', 'approved')`,
    [companyId, ownerId, day(25)],
  );
  /*
   * NO WEEK OFFS for this fixture, deliberately.
   *
   * The month above is the one §5.2 case 1 is defined over, and that case has no
   * week-off pay in it — it marks Saturdays 'present' and one Sunday 'absent', which
   * is not a shape the default Sat/Sun rule would ever produce. Leaving the rule at
   * its default would add paid days the hand-computed figure does not contain, and
   * the mismatch would read as an engine bug rather than a fixture that contradicts
   * itself. Week-off pay has its own test at the bottom of this file, which sets the
   * rule back up around an employee whose attendance actually agrees with it.
   */
  await h.superuser.query(
    `UPDATE attendance_rules
        SET paid_leave_per_month = 2, week_off_days = '{}'
      WHERE company_id = $1`,
    [companyId],
  );
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

async function asSystem<T>(fn: (client: import('pg').PoolClient) => Promise<T>): Promise<T> {
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.company_id', $1, true), set_config('app.role', 'system', true)`,
      [companyId],
    );
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------

describe('the §5.3 counts query feeds the engine correctly', () => {
  it('reproduces case 1 end to end, to the paisa', async () => {
    const result = await asSystem((client) => snapshotCompany(client, companyId, PERIOD));
    expect(result.written).toBe(1);

    const { rows } = await h.superuser.query(
      `SELECT present_days, half_days, absent_days, leave_days, paid_leave_days,
              gross_earned, pf_amount, allowance, payable, warning_flags, formula_version
         FROM payroll_snapshots WHERE user_id = $1 AND period = $2`,
      [ownerId, PERIOD],
    );

    // present_days includes the half days: 22 + 2.
    expect(rows[0].present_days).toBe('24.0');
    expect(rows[0].half_days).toBe('2.0');
    expect(rows[0].absent_days).toBe('3.0');
    expect(rows[0].paid_leave_days).toBe('1.0');

    // The same figure payroll.test.ts proves for §5.2 case 1, arrived at through the
    // database rather than through hand-supplied counts.
    expect(rows[0].payable).toBe('21938.71');
    expect(rows[0].gross_earned).toBe('23225.81');
    expect(rows[0].pf_amount).toBe('2787.10');
    expect(rows[0].warning_flags).toEqual([]);
  });

  it('counts weekends in neither direction', async () => {
    const { rows } = await h.superuser.query(
      `SELECT present_days, absent_days FROM payroll_snapshots
        WHERE user_id = $1 AND period = $2`,
      [ownerId, PERIOD],
    );
    // Three weekend days exist in July but appear in neither count.
    expect(Number(rows[0].present_days) + Number(rows[0].absent_days)).toBe(27);
  });

  it('stores the full-precision breakdown for audit', async () => {
    const { rows } = await h.superuser.query(
      `SELECT breakdown FROM payroll_snapshots WHERE user_id = $1 AND period = $2`,
      [ownerId, PERIOD],
    );
    expect(String(rows[0].breakdown.grossEarnedExact)).toMatch(/^23225\.80645/);
    // Compared against the engine's own constant rather than a copy: the notes exist to
    // record WHICH rules produced a frozen figure, so a rule change must show up here
    // rather than being quietly absorbed by a literal in the test.
    expect(rows[0].breakdown.notes).toEqual(FORMULA_NOTES);
  });

});

describe('a frozen month stays frozen', () => {
  it('does not change when old attendance is edited afterwards', async () => {
    // The entire reason snapshots exist. Somebody has been paid this figure; a
    // correction to July's attendance in September must not restate it.
    await h.superuser.query(
      `UPDATE attendance SET day_status = 'present'
        WHERE user_id = $1 AND day_status = 'absent' AND work_date BETWEEN '2026-07-01' AND '2026-07-31'`,
      [ownerId],
    );

    const rerun = await asSystem((client) => snapshotCompany(client, companyId, PERIOD));
    expect(rerun.written).toBe(0);
    expect(rerun.skipped).toBe(1);

    const { rows } = await h.superuser.query(
      `SELECT payable FROM payroll_snapshots WHERE user_id = $1 AND period = $2`,
      [ownerId, PERIOD],
    );
    // Unchanged, despite three days flipping from absent to present.
    expect(rows[0].payable).toBe('21938.71');
  });
});

describe('a mid-month raise, through the database', () => {
  it('splits the period at effective_from', async () => {
    const { rows: employee } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash, employee_code, joining_date)
       VALUES ($1, 'employee', 'approved', 'Priya Menon', 'priya@payroll.test', 'x', 'EMP1001', '2026-01-01')
       RETURNING id`,
      [companyId],
    );
    const userId = employee[0].id;

    // Worked every day of August. Raise from 31000 to 62000 effective the 16th.
    for (let n = 1; n <= 31; n++) {
      await h.superuser.query(
        `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
         VALUES ($1, $2, $3, 'present', '{}'::jsonb)`,
        [companyId, userId, `2026-08-${String(n).padStart(2, '0')}`],
      );
    }
    await h.superuser.query(
      `INSERT INTO compensation (company_id, user_id, monthly_salary, pf_percent, allowance, effective_from)
       VALUES ($1, $2, 31000, 0, 0, '2026-01-01'), ($1, $2, 62000, 0, 0, '2026-08-16')`,
      [companyId, userId],
    );

    await asSystem((client) => snapshotCompany(client, companyId, '2026-08'));

    const { rows } = await h.superuser.query(
      `SELECT payable, breakdown FROM payroll_snapshots WHERE user_id = $1 AND period = '2026-08'`,
      [userId],
    );

    // Days 1–15 at 1000/day, days 16–31 at 2000/day: 15000 + 32000.
    expect(rows[0].payable).toBe('47000.00');
    expect(rows[0].breakdown.perSegment).toHaveLength(2);
    expect(rows[0].breakdown.perSegment[0].unitSalary).toBe('1000');
    expect(rows[0].breakdown.perSegment[1].unitSalary).toBe('2000');
  });
});

describe('an unconfigured salary', () => {
  it('records NULL rather than zero', async () => {
    const { rows: employee } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash, employee_code, joining_date)
       VALUES ($1, 'employee', 'approved', 'Arjun Nair', 'arjun@payroll.test', 'x', 'EMP1002', '2026-01-01')
       RETURNING id`,
      [companyId],
    );
    const userId = employee[0].id;

    // The approval transaction creates a compensation row with a NULL salary — that
    // is what makes the roster show a Set button rather than a missing record.
    await h.superuser.query(
      `INSERT INTO compensation (company_id, user_id, pf_percent, allowance, effective_from)
       VALUES ($1, $2, 0, 0, '2026-01-01')`,
      [companyId, userId],
    );
    await h.superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
       VALUES ($1, $2, '2026-09-01', 'present', '{}'::jsonb)`,
      [companyId, userId],
    );

    await asSystem((client) => snapshotCompany(client, companyId, '2026-09'));

    const { rows } = await h.superuser.query(
      `SELECT payable, warning_flags FROM payroll_snapshots WHERE user_id = $1 AND period = '2026-09'`,
      [userId],
    );

    // NULL, not 0. A report renders an em dash; 0 would tell somebody they earned
    // nothing, which is a different and false claim.
    expect(rows[0].payable).toBeNull();
    expect(rows[0].warning_flags).toContain('NO_SALARY_CONFIGURED');
  });
});

describe('the job across companies', () => {
  it('runs each company in its own transaction', async () => {
    const result = await runPayrollSnapshot(h.pool, '2026-10');
    expect(result.companies).toBeGreaterThanOrEqual(1);
    // Nobody has October attendance, so every row is a zero month rather than an error.
    expect(result.users).toBeGreaterThan(0);
  });

  it('never writes a snapshot into the wrong company', async () => {
    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM payroll_snapshots ps
         JOIN users u ON u.id = ps.user_id
        WHERE ps.company_id <> u.company_id`,
    );
    expect(rows[0].n).toBe(0);
  });
});

describe('previousPeriod', () => {
  it('takes the month before the reference date', () => {
    expect(previousPeriod(new Date('2026-08-01T00:00:00Z'))).toBe('2026-07');
    expect(previousPeriod(new Date('2026-08-15T12:00:00Z'))).toBe('2026-07');
  });

  it('rolls back across a year boundary', () => {
    // The 1 January run must freeze December of the previous year, not month 0.
    expect(previousPeriod(new Date('2027-01-01T00:00:00Z'))).toBe('2026-12');
  });
});

/**
 * WEEK OFFS ARE PAID, end to end (formula version 2).
 *
 * Last in the file, and it adds its own employee rather than reusing the fixture's
 * owner: the owner joined on the last day of July, so their month has no week offs on
 * or after their start date — which is why case 1 above still reproduces unchanged.
 * This is somebody who was there all month, the ordinary case, and the one the formula
 * change was made for.
 */
describe('week offs and holidays are paid days', () => {
  it('pays a full month to somebody present on every working day', async () => {
    const { rows: staff } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash,
                          employee_code, joining_date)
       VALUES ($1, 'employee', 'approved', 'Full Month', 'full@payroll.test', 'x',
               'EMP9001', '2026-06-01')
       RETURNING id`,
      [companyId],
    );
    const userId = staff[0].id as string;

    await h.superuser.query(
      `INSERT INTO compensation (company_id, user_id, monthly_salary, pf_percent, allowance, effective_from)
       VALUES ($1, $2, 30000, 0, 0, '2026-01-01')`,
      [companyId, userId],
    );

    // Saturdays and Sundays off. The shared fixture clears this rule so it cannot
    // disturb the §5.2 case-1 arithmetic; this test is the one that needs it, so it
    // sets it here, over its own employee and its own month.
    await h.superuser.query(
      `UPDATE attendance_rules SET week_off_days = '{0,6}' WHERE company_id = $1`,
      [companyId],
    );

    // Present on every day that is NOT a week off. The week offs are simply left with
    // no attendance row at all — exactly as markAbsent leaves them in production,
    // which is why they have to come from the rules rather than from the table.
    const { rows: ruleRows } = await h.superuser.query<{ week_off_days: number[] }>(
      `SELECT week_off_days FROM attendance_rules WHERE company_id = $1`,
      [companyId],
    );
    const offDays = new Set(ruleRows[0]?.week_off_days ?? []);
    let worked = 0;
    for (let n = 1; n <= 30; n++) {
      const date = `2026-09-${String(n).padStart(2, '0')}`;
      if (offDays.has(new Date(`${date}T00:00:00Z`).getUTCDay())) continue;
      worked += 1;
      await h.superuser.query(
        `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
         VALUES ($1, $2, $3, 'present', '{}'::jsonb)
         ON CONFLICT (company_id, user_id, work_date) DO NOTHING`,
        [companyId, userId, date],
      );
    }
    // The premise: September 2026 really does have days off, or this proves nothing.
    expect(worked).toBeLessThan(30);

    await asSystem((client) => snapshotCompany(client, companyId, '2026-09'));

    const { rows } = await h.superuser.query(
      `SELECT present_days, payable FROM payroll_snapshots
        WHERE user_id = $1 AND period = '2026-09'`,
      [userId],
    );

    expect(Number(rows[0].present_days)).toBe(worked);
    // Perfect attendance on every working day earns the WHOLE monthly salary. Under
    // formula version 1 this was worked/30 of it — a figure nobody could be paid.
    expect(rows[0].payable).toBe('30000.00');
  });
});
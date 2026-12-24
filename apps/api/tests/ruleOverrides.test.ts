/**
 * 0039 — rules for SOME of the staff, and a price on overtime.
 *
 * A variant is a copy of one Rules card for a named list of people. What has to hold:
 *
 *   - the owner can save a group and read it back, and the default is untouched
 *   - each person's own screen shows THEIR rules, not the company's
 *   - the punch path judges a person by their own cutoff — cached, in memory
 *   - the nightly sweep follows each person's week and freezes each person's rules
 *   - a member who is not on the roster, or in two groups for one rule, is refused
 *   - approved overtime is paid at the pay record's rate, or by salary
 *
 * The resolver itself is pure and tested first without a container.
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createRulesCache,
  customisedUserIds,
  loadRules,
  rulesForUser,
  type CompanyRules,
} from '../src/services/rules.service.js';
import { markAbsentForCompany } from '../src/jobs/markAbsent.job.js';
import { drainOnce } from '../src/offline/syncWorker.js';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

// ---------------------------------------------------------------------------
// The resolver — no database
// ---------------------------------------------------------------------------

const COMPANY: CompanyRules = {
  companyId: 'c1',
  weekOffDays: [0, 6],
  workdayStart: '09:00',
  halfDayAfter: '09:15',
  absentAfter: '13:00',
  minFullDayMinutes: 480,
  minHalfDayMinutes: 240,
  timezone: 'Asia/Kolkata',
  nightCutoff: '04:00',
  overtimeAfterMinutes: 510,
  overtimeCapMinutes: 240,
  overtimeNeedsApproval: true,
  checkoutReminderMinutes: 30,
  requireFacePunch: false,
  requireLocationPunch: true,
  requireQrPunch: false,
  phoneWithCard: false,
  wifiPunch: false,
  checkoutLocation: true,
  lateReasonRequired: true,
  officeWifi: { networks: [], trusted: [] },
  geofence: { label: 'HQ', lat: 28.6, lng: 77.2, radiusM: 50, strict: false },
  empIdPrefix: 'EMP',
  empIdStart: 1000,
  empIdNext: 1003,
  defaultPfPercent: '0',
  defaultAllowance: '0',
  paidLeavePerMonth: 1,
  autoAbsentHour: 23,
  overrides: [
    {
      id: 'o-week',
      section: 'week',
      label: 'Floor',
      position: 0,
      values: { weekOffDays: [0] },
      members: new Set(['u-arjun', 'u-meera']),
    },
    {
      id: 'o-cutoffs',
      section: 'cutoffs',
      label: null,
      position: 0,
      values: { workdayStart: '10:00', halfDayAfter: '10:30', absentAfter: '14:00' },
      members: new Set(['u-arjun']),
    },
    {
      id: 'o-area',
      section: 'area',
      label: 'Warehouse',
      position: 0,
      values: {
        geofence: { label: 'Warehouse', lat: 19.0, lng: 72.8, radiusM: 120, strict: true },
      },
      members: new Set(['u-meera']),
    },
  ],
};

describe('rulesForUser', () => {
  it('returns the company default, unmarked, for somebody in no group', () => {
    const priya = rulesForUser(COMPANY, 'u-priya');
    expect(priya.weekOffDays).toEqual([0, 6]);
    expect(priya.halfDayAfter).toBe('09:15');
    expect(priya.geofence.radiusM).toBe(50);
    expect(priya.customised).toEqual([]);
    expect('overrides' in priya).toBe(false);
  });

  it('lays each group the person is in over the default, a whole card at a time', () => {
    const arjun = rulesForUser(COMPANY, 'u-arjun');
    expect(arjun.weekOffDays).toEqual([0]);
    expect(arjun.workdayStart).toBe('10:00');
    expect(arjun.halfDayAfter).toBe('10:30');
    expect(arjun.absentAfter).toBe('14:00');
    // Cards he is in no group for stay the company's.
    expect(arjun.geofence.radiusM).toBe(50);
    expect(arjun.minFullDayMinutes).toBe(480);
    expect(arjun.customised).toEqual(['week', 'cutoffs']);
  });

  it('keeps groups independent across cards', () => {
    const meera = rulesForUser(COMPANY, 'u-meera');
    expect(meera.weekOffDays).toEqual([0]);
    expect(meera.halfDayAfter).toBe('09:15'); // not in the cutoffs group
    expect(meera.geofence).toEqual({
      label: 'Warehouse',
      lat: 19.0,
      lng: 72.8,
      radiusM: 120,
      strict: true,
    });
    expect(meera.customised).toEqual(['week', 'area']);
  });

  it('does not mutate the company rules', () => {
    const before = JSON.stringify({ ...COMPANY, overrides: undefined });
    rulesForUser(COMPANY, 'u-arjun');
    expect(JSON.stringify({ ...COMPANY, overrides: undefined })).toBe(before);
  });

  it('names everybody who is in any group', () => {
    expect([...customisedUserIds(COMPANY)].sort()).toEqual(['u-arjun', 'u-meera']);
  });
});

// ---------------------------------------------------------------------------
// Against a real database
// ---------------------------------------------------------------------------

let h: Harness;
let companyId = '';
let companyCode = '';
let ownerToken = '';
const PASSWORD = 'a-sufficiently-long-password';
const OFFICE = { lat: 28.6139, lng: 77.209 };

const staff = {
  priya: { id: '', token: '' },
  arjun: { id: '', token: '' },
};

const as = (token: string) => ({ authorization: `Bearer ${token}` });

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
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Groups Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@groups.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@groups.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@groups.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@groups.test'),
    },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });
  ownerToken = complete.json().accessToken;
  companyCode = complete.json().companyCode;

  const { rows } = await h.superuser.query(
    `SELECT id FROM companies WHERE name = 'Groups Works'`,
  );
  companyId = rows[0].id;

  /*
   * A KNOWN DEFAULT, set before any request loads the rules into the cache. Location-only
   * so the punches below need no face; an office so they pass the fence; a Saturday-and-
   * Sunday week and a 09:15 cutoff so the group below is visibly different from it.
   */
  await h.superuser.query(
    `UPDATE attendance_rules
        SET require_face_punch = false, geofence_lat = $2, geofence_lng = $3,
            geofence_radius_m = 50, week_off_days = '{0,6}',
            half_day_after = '09:15', absent_after = '13:00'
      WHERE company_id = $1`,
    [companyId, OFFICE.lat, OFFICE.lng],
  );

  const { rows: hash } = await h.superuser.query(
    `SELECT password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
    [companyId],
  );
  for (const [key, name, email] of [
    ['priya', 'Priya Menon', 'priya@groups.test'],
    ['arjun', 'Arjun Nair', 'arjun@groups.test'],
  ] as const) {
    const { rows: created } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash)
       VALUES ($1, 'employee', 'pending', $2, $3, $4) RETURNING id`,
      [companyId, name, email, hash[0].password_hash],
    );
    staff[key].id = created[0].id as string;

    const approved = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${staff[key].id}/approve`,
      headers: as(ownerToken),
      payload: { joiningDate: '2026-01-01' },
    });
    expect(approved.statusCode, approved.body).toBe(200);

    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email, password: PASSWORD, companyCode },
    });
    expect(login.statusCode, login.body).toBe(200);
    staff[key].token = login.json().accessToken;
  }
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

describe('saving groups', () => {
  it('stores a group per card and leaves the default alone', async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: as(ownerToken),
      payload: {
        overrides: {
          week: [
            {
              section: 'week',
              label: 'Floor',
              values: { weekOffDays: [0] },
              memberIds: [staff.arjun.id],
            },
          ],
          cutoffs: [
            {
              section: 'cutoffs',
              values: { workdayStart: '10:00', halfDayAfter: '10:30', absentAfter: '14:00' },
              memberIds: [staff.arjun.id],
            },
          ],
        },
      },
    });
    expect(res.statusCode, res.body).toBe(200);

    const read = await h.inject({
      method: 'GET',
      url: '/api/owner/rules/overrides',
      headers: as(ownerToken),
    });
    expect(read.statusCode, read.body).toBe(200);
    const overrides = read.json().overrides as {
      id: string;
      section: string;
      label: string | null;
      values: Record<string, unknown>;
      memberIds: string[];
    }[];
    expect(overrides).toHaveLength(2);

    const week = overrides.find((o) => o.section === 'week');
    expect(week?.label).toBe('Floor');
    expect(week?.values).toEqual({ weekOffDays: [0] });
    expect(week?.memberIds).toEqual([staff.arjun.id]);

    const cutoffs = overrides.find((o) => o.section === 'cutoffs');
    expect(cutoffs?.label).toBeNull();
    expect(cutoffs?.values).toEqual({
      workdayStart: '10:00',
      halfDayAfter: '10:30',
      absentAfter: '14:00',
    });

    // The company default is what it was.
    const rules = await h.inject({
      method: 'GET',
      url: '/api/owner/rules',
      headers: as(ownerToken),
    });
    expect(rules.json().weekOffDays).toEqual([0, 6]);
    expect(rules.json().halfDayAfter).toBe('09:15');

    // And the change is on the record, section by section.
    const { rows: audit } = await h.superuser.query(
      `SELECT after FROM audit_log
        WHERE company_id = $1 AND action = 'rules.overrides.update'
        -- Both rows share one transaction's now(), so \`at\` cannot order them; the
        -- serial can.
        ORDER BY id`,
      [companyId],
    );
    expect(audit.map((row) => row.after.section)).toEqual(['week', 'cutoffs']);
  });

  it('shows each person their own rules', async () => {
    const arjun = await h.inject({
      method: 'GET',
      url: '/api/me/rules',
      headers: as(staff.arjun.token),
    });
    expect(arjun.statusCode, arjun.body).toBe(200);
    expect(arjun.json().weekOffDays).toEqual([0]);
    expect(arjun.json().workdayStart).toBe('10:00');
    expect(arjun.json().halfDayAfter).toBe('10:30');
    expect(arjun.json().customised).toEqual(['week', 'cutoffs']);

    const priya = await h.inject({
      method: 'GET',
      url: '/api/me/rules',
      headers: as(staff.priya.token),
    });
    expect(priya.json().weekOffDays).toEqual([0, 6]);
    expect(priya.json().halfDayAfter).toBe('09:15');
    expect(priya.json().customised).toEqual([]);
  });

  /**
   * THE PUNCH PATH. Lateness reads the half-day cutoff, so a 10:00 arrival is the one instant that tells the two cutoffs apart:
   * late for the company's 09:15, on time for the group's 10:30. Today in the company's
   * zone, so the clock-skew check is cleared whatever hour the suite runs.
   */
  it('judges a punch by the person’s own cutoff and freezes their rules onto the day', async () => {
    const todayInIndia = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
      new Date(),
    );
    const punchedAt = new Date(`${todayInIndia}T10:00:00+05:30`).toISOString();
    const checkIn = (token: string) =>
      h.inject({
        method: 'POST',
        url: '/api/attendance/check-in',
        headers: as(token),
        payload: {
          photoKey: null,
          coords: { ...OFFICE, accuracy: 8 },
          clientEventId: randomUUID(),
          punchedAt,
        },
      });

    const priya = await checkIn(staff.priya.token);
    expect(priya.statusCode, priya.body).toBe(201);

    const arjun = await checkIn(staff.arjun.token);
    expect(arjun.statusCode, arjun.body).toBe(201);

    // The response returns once the punch is durable in the outbox; the PostgreSQL row
    // follows on the flush. Draining makes the row's arrival a fact rather than a race.
    await drainOnce({ db: h.outbox, pool: h.pool });

    const { rows } = await h.superuser.query(
      `SELECT rules_snapshot FROM attendance WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [staff.arjun.id],
    );
    expect(rows[0].rules_snapshot.halfDayAfter).toBe('10:30');
    expect(rows[0].rules_snapshot.weekOffDays).toEqual([0]);
    const { rows: late } = await h.superuser.query(
      `SELECT user_id, is_late FROM attendance WHERE user_id = ANY($1) AND work_date = $2`,
      [[staff.priya.id, staff.arjun.id], todayInIndia],
    );
    expect(late.find((r) => r.user_id === staff.priya.id)?.is_late).toBe(true);
    expect(late.find((r) => r.user_id === staff.arjun.id)?.is_late).toBe(false);
    // The reminder grace travels with the day now, too.
    expect(rows[0].rules_snapshot.checkoutReminderMinutes).toBe(30);
  });

  it('refuses a member who is not on this roster', async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: as(ownerToken),
      payload: {
        overrides: {
          hours: [
            {
              section: 'hours',
              values: { minFullDayMinutes: 420, minHalfDayMinutes: 210 },
              memberIds: [randomUUID()],
            },
          ],
        },
      },
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.code).toBe('UNKNOWN_EMPLOYEE');

    // Nothing landed, including the section that was refused.
    const read = await h.inject({
      method: 'GET',
      url: '/api/owner/rules/overrides',
      headers: as(ownerToken),
    });
    expect(read.json().overrides.some((o: { section: string }) => o.section === 'hours')).toBe(
      false,
    );
  });

  it('refuses one person in two groups of the same rule', async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: as(ownerToken),
      payload: {
        overrides: {
          leave: [
            {
              section: 'leave',
              values: { paidLeavePerMonth: 2 },
              memberIds: [staff.arjun.id],
            },
            {
              section: 'leave',
              values: { paidLeavePerMonth: 3 },
              memberIds: [staff.arjun.id],
            },
          ],
        },
      },
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });
});

describe('the nightly sweep', () => {
  /** A Saturday, a Sunday and a Friday in October 2026, all after the fixtures joined. */
  const SATURDAY = '2026-10-17';
  const SUNDAY = '2026-10-18';
  const FRIDAY = '2026-10-16';

  it('marks the Saturday crew absent on a Saturday and nobody else', async () => {
    const result = await asSystem(async (client) => {
      const rules = await loadRules(client, createRulesCache(), companyId, 'Asia/Kolkata');
      if (!rules) throw new Error('no rules');
      return markAbsentForCompany(client, companyId, SATURDAY, rules);
    });
    expect(result.inserted).toBe(1);
    expect(result.skippedReason).toBeUndefined();

    const { rows } = await h.superuser.query(
      `SELECT user_id, rules_snapshot FROM attendance WHERE company_id = $1 AND work_date = $2`,
      [companyId, SATURDAY],
    );
    expect(rows.map((r) => r.user_id)).toEqual([staff.arjun.id]);
    // His own frozen rules, not the company's.
    expect(rows[0].rules_snapshot.weekOffDays).toEqual([0]);
    expect(rows[0].rules_snapshot.halfDayAfter).toBe('10:30');
  });

  it('skips a Sunday for everybody', async () => {
    const result = await asSystem(async (client) => {
      const rules = await loadRules(client, createRulesCache(), companyId, 'Asia/Kolkata');
      if (!rules) throw new Error('no rules');
      return markAbsentForCompany(client, companyId, SUNDAY, rules);
    });
    expect(result.inserted).toBe(0);
    expect(result.skippedReason).toBe('weekend');
  });

  it('marks everybody on a working day, each with their own rules', async () => {
    const result = await asSystem(async (client) => {
      const rules = await loadRules(client, createRulesCache(), companyId, 'Asia/Kolkata');
      if (!rules) throw new Error('no rules');
      return markAbsentForCompany(client, companyId, FRIDAY, rules);
    });
    // Priya and Arjun; the owner joined today and was not on the roster that Friday.
    expect(result.inserted).toBe(2);

    const { rows } = await h.superuser.query(
      `SELECT user_id, rules_snapshot FROM attendance WHERE company_id = $1 AND work_date = $2`,
      [companyId, FRIDAY],
    );
    const byUser = new Map(rows.map((r) => [r.user_id, r.rules_snapshot]));
    expect(byUser.get(staff.priya.id)?.halfDayAfter).toBe('09:15');
    expect(byUser.get(staff.arjun.id)?.halfDayAfter).toBe('10:30');
  });
});

describe('removing groups', () => {
  it('an empty list for a card removes its groups and nothing else', async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: as(ownerToken),
      payload: { overrides: { week: [] } },
    });
    expect(res.statusCode, res.body).toBe(200);

    const read = await h.inject({
      method: 'GET',
      url: '/api/owner/rules/overrides',
      headers: as(ownerToken),
    });
    expect(read.json().overrides.map((o: { section: string }) => o.section)).toEqual([
      'cutoffs',
    ]);

    const arjun = await h.inject({
      method: 'GET',
      url: '/api/me/rules',
      headers: as(staff.arjun.token),
    });
    expect(arjun.json().weekOffDays).toEqual([0, 6]);
    expect(arjun.json().halfDayAfter).toBe('10:30');
    expect(arjun.json().customised).toEqual(['cutoffs']);
  });
});

describe('overtime is paid', () => {
  const PERIOD = '2026-10';

  async function setPay(userId: string, overtimeRate: string | null) {
    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${userId}/compensation`,
      headers: as(ownerToken),
      payload: {
        // 31,000 over October's 31 days: a daily rate of exactly 1,000.
        monthlySalary: '31000.00',
        pfPercent: '0',
        allowance: '0.00',
        overtimeRate,
        customFields: [],
        effectiveFrom: '2026-01-01',
      },
    });
    expect(res.statusCode, res.body).toBe(201);
  }

  async function approvedOvertime(
    userId: string,
    workDate: string,
    minutes: number,
    fullDay: number,
  ) {
    await h.superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, live_status,
                               worked_minutes, overtime_minutes, overtime_approved, rules_snapshot)
       VALUES ($1, $2, $3, 'present', 'checked_out', $4, $5, true, $6::jsonb)`,
      [
        companyId,
        userId,
        workDate,
        fullDay + minutes,
        minutes,
        JSON.stringify({
          minFullDayMinutes: fullDay,
          halfDayAfter: '09:15',
          absentAfter: '13:00',
        }),
      ],
    );
  }

  it('at a flat price per hour when the pay record names one', async () => {
    await setPay(staff.arjun.id, '100.00');
    await approvedOvertime(staff.arjun.id, '2026-10-05', 90, 480);

    const res = await h.inject({
      method: 'GET',
      url: `/api/owner/salary/${staff.arjun.id}?period=${PERIOD}`,
      headers: as(ownerToken),
    });
    expect(res.statusCode, res.body).toBe(200);
    const month = res.json().months[0];
    expect(month.overtimeMinutes).toBe(90);
    expect(month.overtimePay).toBe('150.00');
    expect(month.overtimeRate).toBe('100.00');
    expect(res.json().totals.overtimePay).toBe('150.00');
  });

  it('by salary otherwise — the daily rate over the day’s own full-day hours', async () => {
    await setPay(staff.priya.id, null);
    await approvedOvertime(staff.priya.id, '2026-10-06', 120, 480);

    const res = await h.inject({
      method: 'GET',
      url: `/api/me/salary?period=${PERIOD}`,
      headers: as(staff.priya.token),
    });
    expect(res.statusCode, res.body).toBe(200);
    const month = res.json().months[0];
    // 1,000 a day over eight hours is 125 an hour; two hours is 250.
    expect(month.overtimeMinutes).toBe(120);
    expect(month.overtimePay).toBe('250.00');
    expect(month.overtimeRate).toBeNull();
  });

  it('is on the roster and in the compensation history', async () => {
    const roster = await h.inject({
      method: 'GET',
      url: '/api/owner/employees',
      headers: as(ownerToken),
    });
    const arjun = roster.json().employees.find((e: { id: string }) => e.id === staff.arjun.id);
    expect(arjun.overtimeRate).toBe('100.00');
    const priya = roster.json().employees.find((e: { id: string }) => e.id === staff.priya.id);
    expect(priya.overtimeRate).toBeNull();

    const history = await h.inject({
      method: 'GET',
      url: `/api/owner/employees/${staff.arjun.id}/compensation`,
      headers: as(ownerToken),
    });
    expect(history.json().history[0].overtimeRate).toBe('100.00');
  });
});

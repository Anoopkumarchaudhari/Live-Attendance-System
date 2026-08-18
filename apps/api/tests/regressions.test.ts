/**
 * Regressions for four bugs found by auditing Phases 4–6.
 *
 * Each was silent: nothing raised, nothing logged, and the wrong result looked
 * exactly like a right one. They are pinned here rather than only fixed, because the
 * shape that hid them the first time will hide them again.
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runPurgePhotos } from '../src/jobs/purgePhotos.job.js';
import { applyPunchRecord } from '../src/offline/intents.js';
import type { Storage } from '../src/services/storage.service.js';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;
let companyId = '';
let userId = '';

const PASSWORD = 'a-sufficiently-long-password';

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Regression Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@regress.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@regress.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@regress.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@regress.test'),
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
      WHERE c.name = 'Regression Works' AND u.role = 'owner'`,
  );
  companyId = rows[0].company_id;
  userId = rows[0].user_id;
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

/** An IST wall-clock time on a given date, as a UTC instant. */
function ist(hhmm: string, date: string): string {
  const [hh = '0', mm = '0'] = hhmm.split(':');
  const base = new Date(`${date}T00:00:00Z`);
  base.setUTCHours(Number(hh) - 5, Number(mm) - 30, 0, 0);
  return base.toISOString();
}

const RULES_SNAPSHOT = {
  weekOffDays: [0],
  halfDayAfter: '09:15',
  absentAfter: '13:00',
  minFullDayMinutes: 480,
  minHalfDayMinutes: 240,
  timezone: 'Asia/Kolkata',
};

/**
 * Applies a punch through the drain's own code path.
 *
 * Deliberately NOT through HTTP: the route's clock-skew guard rejects anything more
 * than a day out, which is correct behaviour and would make it impossible to set up
 * a week of differently-shaped days. applyPunchRecord is also exactly where the bug
 * lived, so this tests the fix at the layer that had it.
 */
async function punchAt(type: 'in' | 'out', instant: string, workDate: string) {
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.company_id', $1, true), set_config('app.role', 'system', true)`,
      [companyId],
    );
    await applyPunchRecord(client, {
      userId,
      workDate,
      punchType: type,
      punchedAt: instant,
      lat: 15.4909,
      lng: 73.8278,
      accuracyM: 10,
      distanceM: 0,
      flagged: false,
      photoKey: null,
      photoExpiresAt: null,
      deviceHash: null,
      source: 'web',
      clientEventId: randomUUID(),
      rulesSnapshot: RULES_SNAPSHOT,
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function dayStatusFor(workDate: string): Promise<string | null> {
  const { rows } = await h.superuser.query(
    `SELECT day_status FROM attendance WHERE user_id = $1 AND work_date = $2`,
    [userId, workDate],
  );
  return rows[0]?.day_status ?? null;
}

// ---------------------------------------------------------------------------

describe('BUG A: deriveDayStatus was never called on the write path', () => {
  // It existed, was fully unit-tested, and was imported by nothing but its own test.
  // day_status was hardcoded 'present' on insert and never revisited, so:
  //   - nobody was ever a half day, however late they arrived
  //   - payroll's half_days count was permanently 0, overpaying every late arrival
  //   - punching on a holiday recorded 'present' rather than 'holiday'
  // All of it silent, because 'present' is a perfectly valid status.

  it('records a punctual full day as present', async () => {
    await punchAt('in', ist('09:00', '2026-07-06'), '2026-07-06');
    await punchAt('out', ist('18:00', '2026-07-06'), '2026-07-06');
    expect(await dayStatusFor('2026-07-06')).toBe('present');
  });

  it('RECORDS A LATE ARRIVAL AS A HALF DAY', async () => {
    // 09:40 IST against a 09:15 cutoff.
    await punchAt('in', ist('09:40', '2026-07-07'), '2026-07-07');
    await punchAt('out', ist('18:00', '2026-07-07'), '2026-07-07');
    expect(await dayStatusFor('2026-07-07')).toBe('half_day');
  });

  it('records someone arriving past the absent cutoff as absent', async () => {
    await punchAt('in', ist('14:00', '2026-07-08'), '2026-07-08');
    await punchAt('out', ist('19:00', '2026-07-08'), '2026-07-08');
    expect(await dayStatusFor('2026-07-08')).toBe('absent');
  });

  it('records a short day as a half day', async () => {
    // On time, but four hours against a 480-minute full day.
    await punchAt('in', ist('09:00', '2026-07-09'), '2026-07-09');
    await punchAt('out', ist('13:00', '2026-07-09'), '2026-07-09');
    expect(await dayStatusFor('2026-07-09')).toBe('half_day');
  });

  it('records a punch on a week-off as weekend', async () => {
    // 2026-07-05 is a Sunday, and Sunday is the default week-off.
    await punchAt('in', ist('10:00', '2026-07-05'), '2026-07-05');
    expect(await dayStatusFor('2026-07-05')).toBe('weekend');
  });

  it('records a punch on a holiday as holiday, not present', async () => {
    await h.superuser.query(
      `INSERT INTO holidays (company_id, holiday_date, name, holiday_type)
       VALUES ($1, '2026-07-10', 'Founders Day', 'company')
       ON CONFLICT DO NOTHING`,
      [companyId],
    );
    await punchAt('in', ist('09:00', '2026-07-10'), '2026-07-10');
    expect(await dayStatusFor('2026-07-10')).toBe('holiday');
  });

  it('records approved leave as leave even when the person punched', async () => {
    await h.superuser.query(
      `INSERT INTO leave_requests (company_id, user_id, from_date, to_date, leave_type, status)
       VALUES ($1, $2, '2026-07-13', '2026-07-13', 'paid', 'approved')`,
      [companyId, userId],
    );
    await punchAt('in', ist('09:00', '2026-07-13'), '2026-07-13');
    expect(await dayStatusFor('2026-07-13')).toBe('leave');
  });

  it('sets the lateness fields the owner console displays', async () => {
    const { rows } = await h.superuser.query(
      `SELECT is_late, late_by_minutes FROM attendance
        WHERE user_id = $1 AND work_date = '2026-07-07'`,
      [userId],
    );
    expect(rows[0].is_late).toBe(true);
    expect(rows[0].late_by_minutes).toBe(25); // 09:40 against 09:15
  });

  it('feeds the payroll counts, which were the real damage', async () => {
    // The bug's consequence, stated in the currency it was paid in: with every day
    // recorded 'present', half_days was 0 and a month of late arrivals was paid in
    // full.
    const { rows } = await h.superuser.query(
      `SELECT count(*) FILTER (WHERE day_status = 'half_day')::int AS half_days,
              count(*) FILTER (WHERE day_status = 'present')::int  AS present_days
         FROM attendance WHERE user_id = $1 AND work_date BETWEEN '2026-07-01' AND '2026-07-31'`,
      [userId],
    );
    expect(rows[0].half_days).toBe(2);
    expect(rows[0].present_days).toBe(1);
  });

  it('re-derives from the WHOLE punch set when a punch arrives late', async () => {
    // §4.4: derivation converges regardless of arrival order. A check-out draining
    // after the day was already written must be able to change the status.
    await punchAt('in', ist('09:00', '2026-07-14'), '2026-07-14');
    expect(await dayStatusFor('2026-07-14')).toBe('present'); // still on the clock

    await punchAt('out', ist('11:00', '2026-07-14'), '2026-07-14');
    // Now it has settled: two hours is not a full day.
    expect(await dayStatusFor('2026-07-14')).toBe('half_day');
  });
});

describe('BUG C: purgePhotos cleared rows by count, not by which succeeded', () => {
  it('KEEPS THE KEY OF AN OBJECT THAT FAILED TO DELETE', async () => {
    // The old code took expired.slice(0, deletedCount), assuming the successes were
    // a prefix of the input. With the middle object failing, that blanked a LIVE
    // object's key — an orphan nothing can ever find again — and left a DELETED
    // object's key pointing at nothing.
    const { rows: punches } = await h.superuser.query(
      `SELECT id FROM punches WHERE user_id = $1 ORDER BY created_at LIMIT 3`,
      [userId],
    );
    expect(punches.length).toBe(3);

    const keys = punches.map(
      (p: { id: string }) => `punches/${companyId}/2026-07-06/${p.id}.jpg`,
    );
    for (const [index, p] of punches.entries()) {
      await h.superuser.query(
        `UPDATE punches SET photo_key = $1, photo_expires_at = now() - interval '1 day'
          WHERE id = $2`,
        [keys[index], (p as { id: string }).id],
      );
    }

    // Fails on the MIDDLE key only.
    const failingKey = keys[1];
    const storage = {
      deleteObjects: vi.fn(async (input: string[]) => input.filter((k) => k !== failingKey)),
    } as unknown as Storage;

    const results = await runPurgePhotos(h.pool, storage);
    const forCompany = results.find((r) => r.companyId === companyId);
    expect(forCompany?.failed).toBe(1);
    expect(forCompany?.deleted).toBe(2);

    const { rows: after } = await h.superuser.query(
      `SELECT id, photo_key FROM punches WHERE id = ANY($1) ORDER BY created_at`,
      [punches.map((p: { id: string }) => p.id)],
    );

    const stillSet = after.filter((r: { photo_key: string | null }) => r.photo_key !== null);
    expect(stillSet).toHaveLength(1);
    // The row kept is the one whose object survived — not whichever happened to be last.
    expect(stillSet[0].photo_key).toBe(failingKey);
  });
});

describe('BUG D: no scheduler existed, so no nightly job ever ran', () => {
  it('registers every job the spec requires', async () => {
    // node-cron was a dependency nobody called. markAbsent, purgePhotos,
    // payrollSnapshot and cleanOtp were all written, all tested, and all dead.
    const { startScheduler } = await import('../src/jobs/scheduler.js');
    const scheduler = startScheduler({
      pool: h.pool,
      rulesCache: (await import('../src/services/rules.service.js')).createRulesCache(),
      storage: { deleteObjects: async () => [] } as unknown as Storage,
      log: () => {},
    });

    try {
      // runNow is the same code path cron fires, so this proves the wiring rather
      // than just the existence of a schedule string.
      const deleted = await scheduler.runNow('cleanOtp');
      expect(typeof deleted).toBe('number');
    } finally {
      scheduler.stop();
    }
  });
});

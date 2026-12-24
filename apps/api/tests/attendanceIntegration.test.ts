/**
 * Phase 6 Definition of Done — the half that needs a database.
 *
 *   - Loading company A's rules then company B's returns two different cutoffs
 *   - markAbsent skips weekends, holidays, approved leave and pre-joining dates
 *   - A presigned URL issued for company A cannot write to company B's key prefix
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRulesCache, loadRules, invalidateRules } from '../src/services/rules.service.js';
import { markAbsentForCompany, runMarkAbsent } from '../src/jobs/markAbsent.job.js';
import { drainOnce } from '../src/offline/syncWorker.js';
import type { DerivationRules } from '../src/services/attendance.service.js';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;
const PASSWORD = 'a-sufficiently-long-password';

interface Tenant {
  companyId: string;
  ownerId: string;
  companyCode: string;
  token: string;
}

const alpha = {} as Tenant;
const beta = {} as Tenant;

async function provision(name: string, email: string): Promise<Tenant> {
  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: name,
      ownerName: 'Owner',
      email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email, purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: { email, purpose: 'signup', code: latestOtpFor(h, email) },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });

  const { rows } = await h.superuser.query(
    `SELECT c.id AS company_id, c.company_code, u.id AS user_id
       FROM companies c JOIN users u ON u.company_id = c.id
      WHERE c.name = $1 AND u.role = 'owner'`,
    [name],
  );

  /*
   * FACE ATTENDANCE OFF for this fixture.
   *
   * 0013 made it the default, so a company provisioned through real onboarding now
   * requires a photo before anybody can punch. That is correct, and it is beside the
   * point here: this file is about the geofence, the photo-key pipeline and offline
   * durability, none of which involve a face. Leaving it on would make every punch in
   * the file fail with FACE_ENROLMENT_REQUIRED, and the failures would say nothing
   * about the behaviour actually under test.
   *
   * The face rule has its own file — facePunchVerification.test.ts — which turns it
   * on and attacks it directly.
   */
  await h.superuser.query(
    `UPDATE attendance_rules SET require_face_punch = false WHERE company_id = $1`,
    [rows[0].company_id],
  );

  return {
    companyId: rows[0].company_id,
    ownerId: rows[0].user_id,
    companyCode: rows[0].company_code,
    token: complete.json().accessToken,
  };
}

async function asSystem<T>(
  companyId: string,
  fn: (client: import('pg').PoolClient) => Promise<T>,
): Promise<T> {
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

beforeAll(async () => {
  h = await startHarness();
  Object.assign(alpha, await provision('Alpha Works', 'owner@alpha6.test'));
  Object.assign(beta, await provision('Beta Works', 'owner@beta6.test'));

  // Deliberately different cutoffs, so a cache that mixed them up would be visible.
  await h.superuser.query(
    `UPDATE attendance_rules SET half_day_after = '09:15', absent_after = '13:00',
            geofence_lat = 15.4909, geofence_lng = 73.8278, geofence_radius_m = 50
      WHERE company_id = $1`,
    [alpha.companyId],
  );
  /*
   * BETA WORKS EVERY DAY OF THE WEEK — `week_off_days = '{}'`.
   *
   * The late-reason tests further down punch beta's owner in TODAY and assert the day is
   * a 'half_day'. A new company's default week-off is Saturday and Sunday, and on a
   * week-off the day is 'weekend' whatever time anybody arrives — so those tests passed
   * Monday to Friday and failed on every weekend run, which is exactly how CI found
   * them: a push on a Saturday, a red build, and nothing wrong with the code.
   *
   * An empty week-off rather than a fixed past weekday for the punch: the punch has to
   * be TODAY to clear the clock-skew check and for the "editable today" assertion to
   * mean anything, so it is the calendar that is pinned and not the date.
   *
   * Set HERE, before any request, because the API caches a company's rules on first use
   * — an UPDATE made later in the file would be invisible to the punch it was for.
   * Nothing else in this file reads beta's week-off: markAbsent passes its own.
   */
  await h.superuser.query(
    `UPDATE attendance_rules SET half_day_after = '10:45', absent_after = '15:30',
            geofence_lat = 28.6139, geofence_lng = 77.2090, geofence_radius_m = 200,
            week_off_days = '{}'
      WHERE company_id = $1`,
    [beta.companyId],
  );
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

// ---------------------------------------------------------------------------
// §6.7 — the rules cache
// ---------------------------------------------------------------------------

describe('§6.7 the rules cache is keyed by company', () => {
  it('LOADING A THEN B RETURNS TWO DIFFERENT CUTOFFS', async () => {
    // The DoD item, and the bug §6.7 calls catastrophic: a singleton cache judges
    // company B by company A's cutoff, raises no error, and surfaces a month later
    // as wrong attendance and wrong salaries.
    const cache = createRulesCache();

    const rulesA = await asSystem(alpha.companyId, (c) =>
      loadRules(c, cache, alpha.companyId, 'Asia/Kolkata'),
    );
    const rulesB = await asSystem(beta.companyId, (c) =>
      loadRules(c, cache, beta.companyId, 'Asia/Kolkata'),
    );

    expect(rulesA?.halfDayAfter).toBe('09:15');
    expect(rulesB?.halfDayAfter).toBe('10:45');
    expect(rulesA?.halfDayAfter).not.toBe(rulesB?.halfDayAfter);

    // And the geofences, which is the other half of the same bug.
    expect(rulesA?.geofence.radiusM).toBe(50);
    expect(rulesB?.geofence.radiusM).toBe(200);
  });

  it('still returns A correctly after B has been loaded', async () => {
    // The order that catches a last-write-wins singleton: load A, load B, re-read A.
    const cache = createRulesCache();

    await asSystem(alpha.companyId, (c) => loadRules(c, cache, alpha.companyId, 'Asia/Kolkata'));
    await asSystem(beta.companyId, (c) => loadRules(c, cache, beta.companyId, 'Asia/Kolkata'));
    const againA = await asSystem(alpha.companyId, (c) =>
      loadRules(c, cache, alpha.companyId, 'Asia/Kolkata'),
    );

    expect(againA?.halfDayAfter).toBe('09:15');
    expect(againA?.companyId).toBe(alpha.companyId);
  });

  it('serves the second read from cache without a second query', async () => {
    const cache = createRulesCache();
    await asSystem(alpha.companyId, (c) => loadRules(c, cache, alpha.companyId, 'Asia/Kolkata'));
    expect(cache.has(alpha.companyId)).toBe(true);

    // A read with a deliberately broken client proves it never touched the database.
    const broken = {
      query: () => {
        throw new Error('the cache should have answered this');
      },
    } as unknown as import('pg').PoolClient;
    const cached = await loadRules(broken, cache, alpha.companyId, 'Asia/Kolkata');
    expect(cached?.halfDayAfter).toBe('09:15');
  });

  it('refuses to serve an entry whose company does not match its key', async () => {
    // Belt and braces: the failure this whole design exists to prevent must be loud
    // if it ever happens, not silent.
    const cache = createRulesCache();
    const rulesA = await asSystem(alpha.companyId, (c) =>
      loadRules(c, cache, alpha.companyId, 'Asia/Kolkata'),
    );
    if (!rulesA) throw new Error('expected rules');

    // Poison the cache the way a keying bug would.
    cache.set(beta.companyId, rulesA);
    await expect(
      loadRules({} as import('pg').PoolClient, cache, beta.companyId, 'Asia/Kolkata'),
    ).rejects.toThrow(/Refusing to judge one company by another/);
  });

  it('drops an entry when the owner saves the rules', async () => {
    const cache = createRulesCache();
    await asSystem(alpha.companyId, (c) => loadRules(c, cache, alpha.companyId, 'Asia/Kolkata'));

    await h.superuser.query(
      `UPDATE attendance_rules SET half_day_after = '09:45' WHERE company_id = $1`,
      [alpha.companyId],
    );
    invalidateRules(cache, alpha.companyId);

    const fresh = await asSystem(alpha.companyId, (c) =>
      loadRules(c, cache, alpha.companyId, 'Asia/Kolkata'),
    );
    expect(fresh?.halfDayAfter).toBe('09:45');

    await h.superuser.query(
      `UPDATE attendance_rules SET half_day_after = '09:15' WHERE company_id = $1`,
      [alpha.companyId],
    );
  });
});

// ---------------------------------------------------------------------------
// §6.5 — markAbsent
// ---------------------------------------------------------------------------

describe('§6.5 markAbsent', () => {
  const rules: DerivationRules = {
    weekOffDays: [0],
    halfDayAfter: '09:15',
    absentAfter: '13:00',
    minFullDayMinutes: 480,
    minHalfDayMinutes: 240,
    timezone: 'Asia/Kolkata',
  };

  let joiner = '';
  let leaver = '';
  let puncher = '';
  let regular = '';

  beforeAll(async () => {
    const mkUser = async (name: string, email: string, joiningDate: string | null) => {
      const { rows } = await h.superuser.query(
        `INSERT INTO users (company_id, role, status, name, email, password_hash,
                            employee_code, joining_date)
         VALUES ($1, 'employee', 'approved', $2, $3, 'x', $4, $5) RETURNING id`,
        [alpha.companyId, name, email, `EMP${Math.floor(Math.random() * 100000)}`, joiningDate],
      );
      return rows[0].id as string;
    };

    joiner = await mkUser('Late Joiner', 'joiner@alpha6.test', '2026-07-20');
    leaver = await mkUser('On Leave', 'leaver@alpha6.test', '2026-01-01');
    puncher = await mkUser('Already Punched', 'puncher@alpha6.test', '2026-01-01');
    // The owner's joining_date is set to the provisioning date, which is after the
    // dates these tests use — so the owner is correctly excluded as pre-joining and
    // cannot be the one expected to be marked absent.
    regular = await mkUser('Regular Staff', 'regular@alpha6.test', '2026-01-01');

    await h.superuser.query(
      `INSERT INTO leave_requests (company_id, user_id, from_date, to_date, leave_type, status)
       VALUES ($1, $2, '2026-07-15', '2026-07-17', 'paid', 'approved')`,
      [alpha.companyId, leaver],
    );
    await h.superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
       VALUES ($1, $2, '2026-07-15', 'present', '{}'::jsonb)`,
      [alpha.companyId, puncher],
    );
    await h.superuser.query(
      `INSERT INTO holidays (company_id, holiday_date, name, holiday_type)
       VALUES ($1, '2026-07-16', 'Test Holiday', 'company')`,
      [alpha.companyId],
    );
  });

  it('SKIPS A WEEK-OFF', async () => {
    // 2026-07-19 is a Sunday.
    const result = await asSystem(alpha.companyId, (c) =>
      markAbsentForCompany(c, alpha.companyId, '2026-07-19', rules),
    );
    expect(result.skippedReason).toBe('weekend');
    expect(result.inserted).toBe(0);

    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM attendance WHERE company_id = $1 AND work_date = '2026-07-19'`,
      [alpha.companyId],
    );
    expect(rows[0].n).toBe(0);
  });

  it('SKIPS A HOLIDAY', async () => {
    const result = await asSystem(alpha.companyId, (c) =>
      markAbsentForCompany(c, alpha.companyId, '2026-07-16', rules),
    );
    expect(result.skippedReason).toBe('holiday');
    expect(result.inserted).toBe(0);
  });

  it('SKIPS APPROVED LEAVE, A PRE-JOINING DATE, AND AN EXISTING ROW', async () => {
    // 2026-07-15 is a Wednesday. Of the five staff:
    //   regular  -> marked absent
    //   owner    -> joining_date is the provisioning date, later than this
    //   joiner   -> joined on the 20th, so the 15th is not their day
    //   leaver   -> approved leave covers the 15th
    //   puncher  -> already has an attendance row
    const result = await asSystem(alpha.companyId, (c) =>
      markAbsentForCompany(c, alpha.companyId, '2026-07-15', rules),
    );
    expect(result.inserted).toBe(1);

    const { rows } = await h.superuser.query(
      `SELECT user_id, day_status FROM attendance
        WHERE company_id = $1 AND work_date = '2026-07-15' ORDER BY user_id`,
      [alpha.companyId],
    );

    const byUser = new Map(rows.map((r) => [r.user_id, r.day_status]));
    expect(byUser.get(regular)).toBe('absent');
    expect(byUser.has(alpha.ownerId)).toBe(false);
    expect(byUser.has(joiner)).toBe(false);
    expect(byUser.has(leaver)).toBe(false);
    // Untouched, not overwritten.
    expect(byUser.get(puncher)).toBe('present');
  });

  it('is idempotent — a second run inserts nothing', async () => {
    const again = await asSystem(alpha.companyId, (c) =>
      markAbsentForCompany(c, alpha.companyId, '2026-07-15', rules),
    );
    expect(again.inserted).toBe(0);
  });

  it('marks the joiner absent on a day after they joined', async () => {
    // 2026-07-22, a Wednesday after the 20th.
    await asSystem(alpha.companyId, (c) =>
      markAbsentForCompany(c, alpha.companyId, '2026-07-22', rules),
    );
    const { rows } = await h.superuser.query(
      `SELECT day_status FROM attendance WHERE user_id = $1 AND work_date = '2026-07-22'`,
      [joiner],
    );
    expect(rows[0]?.day_status).toBe('absent');
  });

  it('never writes into another company', async () => {
    await runMarkAbsent(h.pool, new Date('2026-07-23T18:00:00Z'), async (client, companyId) => {
      const cache = createRulesCache();
      return loadRules(client, cache, companyId, 'Asia/Kolkata');
    });

    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM attendance a
         JOIN users u ON u.id = a.user_id
        WHERE a.company_id <> u.company_id`,
    );
    expect(rows[0].n).toBe(0);
  });

  /**
   * THE BUG THIS EXISTS FOR: attendance that stops several days ago.
   *
   * The job used to mark exactly one day — the one it woke on — so a day's absences
   * depended on the server being alive at 00:15. A deploy, a restart, a crash or a host
   * that was off over a weekend all land on that, and the loss is silent and permanent:
   * nothing retries, the days simply have no rows, and every screen reads that as days
   * on which nobody was expected. An owner opening the attendance table sees it stop on
   * the 21st with no explanation anywhere.
   */
  describe('catching up after the server was not running', () => {
    let sleeper = '';

    beforeAll(async () => {
      const { rows } = await h.superuser.query(
        `INSERT INTO users (company_id, role, status, name, email, password_hash,
                            employee_code, joining_date)
         VALUES ($1, 'employee', 'approved', 'Gap Sleeper', 'gap@alpha6.test', 'x',
                 'EMPGAP', '2026-01-01') RETURNING id`,
        [alpha.companyId],
      );
      sleeper = rows[0].id;

      // The last day anything was recorded — a Monday. Everything after it is the gap.
      await h.superuser.query(
        `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
         VALUES ($1, $2, '2026-09-07', 'present', '{}'::jsonb)`,
        [alpha.companyId, sleeper],
      );
      await h.superuser.query(
        `DELETE FROM attendance WHERE company_id = $1 AND work_date > '2026-09-07'`,
        [alpha.companyId],
      );
    });

    it('fills every working day it missed, not just today', async () => {
      /*
       * 18:00Z is 23:30 IST — still the 11th, which is the hour this job actually runs
       * near. The company's local date is what the whole job is keyed on, so getting
       * this wrong in a test is the same mistake the job exists to avoid.
       */
      const results = await runMarkAbsent(
        h.pool,
        new Date('2026-09-11T18:00:00Z'),
        async (client, companyId) =>
          loadRules(client, createRulesCache(), companyId, 'Asia/Kolkata'),
      );

      const alphaResult = results.find((r) => r.companyId === alpha.companyId);
      expect(alphaResult?.workDate, 'the run is still dated today').toBe('2026-09-11');
      /*
       * The whole window, not the size of the gap — the run sweeps every one of the last
       * 31 days and lets `NOT EXISTS` decide which of them have anything to do. What was
       * actually repaired is the date list asserted below; `inserted` is the count.
       */
      expect(alphaResult?.caughtUp).toBe(32);

      const { rows } = await h.superuser.query(
        `SELECT work_date::text AS d FROM attendance
          WHERE user_id = $1 AND work_date > '2026-09-07' ORDER BY work_date`,
        [sleeper],
      );
      expect(rows.map((r: { d: string }) => r.d)).toEqual([
        '2026-09-08',
        '2026-09-09',
        '2026-09-10',
        '2026-09-11',
      ]);
    });

    /**
     * The catch-up must be as safe to re-run as the single-day job always was — it runs
     * at every boot now, so "twice in a minute" is an ordinary deploy rather than an
     * unusual event.
     */
    it('is a no-op the second time', async () => {
      const before = await h.superuser.query(
        `SELECT count(*)::int AS n FROM attendance WHERE company_id = $1`,
        [alpha.companyId],
      );

      const results = await runMarkAbsent(
        h.pool,
        new Date('2026-09-11T18:00:00Z'),
        async (client, companyId) =>
          loadRules(client, createRulesCache(), companyId, 'Asia/Kolkata'),
      );
      expect(results.find((r) => r.companyId === alpha.companyId)?.inserted).toBe(0);

      const after = await h.superuser.query(
        `SELECT count(*)::int AS n FROM attendance WHERE company_id = $1`,
        [alpha.companyId],
      );
      expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    /**
     * A HOLE IN THE MIDDLE OF THE MONTH, WHICH IS THE CASE THAT WAS SHIPPED BROKEN.
     *
     * The first version of this catch-up resumed from `max(work_date)`. On a live system
     * that is almost always today — somebody punched an hour ago — so "resume from the
     * day after the maximum" resolved to tomorrow, clamped back to today, and swept one
     * day. Anything missing BEHIND the newest row stayed missing forever.
     *
     * Production had exactly this: a Saturday with no rows at all and a Wednesday with
     * one row out of seven, both a fortnight old, both invisible to a job that believed
     * it was caught up because the newest row was recent.
     */
    it('fills a gap BEHIND the most recent row, not just the trailing edge', async () => {
      // A complete run of days, then holes punched in the middle of it, with today left
      // intact — so `max(work_date)` still reports today and reports it truthfully.
      await h.superuser.query(
        `DELETE FROM attendance WHERE company_id = $1 AND work_date IN ('2026-09-16','2026-09-18')`,
        [alpha.companyId],
      );

      const before = await h.superuser.query(
        `SELECT count(*)::int AS n FROM attendance
          WHERE company_id = $1 AND work_date IN ('2026-09-16','2026-09-18')`,
        [alpha.companyId],
      );
      expect(before.rows[0].n, 'the holes are real before the run').toBe(0);

      // 2026-09-21 is a Monday; the newest rows are recent, so the old resume logic
      // would have swept that day alone and left both holes behind it.
      await runMarkAbsent(
        h.pool,
        new Date('2026-09-21T18:00:00Z'),
        async (client, companyId) =>
          loadRules(client, createRulesCache(), companyId, 'Asia/Kolkata'),
      );

      const after = await h.superuser.query(
        `SELECT work_date::text AS d, count(*)::int AS n FROM attendance
          WHERE company_id = $1 AND work_date IN ('2026-09-16','2026-09-18')
          GROUP BY work_date ORDER BY work_date`,
        [alpha.companyId],
      );
      expect(
        after.rows.map((r: { d: string }) => r.d),
        'both interior holes are filled',
      ).toEqual(['2026-09-16', '2026-09-18']);
    });

    /**
     * THE MORNING AFTER AN OUTAGE, WITH ONE EARLY PUNCH.
     *
     * `max(work_date)` says which day was last TOUCHED, not which day was finished, and
     * one person punching is enough to touch today. Resuming from "the day after the
     * maximum" would then skip today altogether — recording that one person and leaving
     * every colleague with no row, on exactly the day the repair exists to cover.
     */
    it('still marks today when one person has already punched into it', async () => {
      const { rows: mate } = await h.superuser.query(
        `INSERT INTO users (company_id, role, status, name, email, password_hash,
                            employee_code, joining_date)
         VALUES ($1, 'employee', 'approved', 'Early Bird', 'early@alpha6.test', 'x',
                 'EMPEARLY', '2026-01-01') RETURNING id`,
        [alpha.companyId],
      );

      // Their colleague is already recorded for today; nobody else is.
      await h.superuser.query(
        `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
         VALUES ($1, $2, '2026-09-14', 'present', '{}'::jsonb)`,
        [alpha.companyId, mate[0].id],
      );

      await runMarkAbsent(
        h.pool,
        new Date('2026-09-14T18:00:00Z'),
        async (client, companyId) =>
          loadRules(client, createRulesCache(), companyId, 'Asia/Kolkata'),
      );

      const { rows } = await h.superuser.query(
        `SELECT day_status FROM attendance WHERE user_id = $1 AND work_date = '2026-09-14'`,
        [sleeper],
      );
      expect(rows[0]?.day_status, 'the colleague who did not punch must be absent').toBe(
        'absent',
      );

      // And the one who did punch is untouched.
      const { rows: kept } = await h.superuser.query(
        `SELECT day_status FROM attendance WHERE user_id = $1 AND work_date = '2026-09-14'`,
        [mate[0].id],
      );
      expect(kept[0].day_status).toBe('present');
    });

    /**
     * A REAL PUNCH IN THE MIDDLE OF THE GAP SURVIVES.
     *
     * The catch-up walks days the server did not see, and somebody working offline is
     * exactly the person whose punches sync late — so a day inside the gap can already
     * carry a real record by the time this runs. Overwriting one with 'absent' would be
     * the job destroying attendance rather than recording its absence.
     */
    it('never overwrites a day that already has a record', async () => {
      await h.superuser.query(
        `UPDATE attendance SET day_status = 'half_day'
          WHERE user_id = $1 AND work_date = '2026-09-09'`,
        [sleeper],
      );

      await runMarkAbsent(
        h.pool,
        new Date('2026-09-11T18:00:00Z'),
        async (client, companyId) =>
          loadRules(client, createRulesCache(), companyId, 'Asia/Kolkata'),
      );

      const { rows } = await h.superuser.query(
        `SELECT day_status FROM attendance WHERE user_id = $1 AND work_date = '2026-09-09'`,
        [sleeper],
      );
      expect(rows[0].day_status).toBe('half_day');
    });
  });
});

// ---------------------------------------------------------------------------
// §6.6 — the photo pipeline over HTTP
// ---------------------------------------------------------------------------

describe('§6.6 the photo pipeline', () => {
  /**
   * THE PAYLOAD IS THE ONE THE BROWSER ACTUALLY SENDS.
   *
   * These tests used to include `punchType: 'in'`, because the schema asked for it.
   * Nothing in the app ever sent it, nothing on the server ever read it, and so every
   * upload the web app attempted was rejected 400 — for the entire life of the
   * feature. The Live pages swallow an upload failure by design (a punch must not be
   * lost because its photo was not), so the only symptom was punch photos silently
   * never existing.
   *
   * A test that sends the fields the schema wants proves the schema agrees with
   * itself. Sending what the client sends is what would have caught this.
   */
  it('issues a key under the caller company, never a client-chosen path', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: { authorization: `Bearer ${alpha.token}` },
      payload: { contentLength: 80_000 },
    });

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().photoKey).toMatch(new RegExp(`^punches/${alpha.companyId}/\\d{4}-\\d{2}-\\d{2}/`));
    // Compression parameters travel with the URL: a raw phone photo is ~50× budget.
    expect(res.json().maxDimension).toBe(400);
  });

  it('issues a PROFILE key outside the punches prefix when asked', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: { authorization: `Bearer ${alpha.token}` },
      payload: { purpose: 'profile', contentLength: 40_000 },
    });

    expect(res.statusCode, res.body).toBe(200);
    const key = res.json().photoKey as string;
    // Outside punches/ because the nightly purge empties that prefix, and this is the
    // face every future punch is matched against.
    expect(key).toMatch(new RegExp(`^profiles/${alpha.companyId}/`));
    expect(key.startsWith('punches/')).toBe(false);
  });

  it('refuses an uncompressed photo with advice to compress', async () => {
    // 1 MB clears the schema's sanity ceiling but not the real budget, so the caller
    // gets the specific error rather than a generic validation failure.
    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: { authorization: `Bearer ${alpha.token}` },
      payload: { contentLength: 1_000_000 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('PHOTO_TOO_LARGE');
    expect(res.json().error.message).toContain('Compress');
  });

  it('rejects obvious nonsense at the edge, before any signing', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: { authorization: `Bearer ${alpha.token}` },
      payload: { contentLength: 40_000_000 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });

  it("REJECTS A PUNCH CARRYING ANOTHER COMPANY'S PHOTO KEY", async () => {
    // The DoD item, from the claiming side. The presigned URL constrains what a
    // client can WRITE; this constrains what it can CLAIM.
    const issuedToBeta = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: { authorization: `Bearer ${beta.token}` },
      payload: { contentLength: 80_000 },
    });
    const betaKey = issuedToBeta.json().photoKey;
    expect(betaKey).toContain(beta.companyId);

    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/check-in',
      headers: { authorization: `Bearer ${alpha.token}` },
      payload: {
        photoKey: betaKey,
        coords: { lat: 15.4909, lng: 73.8278, accuracy: 10 },
        clientEventId: randomUUID(),
        punchedAt: new Date().toISOString(),
        /*
         * SENT ON EVERY CHECK-IN IN THIS FILE, and not because these tests are about
         * lateness. They stamp the punch with the clock the suite runs on, alpha's
         * cutoff is 09:15, and a late check-in with no reason is refused before the
         * photo key is ever examined — so without this the file would assert
         * PHOTO_KEY_REJECTED in the morning and LATE_REASON_REQUIRED in the afternoon.
         * The route discards it when the punch turns out to be punctual.
         */
        lateReason: 'Fixture punch, whatever the clock says when this suite runs.',
      },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('PHOTO_KEY_REJECTED');
  });
});

// ---------------------------------------------------------------------------
// §6.3 over HTTP
// ---------------------------------------------------------------------------

describe('§6.3 the punch route enforces the geofence', () => {
  const office = { lat: 15.4909, lng: 73.8278 };

  /*
   * These cases share one user and one day, so they read as a real sequence: an
   * arrival at the office, then a departure from 200 m away. Attendance is one check-in
   * and one check-out per day, so the second punch here is a check-OUT — the fence is
   * measured identically either way, and pretending to check in twice would be
   * exercising the daily rule rather than the geofence.
   */
  it('accepts a punch at the office and reports zero distance', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/check-in',
      headers: { authorization: `Bearer ${alpha.token}` },
      payload: {
        photoKey: null,
        coords: { ...office, accuracy: 8 },
        clientEventId: randomUUID(),
        punchedAt: new Date().toISOString(),
        // See the note above: every check-in here carries one, so the file does not
        // depend on the hour it runs at.
        lateReason: 'Fixture punch, whatever the clock says when this suite runs.',
      },
    });

    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().geofence.flagged).toBe(false);
    expect(res.json().geofence.distance).toBe(0);
  });

  it('flags a punch outside the fence and RETURNS THE DISTANCE', async () => {
    const res = await h.inject({
      method: 'POST',
      // The check-OUT that closes the day opened above — see the note on the describe.
      url: '/api/attendance/check-out',
      headers: { authorization: `Bearer ${alpha.token}` },
      payload: {
        photoKey: null,
        coords: { lat: office.lat + 200 / 111_194.93, lng: office.lng, accuracy: 10 },
        clientEventId: randomUUID(),
        punchedAt: new Date().toISOString(),
      },
    });

    // strict is false by default, so this is flag-and-allow rather than rejection.
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().geofence.flagged).toBe(true);
    expect(res.json().geofence.distance).toBe(200);
  });

  it('rejects a punch when strict is on, with the distance in the error', async () => {
    /*
     * Set through the API, not with raw SQL.
     *
     * The route reads rules from an LRU, and a direct UPDATE does not invalidate it —
     * so this used to race the cache TTL and hedged with "may pass through once",
     * which meant the assertion it actually cared about could silently not run. The
     * PATCH invalidates the cache, so the rejection is now deterministic.
     */
    const on = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: { authorization: `Bearer ${alpha.token}` },
      payload: { geofence: { strict: true } },
    });
    expect(on.statusCode, on.body).toBe(200);

    try {
      const res = await h.inject({
        method: 'POST',
        url: '/api/attendance/check-in',
        headers: { authorization: `Bearer ${alpha.token}` },
        payload: {
          photoKey: null,
          coords: { lat: office.lat + 200 / 111_194.93, lng: office.lng, accuracy: 10 },
          clientEventId: randomUUID(),
          punchedAt: new Date().toISOString(),
        },
      });

      // §6.3 — refused, and the measured distance comes back with the refusal so the
      // person is told how far off they are rather than just "no".
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error.code).toBe('OUTSIDE_GEOFENCE');
      expect(res.json().error.details.distance).toBe(200);
      expect(res.json().error.message).toContain('200 m away');
    } finally {
      await h.inject({
        method: 'PATCH',
        url: '/api/owner/rules',
        headers: { authorization: `Bearer ${alpha.token}` },
        payload: { geofence: { strict: false } },
      });
    }
  });

  /**
   * The rule, at the point where somebody has no photo yet.
   *
   * REWRITTEN IN 0013, and the previous version is worth recording because it looked
   * correct. It asserted that a punch WITHOUT a face is refused and one WITH a face is
   * accepted — and it passed, while the field it accepted was a number the client had
   * made up. The check was a formality: any client that sent `similarity: 0.91` got
   * through, whoever was actually in front of the camera.
   *
   * The server now compares the embedding against the account holder's own stored
   * template, so "carries a face" is no longer the question. Whether that comparison
   * is right lives in facePunchVerification.test.ts, which attacks it. What is tested
   * here is only the case this file is positioned for: the rule is on, this person has
   * nothing enrolled, and the punch must not land.
   */
  it('refuses a punch when the rule is on and the person has no photo', async () => {
    const on = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: { authorization: `Bearer ${alpha.token}` },
      payload: { requireFacePunch: true },
    });
    expect(on.statusCode, on.body).toBe(200);

    try {
      const eventId = randomUUID();
      const res = await h.inject({
        method: 'POST',
        url: '/api/attendance/check-in',
        headers: { authorization: `Bearer ${alpha.token}` },
        payload: {
          photoKey: null,
          coords: { ...office, accuracy: 8 },
          clientEventId: eventId,
          punchedAt: new Date().toISOString(),
          // See the note above — the reason gate runs before the face one, so this
          // assertion would otherwise depend on the time of day.
          lateReason: 'Fixture punch, whatever the clock says when this suite runs.',
          // Sending a face changes nothing: with no enrolled template there is
          // nothing to compare it against, so the answer is still "set your photo".
          face: { similarity: 0.91, liveness: 0.88, antispoof: 0.95 },
        },
      });

      expect(res.statusCode, res.body).toBe(428);
      expect(res.json().error.code).toBe('FACE_ENROLMENT_REQUIRED');

      // Refused means refused: no row, not a row flagged as unverified.
      const { rows } = await h.superuser.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM punches WHERE client_event_id = $1`,
        [eventId],
      );
      expect(rows[0]?.n).toBe(0);
    } finally {
      await h.inject({
        method: 'PATCH',
        url: '/api/owner/rules',
        headers: { authorization: `Bearer ${alpha.token}` },
        payload: { requireFacePunch: false },
      });
    }
  });

  it('rejects a reading too vague to judge', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/check-in',
      headers: { authorization: `Bearer ${alpha.token}` },
      payload: {
        photoKey: null,
        coords: { ...office, accuracy: 500 },
        clientEventId: randomUUID(),
        punchedAt: new Date().toISOString(),
      },
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('LOW_GPS_ACCURACY');
    expect(res.json().error.message).toContain('500 m');
  });

  it('freezes the rules onto the punch so a later change cannot re-derive it', async () => {
    // Invariant 4, observable: the snapshot carries the cutoff that applied at the
    // time, not whatever the rules say when the row is next read.
    const { rows } = await h.superuser.query(
      `SELECT rules_snapshot FROM attendance
        WHERE company_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [alpha.companyId],
    );
    expect(rows[0].rules_snapshot.halfDayAfter).toBe('09:15');
    expect(rows[0].rules_snapshot.timezone).toBe('Asia/Kolkata');
  });
});

// ---------------------------------------------------------------------------
// A late arrival explains itself, at the door
// ---------------------------------------------------------------------------

/**
 * The gate that turns "the app asks" into "the record requires".
 *
 * A check-in after the half-day cutoff costs the person half a day's pay, and the only
 * moment anybody can say why accurately is that one. The prompt lives in the client;
 * this is what makes it a rule — a stale build, a modified one, or a script hitting the
 * endpoint directly all get the same answer.
 *
 * BETA, not alpha. Every other punch in this file belongs to alpha's owner, and a day
 * already carrying a reason would make "was this one stored" unanswerable — one reason
 * per day is the whole design. Beta's owner has punched nothing, and its cutoff is
 * 10:45, so the two instants below are unambiguously either side of it.
 */
describe('a late check-in and its reason', () => {
  const office = { lat: 28.6139, lng: 77.209, accuracy: 8 };

  /*
   * Today, IN THE COMPANY'S ZONE, at a chosen wall-clock time. Both instants are inside
   * the same Indian day as the moment this runs, so they clear the 24-hour clock-skew
   * check whatever hour the suite starts at — and neither depends on it, which is the
   * failure mode a `new Date()` fixture has here.
   */
  const todayInIndia = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
  }).format(new Date());
  const at = (hhmm: string) => new Date(`${todayInIndia}T${hhmm}:00+05:30`).toISOString();

  const checkIn = (payload: Record<string, unknown>) =>
    h.inject({
      method: 'POST',
      url: '/api/attendance/check-in',
      headers: { authorization: `Bearer ${beta.token}` },
      payload: {
        photoKey: null,
        coords: office,
        clientEventId: randomUUID(),
        ...payload,
      },
    });

  it('RECORDS ONE THAT DOES NOT, with no reason yet', async () => {
    const res = await checkIn({ punchedAt: at('12:00') });
    expect(res.statusCode, res.body).toBe(201);
    await drainOnce({ db: h.outbox, pool: h.pool });

    const { rows } = await h.superuser.query(
      `SELECT a.id, a.day_status, a.is_late, lr.reason
         FROM attendance a LEFT JOIN late_reasons lr ON lr.attendance_id = a.id
        WHERE a.user_id = $1 AND a.work_date = $2`,
      [beta.ownerId, todayInIndia],
    );
    expect(rows[0]).toMatchObject({ day_status: 'half_day', is_late: true, reason: null });
  });

  it('refuses a blank one, and one too short to explain anything', async () => {
    // The box being required in the browser is not the control — `required` on a
    // textarea is a suggestion to anything that is not a browser.
    for (const lateReason of ['', '   ', 'x']) {
      const res = await checkIn({ punchedAt: at('12:00'), lateReason });
      expect(res.statusCode, res.body).toBe(400);
    }
  });

  it('records the punch AND the reason when one is given', async () => {
    const res = await checkIn({
      punchedAt: at('12:05'),
      lateReason: 'Held up behind an accident on the ring road',
    });
    expect(res.statusCode, res.body).toBe(201);

    // The reason travels ON the punch, so it lands when the punch does — not before,
    // and not in a second request that a dead connection could lose.
    await drainOnce({ db: h.outbox, pool: h.pool });

    const { rows } = await h.superuser.query(
      `SELECT lr.reason, a.day_status
         FROM late_reasons lr JOIN attendance a ON a.id = lr.attendance_id
        WHERE lr.company_id = $1 AND lr.user_id = $2 AND lr.work_date = $3`,
      [beta.companyId, beta.ownerId, todayInIndia],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].reason).toBe('Held up behind an accident on the ring road');
    // The day it explains, derived independently by the same rules that demanded it.
    expect(rows[0].day_status).toBe('half_day');
  });

  it('shows it to the owner on the attendance table', async () => {
    // Point 2 of the feature. A reason collected at the door and visible only to the
    // person who gave it would have been collected for nothing.
    const table = await h.inject({
      method: 'GET',
      url: `/api/owner/attendance?from=${todayInIndia}&to=${todayInIndia}`,
      headers: { authorization: `Bearer ${beta.token}` },
    });
    expect(table.statusCode, table.body).toBe(200);

    const row = (
      table.json().rows as { userId: string; lateReason: { text: string } | null }[]
    ).find((r) => r.userId === beta.ownerId);
    expect(row?.lateReason?.text).toBe('Held up behind an accident on the ring road');
  });

  it('lets the person who wrote it fix the wording today', async () => {
    const mine = await h.inject({
      method: 'GET',
      url: '/api/me/attendance',
      headers: { authorization: `Bearer ${beta.token}` },
    });
    const today = (
      mine.json().rows as {
        id: string;
        workDate: string;
        lateReason: { text: string; editable: boolean } | null;
      }[]
    ).find((row) => row.workDate === todayInIndia);

    expect(today?.lateReason?.editable, 'today is editable').toBe(true);

    const saved = await h.inject({
      method: 'PUT',
      url: `/api/me/attendance/${today?.id}/late-reason`,
      headers: { authorization: `Bearer ${beta.token}` },
      payload: { reason: 'Held up behind an accident on the ring road — police diversion' },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().lateReason.text).toContain('police diversion');

    // One row per day, replaced rather than accumulated: a day has an account of
    // itself, not a thread of them.
    const { rows } = await h.superuser.query(
      `SELECT reason FROM late_reasons WHERE user_id = $1 AND work_date = $2`,
      [beta.ownerId, todayInIndia],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].reason).toContain('police diversion');
  });

  it('REFUSES to rewrite an older day, which is the point of the window', async () => {
    /*
     * A reason revisable next week is a reason written with the argument already
     * underway. The refusal is the database's — self_edits on late_reasons — and this
     * asserts the route reports it as something a person can understand rather than
     * letting a bare 42501 through as "you do not have permission".
     */
    const { rows } = await h.superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
       VALUES ($1, $2, '2026-07-20', 'half_day', '{}'::jsonb) RETURNING id`,
      [beta.companyId, beta.ownerId],
    );

    const res = await h.inject({
      method: 'PUT',
      url: `/api/me/attendance/${rows[0].id}/late-reason`,
      headers: { authorization: `Bearer ${beta.token}` },
      payload: { reason: 'Remembered in time for the payroll meeting' },
    });

    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('LATE_REASON_WINDOW_CLOSED');
  });

  it('asks nothing of somebody who arrived on time', async () => {
    // The gate is the cutoff, not the button. An 09:00 arrival at a company whose
    // half day starts at 10:45 must not be interrogated about it.
    const res = await checkIn({ punchedAt: at('09:00') });
    expect(res.statusCode, res.body).toBe(201);
  });
});

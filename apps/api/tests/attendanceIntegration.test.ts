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
  await h.superuser.query(
    `UPDATE attendance_rules SET half_day_after = '10:45', absent_after = '15:30',
            geofence_lat = 28.6139, geofence_lng = 77.2090, geofence_radius_m = 200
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

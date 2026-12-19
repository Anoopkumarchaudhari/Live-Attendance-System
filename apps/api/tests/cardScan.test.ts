/**
 * Attendance by card scan (0040).
 *
 * The scanner is the owner's console pointed at somebody's ID card, and what it records
 * is a punch for THAT person — the first time this product records attendance for
 * anybody other than the signed-in user. So the cases here are about the ways that
 * could go wrong: a company that never turned it on, a card from nowhere, the same card
 * read twice, a gate outside the fence, and the employee's own button quietly still
 * working. The pure direction rule is tested on its own first.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';
import { drainOnce } from '../src/offline/syncWorker.js';
import { SCAN_MIN_GAP_MS, mergePunches, nextScanDirection } from '../src/services/scan.service.js';

describe('which way a scan goes', () => {
  const t0 = new Date('2026-10-29T03:30:00.000Z');
  const minutesLater = (m: number) => new Date(t0.getTime() + m * 60_000);

  it('checks an empty day in', () => {
    expect(nextScanDirection([], t0)).toEqual({ ok: true, punchType: 'in' });
  });

  it('refuses the same card inside the minimum gap, whichever way it would go', () => {
    const punches = [{ punchType: 'in' as const, punchedAt: t0.toISOString() }];
    const again = nextScanDirection(punches, new Date(t0.getTime() + SCAN_MIN_GAP_MS - 1));
    expect(again).toEqual({ ok: false, code: 'SCANNED_JUST_NOW', lastAt: t0.toISOString() });
  });

  it('checks out once the gap has passed, and takes nothing after that', () => {
    const inOnly = [{ punchType: 'in' as const, punchedAt: t0.toISOString() }];
    expect(nextScanDirection(inOnly, minutesLater(5))).toEqual({ ok: true, punchType: 'out' });

    const done = [...inOnly, { punchType: 'out' as const, punchedAt: minutesLater(5).toISOString() }];
    expect(nextScanDirection(done, minutesLater(60))).toEqual({
      ok: false,
      code: 'DAY_COMPLETE',
      lastAt: minutesLater(5).toISOString(),
    });
  });

  it('merges the database and the mirror by event id', () => {
    const merged = mergePunches(
      [{ punchType: 'in', punchedAt: t0.toISOString(), clientEventId: 'a' }],
      [
        { punchType: 'in', punchedAt: t0.toISOString(), clientEventId: 'a' },
        { punchType: 'out', punchedAt: minutesLater(9).toISOString(), clientEventId: 'b' },
      ],
    );
    expect(merged).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------

let h: Harness;
let companyId = '';
let companyCode = '';
let ownerToken = '';
const PASSWORD = 'a-sufficiently-long-password';
const anoop = { id: '', token: '' };

const INSIDE = { lat: 15.4909, lng: 73.8278, accuracy: 8 };
const FAR_AWAY = { lat: 16.4909, lng: 73.8278, accuracy: 8 };

const scan = (employeeId: string, coords: typeof INSIDE | null = INSIDE, token = ownerToken) =>
  h.inject({
    method: 'POST',
    url: '/api/owner/live/scan',
    headers: { authorization: `Bearer ${token}` },
    payload: { employeeId, coords, clientEventId: crypto.randomUUID() },
  });

const setCheck = (values: Record<string, boolean>) =>
  h.inject({
    method: 'PATCH',
    url: '/api/owner/rules',
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: values,
  });

/** Moves every punch of today's back by `minutes`, so the next scan is past the gap. */
async function ageTodaysPunches(minutes: number) {
  await drainOnce({ db: h.outbox, pool: h.pool });
  await h.superuser.query(
    `UPDATE punches SET punched_at = punched_at - make_interval(mins => $2)
      WHERE user_id = $1`,
    [anoop.id, minutes],
  );
  // The mirror holds the original instants; it is per process and keyed by day, so
  // clear it the way a restart would.
  h.outbox.prepare(`DELETE FROM attendance_mirror WHERE user_id = ?`).run(anoop.id);
}

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Gate Scan Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@gatescan.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@gatescan.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@gatescan.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@gatescan.test'),
    },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });
  ownerToken = complete.json().accessToken;
  companyCode = complete.json().companyCode;

  const { rows } = await h.superuser.query(`SELECT id FROM companies WHERE name = 'Gate Scan Works'`);
  companyId = rows[0].id;
  const { rows: owner } = await h.superuser.query(
    `SELECT password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
    [companyId],
  );

  // A fence the inside coordinates satisfy, strict so "outside" is a refusal.
  await h.superuser.query(
    `UPDATE attendance_rules
        SET geofence_lat = 15.4909, geofence_lng = 73.8278, geofence_radius_m = 500,
            geofence_strict = true
      WHERE company_id = $1`,
    [companyId],
  );

  const { rows: created } = await h.superuser.query(
    `INSERT INTO users (company_id, role, status, name, email, password_hash)
     VALUES ($1, 'employee', 'pending', 'Anoop Kumar', 'anoop@gatescan.test', $2) RETURNING id`,
    [companyId, owner[0].password_hash],
  );
  anoop.id = created[0].id;
  const approved = await h.inject({
    method: 'POST',
    url: `/api/owner/employees/${anoop.id}/approve`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { joiningDate: '2026-01-01' },
  });
  expect(approved.statusCode, approved.body).toBe(200);
  const login = await h.inject({
    method: 'POST',
    url: '/api/auth/login/employee',
    payload: { email: 'anoop@gatescan.test', password: PASSWORD, companyCode },
  });
  expect(login.statusCode, login.body).toBe(200);
  anoop.token = login.json().accessToken;
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

describe('the three ticks', () => {
  it('starts every company on location only, as before', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/rules',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { requireFacePunch: boolean; requireLocationPunch: boolean; requireQrPunch: boolean; cardScanning: boolean };
    expect(body.requireLocationPunch).toBe(true);
    expect(body.requireQrPunch).toBe(false);
    expect(body.cardScanning).toBe(false);
  });

  it('refuses face and card scan together, and nothing at all, with a sentence', async () => {
    const both = await setCheck({ requireFacePunch: true, requireQrPunch: true });
    expect(both.statusCode, both.body).toBe(400);
    expect(both.json().error.code).toBe('CHECK_METHOD_INVALID');
    // Required together is refused; the sentence points at "Card or phone" (0044), which
    // is how the two sit side by side as alternatives.
    expect(both.json().error.message).toContain('cannot both be required');
    expect(both.json().error.message).toContain('Card or phone');

    const none = await setCheck({ requireFacePunch: false, requireLocationPunch: false, requireQrPunch: false });
    expect(none.statusCode, none.body).toBe(400);
    expect(none.json().error.message).toContain('at least one');
  });

  it('refuses a scan while card scan is off', async () => {
    const res = await scan(anoop.id);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe('SCAN_NOT_ENABLED');
  });

  it('turns card scan on, with location', async () => {
    const res = await setCheck({ requireFacePunch: false, requireLocationPunch: true, requireQrPunch: true });
    expect(res.statusCode, res.body).toBe(200);
    const rules = await h.inject({
      method: 'GET',
      url: '/api/owner/rules',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(rules.json().cardScanning).toBe(true);
    const mine = await h.inject({
      method: 'GET',
      url: '/api/me/rules',
      headers: { authorization: `Bearer ${anoop.token}` },
    });
    expect(mine.json().requireQrPunch).toBe(true);
  });
});

describe('the gate', () => {
  it('knows no card that is not on the roster', async () => {
    const res = await scan(crypto.randomUUID());
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json().error.code).toBe('NOT_ON_ROSTER');
  });

  it('needs to know where the scanner is when the rules check location', async () => {
    const res = await scan(anoop.id, null);
    expect(res.statusCode, res.body).toBe(428);
    expect(res.json().error.code).toBe('LOCATION_REQUIRED');
  });

  it('refuses a scanner outside a strict fence', async () => {
    const res = await scan(anoop.id, FAR_AWAY);
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.code).toBe('OUTSIDE_GEOFENCE');
  });

  it('checks the person in, under the scanned person, with no face involved', async () => {
    const res = await scan(anoop.id);
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body.punchType).toBe('in');
    expect(body.employee.name).toBe('Anoop Kumar');

    await drainOnce({ db: h.outbox, pool: h.pool });
    const { rows } = await h.superuser.query<{ user_id: string; source: string; face_verified: boolean | null; punch_type: string }>(
      `SELECT user_id, source, face_verified, punch_type FROM punches WHERE company_id = $1`,
      [companyId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ user_id: anoop.id, source: 'scan', face_verified: null, punch_type: 'in' });

    const { rows: audit } = await h.superuser.query<{ action: string; entity_id: string }>(
      `SELECT action, entity_id FROM audit_log WHERE company_id = $1 AND action = 'attendance.scan'`,
      [companyId],
    );
    expect(audit).toEqual([{ action: 'attendance.scan', entity_id: anoop.id }]);
  });

  it('treats the same card read again straight away as the same presentation', async () => {
    const res = await scan(anoop.id);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe('SCANNED_JUST_NOW');
  });

  it("leaves the person's own Check In button inert", async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/check-out',
      headers: { authorization: `Bearer ${anoop.token}` },
      payload: {
        photoKey: null,
        coords: INSIDE,
        clientEventId: crypto.randomUUID(),
        punchedAt: new Date().toISOString(),
      },
    });
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('SCAN_ONLY');
  });

  it('checks out on the next scan after the gap, then takes nothing more', async () => {
    await ageTodaysPunches(10);
    const out = await scan(anoop.id);
    expect(out.statusCode, out.body).toBe(201);
    expect(out.json().punchType).toBe('out');

    await ageTodaysPunches(10);
    const again = await scan(anoop.id);
    expect(again.statusCode, again.body).toBe(409);
    expect(again.json().error.code).toBe('DAY_COMPLETE');
  });

  it('is refused to a delegate who may only view Live', async () => {
    const created = await h.inject({
      method: 'POST',
      url: '/api/owner/permissions',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        name: 'Gate Viewer',
        email: 'viewer@gatescan.test',
        password: PASSWORD,
        permissions: ['live'],
      },
    });
    expect(created.statusCode, created.body).toBe(201);

    // Both legs of the delegate sign-in — see delegates.test.ts for the OTP step.
    await h.superuser.query(`DELETE FROM otp_challenges WHERE email = $1`, ['viewer@gatescan.test']);
    const first = await h.inject({
      method: 'POST',
      url: '/api/auth/login/delegate',
      payload: { email: 'viewer@gatescan.test', password: PASSWORD },
    });
    expect(first.statusCode, first.body).toBe(200);
    const second = await h.inject({
      method: 'POST',
      url: '/api/auth/login/delegate/verify',
      payload: {
        email: 'viewer@gatescan.test',
        code: latestOtpFor(h, 'viewer@gatescan.test'),
        mfaToken: first.json().mfaToken,
      },
    });
    expect(second.statusCode, second.body).toBe(200);

    const res = await scan(anoop.id, INSIDE, second.json().accessToken as string);
    expect(res.statusCode, res.body).toBe(403);
  });
});

describe('card or phone, for the same person (0044)', () => {
  const meera = { id: '', token: '' };

  const phonePunch = (kind: 'check-in' | 'check-out', coords = INSIDE) =>
    h.inject({
      method: 'POST',
      url: `/api/attendance/${kind}`,
      headers: { authorization: `Bearer ${meera.token}` },
      payload: {
        photoKey: null,
        coords,
        clientEventId: crypto.randomUUID(),
        punchedAt: new Date().toISOString(),
        // Whatever the clock says when the suite runs — see attendanceIntegration.test.ts.
        lateReason: 'Fixture punch, whatever the clock says when this suite runs.',
      },
    });

  beforeAll(async () => {
    const { rows: owner } = await h.superuser.query(
      `SELECT password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
      [companyId],
    );
    const { rows } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash)
       VALUES ($1, 'employee', 'pending', 'Meera Nair', 'meera@gatescan.test', $2) RETURNING id`,
      [companyId, owner[0].password_hash],
    );
    meera.id = rows[0].id;
    const approved = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${meera.id}/approve`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { joiningDate: '2026-01-01' },
    });
    expect(approved.statusCode, approved.body).toBe(200);
    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email: 'meera@gatescan.test', password: PASSWORD, companyCode },
    });
    expect(login.statusCode, login.body).toBe(200);
    meera.token = login.json().accessToken;
  });

  it('refuses "card or phone" with nothing to check the phone, with a sentence', async () => {
    const res = await setCheck({
      requireFacePunch: false,
      requireLocationPunch: false,
      requireQrPunch: true,
      phoneWithCard: true,
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.code).toBe('CHECK_METHOD_INVALID');
  });

  it('turns it on, and tells the employee', async () => {
    const res = await setCheck({
      requireFacePunch: false,
      requireLocationPunch: true,
      requireQrPunch: true,
      phoneWithCard: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    const mine = await h.inject({
      method: 'GET',
      url: '/api/me/rules',
      headers: { authorization: `Bearer ${meera.token}` },
    });
    expect(mine.json()).toMatchObject({ requireQrPunch: true, phoneWithCard: true });
  });

  it('still fences the phone', async () => {
    const res = await phonePunch('check-in', FAR_AWAY);
    expect(res.statusCode, res.body).toBe(422);
  });

  it('checks in on the phone, and the card at the gate checks the same day out', async () => {
    const phone = await phonePunch('check-in');
    expect(phone.statusCode, phone.body).toBeLessThan(300);

    await drainOnce({ db: h.outbox, pool: h.pool });
    await h.superuser.query(
      `UPDATE punches SET punched_at = punched_at - interval '10 minutes' WHERE user_id = $1`,
      [meera.id],
    );
    h.outbox.prepare(`DELETE FROM attendance_mirror WHERE user_id = ?`).run(meera.id);

    const gate = await scan(meera.id);
    expect(gate.statusCode, gate.body).toBe(201);
    expect(gate.json().punchType).toBe('out');

    await drainOnce({ db: h.outbox, pool: h.pool });
    const { rows } = await h.superuser.query<{ punch_type: string; source: string }>(
      `SELECT punch_type, source FROM punches WHERE user_id = $1 ORDER BY punched_at`,
      [meera.id],
    );
    expect(rows.map((r) => r.punch_type)).toEqual(['in', 'out']);
    expect(rows[1]?.source).toBe('scan');
    expect(rows[0]?.source).not.toBe('scan');
  });

  it('takes "card or phone" away with the card', async () => {
    const res = await setCheck({ requireQrPunch: false });
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await h.superuser.query<{ phone_with_card: boolean }>(
      `SELECT phone_with_card FROM attendance_rules WHERE company_id = $1`,
      [companyId],
    );
    expect(rows[0]?.phone_with_card).toBe(false);
  });
});

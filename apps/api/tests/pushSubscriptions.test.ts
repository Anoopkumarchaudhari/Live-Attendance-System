/**
 * Registering a device for notifications.
 *
 * WHAT IS ACTUALLY AT RISK HERE, because it is not the notification. A push subscription
 * is a handle on a named person's personal phone, and the two ways this feature could go
 * wrong are both about who holds that handle rather than about a message failing to
 * arrive:
 *
 *   - the OWNER reading the list, and so learning how many devices each employee carries
 *     and when each was last used. Nothing in the console needs that, and every other
 *     table in this schema lets an owner read their whole company — so the narrow policy
 *     on this one is the kind that gets widened by accident later.
 *   - a SHARED DEVICE keeping the previous person's registration, and delivering "your
 *     leave was approved" to whoever is holding the phone now. These are shop-floor
 *     handsets and reception tablets; it is the normal case, not an exotic one.
 *
 * The third group is the deliberate deviation: subscribing is behind `requireAuth` rather
 * than `requireApproved`, so that a PENDING employee can register the device that will be
 * told they were let in. That is the one message somebody is actively waiting for, and a
 * later refactor tidying this route in line with its neighbours would silently remove it.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;
let companyId = '';
let companyCode = '';
let ownerToken = '';
let ownerId = '';

const PASSWORD = 'a-sufficiently-long-password';
const staff = { id: '', token: '' };
const pending = { id: '', token: '' };

const as = (token: string) => ({ authorization: `Bearer ${token}` });

/**
 * A subscription body of the shape `PushSubscription.toJSON()` produces.
 *
 * The host does not resolve, deliberately: a test must never reach a real push service,
 * and the sender treats an unreachable one exactly as it treats a slow one.
 */
const subscription = (id: string) => ({
  endpoint: `https://push.invalid/send/${id}`,
  keys: { p256dh: `p256dh-${id}`, auth: `auth-${id}` },
});

/** Reads the rows straight out of the table, past RLS, to check what was really stored. */
async function storedFor(userId: string) {
  const { rows } = await h.superuser.query<{ endpoint: string; user_id: string }>(
    `SELECT endpoint, user_id FROM push_subscriptions WHERE user_id = $1 ORDER BY endpoint`,
    [userId],
  );
  return rows;
}

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Push Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@push.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@push.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@push.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@push.test'),
    },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });
  ownerToken = complete.json().accessToken;
  companyCode = complete.json().companyCode;

  const { rows: companies } = await h.superuser.query(
    `SELECT id FROM companies WHERE name = 'Push Works'`,
  );
  companyId = companies[0].id;

  const { rows: owner } = await h.superuser.query(
    `SELECT id, password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
    [companyId],
  );
  ownerId = owner[0].id;
  const hash = owner[0].password_hash;

  // Two employees: one approved, one left pending on purpose — see the header.
  const { rows: created } = await h.superuser.query(
    `INSERT INTO users (company_id, role, status, name, email, password_hash)
     VALUES ($1, 'employee', 'pending', 'Priya Menon', 'priya@push.test', $2),
            ($1, 'employee', 'pending', 'Arun Nair',  'arun@push.test',  $2)
     RETURNING id, email`,
    [companyId, hash],
  );
  staff.id = created.find((r: { email: string }) => r.email === 'priya@push.test').id;
  pending.id = created.find((r: { email: string }) => r.email === 'arun@push.test').id;

  await h.inject({
    method: 'POST',
    url: `/api/owner/employees/${staff.id}/approve`,
    headers: as(ownerToken),
    payload: { joiningDate: '2026-01-01' },
  });

  for (const person of [
    { email: 'priya@push.test', target: staff },
    { email: 'arun@push.test', target: pending },
  ]) {
    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email: person.email, password: PASSWORD, companyCode },
    });
    expect(login.statusCode, login.body).toBe(200);
    person.target.token = login.json().accessToken;
  }
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

describe('the VAPID key', () => {
  it('is served without a session, because a public key authenticates nothing', async () => {
    const response = await h.inject({ method: 'GET', url: '/api/push/key' });
    expect(response.statusCode).toBe(200);
    expect(response.json().key).toBe(h.env.VAPID_PUBLIC_KEY);
  });
});

describe('registering a device', () => {
  it('stores one row per device and reports 201 the first time, 200 after', async () => {
    const body = subscription('priya-phone');

    const first = await h.inject({
      method: 'POST',
      url: '/api/me/push/subscription',
      headers: as(staff.token),
      payload: body,
    });
    expect(first.statusCode, first.body).toBe(201);

    // Re-posting is what the console does on every load — it must refresh rather than
    // duplicate, or a device accumulates a row per sign-in and gets a notification per row.
    const again = await h.inject({
      method: 'POST',
      url: '/api/me/push/subscription',
      headers: as(staff.token),
      payload: { ...body, keys: { p256dh: 'rotated', auth: 'rotated' } },
    });
    expect(again.statusCode, again.body).toBe(200);

    expect(await storedFor(staff.id)).toEqual([
      { endpoint: body.endpoint, user_id: staff.id },
    ]);

    const { rows } = await h.superuser.query(
      `SELECT p256dh FROM push_subscriptions WHERE endpoint = $1`,
      [body.endpoint],
    );
    expect(rows[0].p256dh).toBe('rotated');
  });

  it('keeps a second device beside the first rather than replacing it', async () => {
    // The reason `users` could not simply carry a column — see 0021. One person with the
    // app on a phone and open on a laptop must be notified on both.
    await h.inject({
      method: 'POST',
      url: '/api/me/push/subscription',
      headers: as(staff.token),
      payload: subscription('priya-laptop'),
    });

    expect((await storedFor(staff.id)).map((r) => r.endpoint)).toEqual([
      subscription('priya-laptop').endpoint,
      subscription('priya-phone').endpoint,
    ]);
  });

  it('lets a PENDING employee register, so they can be told they were approved', async () => {
    /*
     * The deviation this file exists to protect. Every other /me/ route is behind
     * requireApproved; this one is not, because the account waiting on the notification
     * is by definition not approved yet.
     */
    const response = await h.inject({
      method: 'POST',
      url: '/api/me/push/subscription',
      headers: as(pending.token),
      payload: subscription('arun-phone'),
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(await storedFor(pending.id)).toHaveLength(1);
  });

  it('refuses an endpoint another account already holds, rather than stealing it', async () => {
    /*
     * THE SHARED DEVICE. A subscription belongs to the browser, not the session, so a
     * handset where one person signed out and another signed in still offers the FIRST
     * person's endpoint. Silently moving the row would be the wrong repair — the client
     * discards the browser subscription and takes a fresh one instead — so what the
     * server owes here is a distinguishable refusal.
     */
    const response = await h.inject({
      method: 'POST',
      url: '/api/me/push/subscription',
      headers: as(pending.token),
      payload: subscription('priya-phone'),
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('SUBSCRIPTION_TAKEN');

    // And the row is untouched: still Priya's.
    const { rows } = await h.superuser.query(
      `SELECT user_id FROM push_subscriptions WHERE endpoint = $1`,
      [subscription('priya-phone').endpoint],
    );
    expect(rows[0].user_id).toBe(staff.id);
  });

  it('rejects an endpoint that is not an https URL', async () => {
    // The value becomes a URL the server makes signed outbound requests to, so this is
    // the SSRF boundary rather than a formatting preference.
    for (const endpoint of ['http://push.invalid/send/x', 'file:///etc/passwd', 'nonsense']) {
      const response = await h.inject({
        method: 'POST',
        url: '/api/me/push/subscription',
        headers: as(staff.token),
        payload: { ...subscription('x'), endpoint },
      });
      expect(response.statusCode, endpoint).toBe(400);
    }
  });
});

describe('who may read a subscription', () => {
  it('hides an employee\'s devices from the company owner', async () => {
    /*
     * NARROWER THAN EVERY OTHER TABLE HERE, deliberately. Attendance and salary are the
     * employer's records; a device identifier is not one, and there is no console screen
     * that needs it. Asserted through the app's own tenant context rather than through a
     * route, because there is no route — which is the point, and a future one would find
     * the policy already refusing it.
     */
    const visible = await h.app.withTenant(
      { companyId, userId: ownerId, role: 'owner', today: '2026-01-05' },
      async (client) => {
        const { rows } = await client.query(`SELECT id FROM push_subscriptions`);
        return rows.length;
      },
    );
    expect(visible).toBe(0);
  });

  it('shows an employee only their own', async () => {
    const visible = await h.app.withTenant(
      { companyId, userId: staff.id, role: 'employee', today: '2026-01-05' },
      async (client) => {
        const { rows } = await client.query<{ user_id: string }>(
          `SELECT user_id FROM push_subscriptions`,
        );
        return rows;
      },
    );
    expect(visible).toHaveLength(2);
    expect(visible.every((r) => r.user_id === staff.id)).toBe(true);
  });
});

describe('letting go of a device', () => {
  it('removes only the endpoint named, and only if it is the caller\'s', async () => {
    const mine = await h.inject({
      method: 'DELETE',
      url: '/api/me/push/subscription',
      headers: as(staff.token),
      payload: { endpoint: subscription('priya-laptop').endpoint },
    });
    expect(mine.statusCode, mine.body).toBe(200);
    expect(mine.json().removed).toBe(1);
    expect(await storedFor(staff.id)).toHaveLength(1);

    // Somebody else's row is not theirs to remove — and the refusal is silent rather
    // than a 404, which would confirm that the endpoint exists.
    const theirs = await h.inject({
      method: 'DELETE',
      url: '/api/me/push/subscription',
      headers: as(staff.token),
      payload: { endpoint: subscription('arun-phone').endpoint },
    });
    expect(theirs.statusCode).toBe(200);
    expect(theirs.json().removed).toBe(0);
    expect(await storedFor(pending.id)).toHaveLength(1);
  });

  it('reports ok for an endpoint that was never registered', async () => {
    // The caller's goal is "this device is not registered", and it is not. Sign-out calls
    // this on every device, including ones whose row was already pruned as dead.
    const response = await h.inject({
      method: 'DELETE',
      url: '/api/me/push/subscription',
      headers: as(staff.token),
      payload: { endpoint: 'https://push.invalid/send/never-seen' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().removed).toBe(0);
  });
});

describe('a decision reaches the employee', () => {
  it('leaves the device registered when a send cannot be delivered', async () => {
    /*
     * The endpoints in this file point at a host that does not resolve, so every send is
     * a failure — and what is being asserted is that the failure costs NOTHING ELSE. The
     * decision commits, the route answers 200, and the subscription survives, because a
     * network error is not the 404/410 that means "this device is gone".
     *
     * Pruning on any failure was the tempting shortcut and would empty the table during
     * an outage, taking every device with it and requiring everybody to re-subscribe.
     */
    const filed = await h.inject({
      method: 'POST',
      url: '/api/me/leave',
      headers: as(staff.token),
      payload: { fromDate: '2026-03-02', toDate: '2026-03-03', leaveType: 'unpaid' },
    });
    expect(filed.statusCode, filed.body).toBe(201);

    const decided = await h.inject({
      method: 'POST',
      url: `/api/owner/leave/${filed.json().id}/decision`,
      headers: as(ownerToken),
      payload: { status: 'approved' },
    });
    expect(decided.statusCode, decided.body).toBe(200);

    expect(await storedFor(staff.id)).toHaveLength(1);
  });
});

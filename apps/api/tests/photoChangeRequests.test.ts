/**
 * Replacing the face a punch is matched against.
 *
 * THE CONTROL UNDER TEST, stated once: the profile photo is what identifies somebody
 * at a punch, so an employee who could silently swap it could enrol a colleague and
 * hand over their attendance. That is the buddy-punching the face check exists to
 * stop, arriving through the front door. So the first photo is self-service and every
 * replacement is an owner's decision — and this file is about proving the second half,
 * because the first half is the easy one.
 *
 * The cases that matter are the ones where a control is usually quietly missing:
 *
 *   - an approval that never expires (one decision licensing every future swap)
 *   - an employee approving their own request
 *   - an owner being made to ask permission of themselves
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

/** A descriptor the schema accepts. Its VALUES are irrelevant here — nothing in this
 *  file matches faces, only decides who is allowed to store one. */
const descriptor = (seed: number) =>
  Array.from({ length: 128 }, (_, i) => Math.sin(seed + i) / 2);

/** The stored template's first value, which is what identifies WHICH descriptor won. */
function head(values: readonly number[]): number {
  const first = values[0];
  if (first === undefined) throw new Error('descriptor was empty');
  return first;
}

/** Fails loudly rather than asserting a value that is not there. */
function only<T>(rows: readonly T[], what: string): T {
  const row = rows[0];
  if (!row) throw new Error(`expected ${what}`);
  return row;
}

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Photo Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@photo.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@photo.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@photo.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@photo.test'),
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
    `SELECT id FROM companies WHERE name = 'Photo Works'`,
  );
  companyId = rows[0].id;

  const { rows: owner } = await h.superuser.query(
    `SELECT id, password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
    [companyId],
  );
  ownerId = owner[0].id;

  const { rows: created } = await h.superuser.query(
    `INSERT INTO users (company_id, role, status, name, email, password_hash)
     VALUES ($1, 'employee', 'pending', 'Priya Menon', 'priya@photo.test', $2)
     RETURNING id`,
    [companyId, owner[0].password_hash],
  );
  staff.id = created[0].id;

  const approve = await h.inject({
    method: 'POST',
    url: `/api/owner/employees/${staff.id}/approve`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { joiningDate: '2026-01-01' },
  });
  expect(approve.statusCode, approve.body).toBe(200);

  const login = await h.inject({
    method: 'POST',
    url: '/api/auth/login/employee',
    payload: { email: 'priya@photo.test', password: PASSWORD, companyCode },
  });
  expect(login.statusCode, login.body).toBe(200);
  staff.token = login.json().accessToken;
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

const as = (token: string) => ({ authorization: `Bearer ${token}` });

const enrol = (token: string, seed: number) =>
  h.inject({
    method: 'POST',
    url: '/api/me/face/enrol',
    headers: as(token),
    payload: { descriptor: descriptor(seed), consent: true },
  });

// ---------------------------------------------------------------------------

describe('the first photo is self-service', () => {
  it('lets an employee with nothing on file enrol', async () => {
    const before = await h.inject({
      method: 'GET',
      url: '/api/me/face',
      headers: as(staff.token),
    });
    expect(before.statusCode).toBe(200);
    expect(before.json().enrolled).toBe(false);
    // Nothing to protect yet, so the screen offers the camera straight away.
    expect(before.json().canCapture).toBe(true);

    const res = await enrol(staff.token, 1);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().enrolled).toBe(true);
  });

  it('and then stops offering it', async () => {
    const after = await h.inject({
      method: 'GET',
      url: '/api/me/face',
      headers: as(staff.token),
    });
    expect(after.json().enrolled).toBe(true);
    expect(after.json().canCapture).toBe(false);
    expect(after.json().needsApprovalToChange).toBe(true);
  });
});

describe('THE CONTROL: a second photo needs an approval', () => {
  it('refuses a replacement nobody approved', async () => {
    const res = await enrol(staff.token, 2);
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('PHOTO_CHANGE_NOT_APPROVED');
  });

  it('leaves the original template untouched when it refuses', async () => {
    // The refusal has to be a refusal, not a 403 returned after the write. If the
    // descriptor had moved, the control would be a message rather than a control.
    const { rows } = await h.superuser.query<{ d: number[] }>(
      `SELECT face_descriptor AS d FROM users WHERE id = $1`,
      [staff.id],
    );
    expect(rows[0]?.d?.[0]).toBeCloseTo(head(descriptor(1)), 5);
  });

  it('accepts a request, and refuses a second one while it is open', async () => {
    const first = await h.inject({
      method: 'POST',
      url: '/api/me/photo-request',
      headers: as(staff.token),
      payload: { reason: 'New glasses' },
    });
    expect(first.statusCode, first.body).toBe(201);

    /*
     * The partial unique index is what enforces this, not a SELECT before the INSERT.
     * Two open requests would let an owner reject one and approve the other, and which
     * window the employee ends up with would depend on which row a later query read
     * first.
     */
    const second = await h.inject({
      method: 'POST',
      url: '/api/me/photo-request',
      headers: as(staff.token),
      payload: {},
    });
    expect(second.statusCode, second.body).toBe(409);
    expect(second.json().error.code).toBe('REQUEST_ALREADY_OPEN');
  });

  it('still refuses the enrolment while the request is only PENDING', async () => {
    // Asking is not being allowed. This is the case a naive implementation gets
    // wrong by checking "is there a request" instead of "was it approved".
    const res = await enrol(staff.token, 3);
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('PHOTO_CHANGE_NOT_APPROVED');
  });

  it('an employee cannot approve their own request — enforced by the DATABASE', async () => {
    const { rows } = await h.superuser.query<{ id: string }>(
      `SELECT id FROM photo_change_requests WHERE user_id = $1 AND status = 'pending'`,
      [staff.id],
    );
    const requestId = only(rows, 'a pending photo request').id;

    // Through the API first: the route is behind requireOwner.
    const viaApi = await h.inject({
      method: 'POST',
      url: `/api/owner/photo-requests/${requestId}/decision`,
      headers: as(staff.token),
      payload: { status: 'approved' },
    });
    expect(viaApi.statusCode).toBe(403);

    /*
     * And then underneath it, because the route being behind requireOwner is an
     * application decision and this is the layer that survives an application bug. The
     * `owner_decides` policy is RESTRICTIVE, so an employee's UPDATE matches no rows:
     * the statement succeeds and touches nothing.
     */
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.role', 'employee', true),
                set_config('app.user_id', $2, true)`,
        [companyId, staff.id],
      );
      const res = await client.query(
        `UPDATE photo_change_requests SET status = 'approved' WHERE id = $1`,
        [requestId],
      );
      expect(res.rowCount, 'an employee must not be able to approve themselves').toBe(0);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  });
});

describe('an approval opens exactly one window', () => {
  let requestId = '';

  it('the owner approves', async () => {
    const { rows } = await h.superuser.query<{ id: string }>(
      `SELECT id FROM photo_change_requests WHERE user_id = $1 AND status = 'pending'`,
      [staff.id],
    );
    requestId = only(rows, 'a pending photo request').id;

    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/photo-requests/${requestId}/decision`,
      headers: as(ownerToken),
      payload: { status: 'approved', note: 'Fine' },
    });
    expect(res.statusCode, res.body).toBe(200);

    const view = await h.inject({
      method: 'GET',
      url: '/api/me/face',
      headers: as(staff.token),
    });
    expect(view.json().canCapture).toBe(true);
    expect(view.json().photoRequest.status).toBe('approved');
  });

  it('a second decision on the same request is refused', async () => {
    // Two owners on two devices see the same pending row. The loser of that race must
    // be told, not allowed to overwrite the first decision.
    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/photo-requests/${requestId}/decision`,
      headers: as(ownerToken),
      payload: { status: 'rejected' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ALREADY_DECIDED');
  });

  it('the employee may now replace the photo', async () => {
    const res = await enrol(staff.token, 4);
    expect(res.statusCode, res.body).toBe(200);

    const { rows } = await h.superuser.query<{ d: number[] }>(
      `SELECT face_descriptor AS d FROM users WHERE id = $1`,
      [staff.id],
    );
    expect(rows[0]?.d?.[0]).toBeCloseTo(head(descriptor(4)), 5);
  });

  it('THE APPROVAL IS SPENT — a third photo is refused again', async () => {
    /*
     * The one that would be missed. An approval that stays open is not a control at
     * all: one decision would license every replacement for the rest of that person's
     * employment, and nobody would notice because the first refusal looked correct.
     */
    const { rows } = await h.superuser.query<{ status: string; used_at: Date | null }>(
      `SELECT status, used_at FROM photo_change_requests WHERE id = $1`,
      [requestId],
    );
    expect(rows[0]?.status).toBe('used');
    expect(rows[0]?.used_at).not.toBeNull();

    const res = await enrol(staff.token, 5);
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('PHOTO_CHANGE_NOT_APPROVED');
  });

  it('and the spent request no longer blocks a new one', async () => {
    // 'used' is outside the partial unique index, so asking again is possible. A
    // control that could only ever be exercised once would be a trap.
    const res = await h.inject({
      method: 'POST',
      url: '/api/me/photo-request',
      headers: as(staff.token),
      payload: {},
    });
    expect(res.statusCode, res.body).toBe(201);
  });
});

describe('owners answer to nobody', () => {
  it('replaces their own photo without a request', async () => {
    const first = await enrol(ownerToken, 10);
    expect(first.statusCode, first.body).toBe(200);

    // The second one is the test: for an employee this is the 403 case.
    const second = await enrol(ownerToken, 11);
    expect(second.statusCode, second.body).toBe(200);

    const { rows } = await h.superuser.query<{ d: number[] }>(
      `SELECT face_descriptor AS d FROM users WHERE id = $1`,
      [ownerId],
    );
    expect(rows[0]?.d?.[0]).toBeCloseTo(head(descriptor(11)), 5);
  });

  it('records the replacement in the audit log', async () => {
    // Owners are exempt from the queue, so the audit row is the only trace a
    // replacement ever happened. If it were missing, the exemption would be silent.
    const { rows } = await h.superuser.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log
        WHERE company_id = $1 AND action = 'face.replace' AND actor_id = $2`,
      [companyId, ownerId],
    );
    expect(only(rows, 'an audit row').n).toBeGreaterThanOrEqual(1);
  });

  it('refuses to open a queue for them', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/me/photo-request',
      headers: as(ownerToken),
      payload: {},
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('NO_APPROVAL_NEEDED');
  });
});

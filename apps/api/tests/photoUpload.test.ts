/**
 * A profile photo uploaded from the gallery — and approved by the owner. See 0043.
 *
 * THE CONTROL UNDER TEST: a file proves nothing about who chose it, so an uploaded
 * photo is never applied by the person who sent it — not even as their first photo.
 * It waits on a request, and the owner's approval is what puts it on file. The live
 * camera keeps its own rules (photoChangeRequests.test.ts).
 *
 * No storage server runs here. Nothing in this flow reads an object back: keys are
 * checked by shape and owner, signed links are computed locally, and the delete after
 * a rejection is best effort by design.
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;
let companyId = '';
let companyCode = '';
let ownerToken = '';
let ownerId = '';

const PASSWORD = 'a-sufficiently-long-password';
const priya = { id: '', token: '' };
const arun = { id: '', token: '' };

const descriptor = (seed: number) =>
  Array.from({ length: 128 }, (_, i) => Math.sin(seed + i) / 2);

const firstOf = (seed: number) => descriptor(seed)[0] ?? Number.NaN;

const keyFor = (userId: string, company = companyId) =>
  `profiles/${company}/${userId}/${randomUUID()}.jpg`;

const as = (token: string) => ({ authorization: `Bearer ${token}` });

const upload = (token: string, photoKey: string, seed: number) =>
  h.inject({
    method: 'POST',
    url: '/api/me/face/upload',
    headers: as(token),
    payload: { descriptor: descriptor(seed), photoKey, consent: true },
  });

async function userFace(userId: string) {
  const { rows } = await h.superuser.query<{ d: number[] | null; photo_key: string | null }>(
    `SELECT face_descriptor AS d, photo_key FROM users WHERE id = $1`,
    [userId],
  );
  return rows[0] ?? { d: null, photo_key: null };
}

async function openRequests(userId: string) {
  const { rows } = await h.superuser.query<{
    id: string;
    status: string;
    proposed_photo_key: string | null;
  }>(
    `SELECT id, status, proposed_photo_key FROM photo_change_requests
      WHERE user_id = $1 ORDER BY created_at`,
    [userId],
  );
  return rows;
}

async function addEmployee(name: string, email: string, hash: string) {
  const { rows } = await h.superuser.query<{ id: string }>(
    `INSERT INTO users (company_id, role, status, name, email, password_hash)
     VALUES ($1, 'employee', 'pending', $2, $3, $4) RETURNING id`,
    [companyId, name, email, hash],
  );
  const id = rows[0]?.id ?? '';
  const approve = await h.inject({
    method: 'POST',
    url: `/api/owner/employees/${id}/approve`,
    headers: as(ownerToken),
    payload: { joiningDate: '2026-01-01' },
  });
  expect(approve.statusCode, approve.body).toBe(200);
  const login = await h.inject({
    method: 'POST',
    url: '/api/auth/login/employee',
    payload: { email, password: PASSWORD, companyCode },
  });
  expect(login.statusCode, login.body).toBe(200);
  return { id, token: login.json().accessToken as string };
}

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Upload Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@upload.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@upload.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@upload.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@upload.test'),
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
    `SELECT id FROM companies WHERE name = 'Upload Works'`,
  );
  companyId = rows[0].id;

  const { rows: owner } = await h.superuser.query(
    `SELECT id, password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
    [companyId],
  );
  ownerId = owner[0].id;

  Object.assign(priya, await addEmployee('Priya Menon', 'priya@upload.test', owner[0].password_hash));
  Object.assign(arun, await addEmployee('Arun Das', 'arun@upload.test', owner[0].password_hash));
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

// ---------------------------------------------------------------------------

describe('an employee upload waits for the owner', () => {
  let firstKey = '';
  let secondKey = '';

  it('files it, and leaves attendance on what it had — even with no photo at all', async () => {
    firstKey = keyFor(priya.id);
    const res = await upload(priya.token, firstKey, 1);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().status).toBe('pending');

    // The control: nothing was applied, not even as a first photo.
    expect((await userFace(priya.id)).d).toBeNull();

    const face = await h.inject({ method: 'GET', url: '/api/me/face', headers: as(priya.token) });
    expect(face.json().enrolled).toBe(false);
    expect(face.json().photoRequest).toMatchObject({ status: 'pending', kind: 'upload' });
    expect(face.json().photoRequest.proposedPhotoUrl).toEqual(expect.any(String));
    // The live camera keeps its rule: a first photo taken live is still instant.
    expect(face.json().canCapture).toBe(true);
  });

  it('puts a second pick on the SAME request rather than refusing it', async () => {
    secondKey = keyFor(priya.id);
    const res = await upload(priya.token, secondKey, 2);
    expect(res.statusCode, res.body).toBe(201);

    const rows = await openRequests(priya.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.proposed_photo_key).toBe(secondKey);
  });

  it("refuses a colleague's photo key, and another company's", async () => {
    const colleagues = await upload(priya.token, keyFor(arun.id), 3);
    expect(colleagues.statusCode, colleagues.body).toBe(403);
    expect(colleagues.json().error.code).toBe('PHOTO_KEY_REJECTED');

    const foreign = await upload(priya.token, keyFor(priya.id, randomUUID()), 3);
    expect(foreign.statusCode, foreign.body).toBe(403);

    // Neither touched the request.
    expect((await openRequests(priya.id))[0]?.proposed_photo_key).toBe(secondKey);
  });

  it('shows the owner the uploaded photo beside the current one', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/photo-requests',
      headers: as(ownerToken),
    });
    expect(res.statusCode, res.body).toBe(200);
    const row = res.json().requests.find((r: { userId: string }) => r.userId === priya.id);
    expect(row).toMatchObject({ status: 'pending', kind: 'upload' });
    expect(row.proposedPhotoUrl).toEqual(expect.any(String));
    // The storage key itself never leaves the server.
    expect(row.proposedPhotoKey).toBeUndefined();
  });

  it('applies the photo on approval, and spends the request with it', async () => {
    const [request] = await openRequests(priya.id);
    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/photo-requests/${request?.id}/decision`,
      headers: as(ownerToken),
      payload: { status: 'approved' },
    });
    expect(res.statusCode, res.body).toBe(200);

    const face = await userFace(priya.id);
    expect(face.photo_key).toBe(secondKey);
    expect(face.d?.[0]).toBeCloseTo(firstOf(2), 5);
    expect((await openRequests(priya.id))[0]?.status).toBe('used');

    const me = await h.inject({ method: 'GET', url: '/api/me/face', headers: as(priya.token) });
    expect(me.json().enrolled).toBe(true);
    expect(me.json().photoRequest).toBeNull();
  });

  it('leaves no window behind: a live replacement still needs its own approval', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/me/face/enrol',
      headers: as(priya.token),
      payload: { descriptor: descriptor(9), consent: true },
    });
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('PHOTO_CHANGE_NOT_APPROVED');
  });
});

describe('a rejected upload changes nothing', () => {
  it('keeps the photo on file and records the rejection', async () => {
    const enrolled = await h.inject({
      method: 'POST',
      url: '/api/me/face/enrol',
      headers: as(arun.token),
      payload: { descriptor: descriptor(20), consent: true },
    });
    expect(enrolled.statusCode, enrolled.body).toBe(200);

    const sent = await upload(arun.token, keyFor(arun.id), 21);
    expect(sent.statusCode, sent.body).toBe(201);

    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/photo-requests/${sent.json().requestId}/decision`,
      headers: as(ownerToken),
      payload: { status: 'rejected', note: 'Not a clear photo' },
    });
    expect(res.statusCode, res.body).toBe(200);

    expect((await userFace(arun.id)).d?.[0]).toBeCloseTo(firstOf(20), 5);
    expect((await openRequests(arun.id))[0]?.status).toBe('rejected');
  });

  it('refuses an upload over an approved camera window, and keeps the window', async () => {
    const asked = await h.inject({
      method: 'POST',
      url: '/api/me/photo-request',
      headers: as(arun.token),
      payload: {},
    });
    expect(asked.statusCode, asked.body).toBe(201);
    const approved = await h.inject({
      method: 'POST',
      url: `/api/owner/photo-requests/${asked.json().request.id}/decision`,
      headers: as(ownerToken),
      payload: { status: 'approved' },
    });
    expect(approved.statusCode, approved.body).toBe(200);

    const res = await upload(arun.token, keyFor(arun.id), 22);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe('PHOTO_CHANGE_ALREADY_APPROVED');

    // The approval is still there to use with the camera.
    const live = await h.inject({
      method: 'POST',
      url: '/api/me/face/enrol',
      headers: as(arun.token),
      payload: { descriptor: descriptor(23), consent: true },
    });
    expect(live.statusCode, live.body).toBe(200);
  });
});

describe('an owner answers to nobody', () => {
  it('applies their own upload at once', async () => {
    const key = keyFor(ownerId);
    const res = await upload(ownerToken, key, 30);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status).toBe('applied');

    const face = await userFace(ownerId);
    expect(face.photo_key).toBe(key);
    expect(face.d?.[0]).toBeCloseTo(firstOf(30), 5);
    expect(await openRequests(ownerId)).toHaveLength(0);
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

/**
 * Joining by QR code (0042): the owner's QR opens /join/<token>, a new employee sends a
 * name, an email and a password of at least 8 characters, and lands in the approval
 * queue. Pinned here: the request really is pending, the token can be replaced and the
 * old one then stops working, and an 8-character password can actually sign in — the
 * sign-in schema used to demand 10.
 */

let h: Harness;
let ownerToken = '';

const OWNER_EMAIL = 'owner@qrjoin.test';
const OWNER_PASSWORD = 'a-sufficiently-long-password';

const auth = () => ({ authorization: `Bearer ${ownerToken}` });

beforeAll(async () => {
  h = await startHarness();

  const step1 = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'QR Works',
      ownerName: 'Meera Iyer',
      email: OWNER_EMAIL,
      password: OWNER_PASSWORD,
      confirmPassword: OWNER_PASSWORD,
      organizationSize: 12,
    },
  });
  expect(step1.statusCode, step1.body).toBe(201);
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: OWNER_EMAIL, purpose: 'signup' },
  });
  const verify = await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: { email: OWNER_EMAIL, purpose: 'signup', code: latestOtpFor(h, OWNER_EMAIL) },
  });
  expect(verify.statusCode, verify.body).toBe(200);
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: step1.json().onboardingToken },
  });
  expect(complete.statusCode, complete.body).toBe(201);
  ownerToken = complete.json().accessToken;
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

async function currentToken(): Promise<string> {
  const res = await h.inject({ method: 'GET', url: '/api/owner/join-link', headers: auth() });
  expect(res.statusCode, res.body).toBe(200);
  expect(res.json().companyName).toBe('QR Works');
  return res.json().token as string;
}

function join(token: string, payload: Record<string, string>) {
  return h.inject({ method: 'POST', url: `/api/onboarding/join/${token}`, payload });
}

describe('joining by QR code', () => {
  it('gives the owner one stable link', async () => {
    const first = await currentToken();
    expect(first).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(await currentToken()).toBe(first);
  });

  it('names the company on the join page, and nothing for a bad token', async () => {
    const page = await h.inject({ method: 'GET', url: `/api/onboarding/join/${await currentToken()}` });
    expect(page.statusCode, page.body).toBe(200);
    expect(page.json()).toEqual({ companyName: 'QR Works' });

    const bad = await h.inject({ method: 'GET', url: '/api/onboarding/join/not-a-real-token-at-all-xx' });
    expect(bad.statusCode).toBe(404);
    expect(bad.json().error.code).toBe('JOIN_LINK_INVALID');
  });

  it('refuses a password under 8 characters', async () => {
    const res = await join(await currentToken(), {
      name: 'Short Pass',
      email: 'short@qrjoin.test',
      password: 'seven77',
      confirmPassword: 'seven77',
    });
    expect(res.statusCode).toBe(400);
  });

  it('puts the person in the approval queue, and an 8-character password signs in', async () => {
    const res = await join(await currentToken(), {
      name: 'Asha Patel',
      email: 'asha@qrjoin.test',
      password: 'eight888',
      confirmPassword: 'eight888',
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ companyName: 'QR Works', status: 'pending' });

    const pending = await h.inject({
      method: 'GET',
      url: '/api/owner/employees/pending',
      headers: auth(),
    });
    expect(pending.statusCode, pending.body).toBe(200);
    expect(pending.json().pending.map((p: { email: string }) => p.email)).toContain(
      'asha@qrjoin.test',
    );

    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email: 'asha@qrjoin.test', password: 'eight888' },
    });
    expect(login.statusCode, login.body).toBe(200);
    expect(login.json().user).toMatchObject({ role: 'employee', status: 'pending' });
  });

  it('explains a second request from the same email, as the code form does', async () => {
    const again = await join(await currentToken(), {
      name: 'Asha Patel',
      email: 'asha@qrjoin.test',
      password: 'eight888',
      confirmPassword: 'eight888',
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('ALREADY_REQUESTED');
  });

  it('stops the old code working the moment the owner makes a new one', async () => {
    const old = await currentToken();
    const rotated = await h.inject({
      method: 'POST',
      url: '/api/owner/join-link/rotate',
      headers: auth(),
    });
    expect(rotated.statusCode, rotated.body).toBe(200);
    const fresh = rotated.json().token as string;
    expect(fresh).not.toBe(old);

    const stale = await join(old, {
      name: 'Late Comer',
      email: 'late@qrjoin.test',
      password: 'eight888',
      confirmPassword: 'eight888',
    });
    expect(stale.statusCode).toBe(404);
    expect(stale.json().error.code).toBe('JOIN_LINK_INVALID');

    const ok = await join(fresh, {
      name: 'Late Comer',
      email: 'late@qrjoin.test',
      password: 'eight888',
      confirmPassword: 'eight888',
    });
    expect(ok.statusCode, ok.body).toBe(201);
  });

  it('keeps the link away from anyone not signed in as the owner', async () => {
    const res = await h.inject({ method: 'GET', url: '/api/owner/join-link' });
    expect(res.statusCode).toBe(401);
  });
});

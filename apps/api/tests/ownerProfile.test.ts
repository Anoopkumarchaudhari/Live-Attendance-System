/**
 * The owner's own details, edited from §8.2 Profile.
 *
 * Two different kinds of change live on that card, and they are tested as two things:
 *
 *   NAME AND PHONE are a form. Partial by key, audited, and the name cannot be emptied.
 *
 *   THE EMAIL is not a form. It is the address every sign-in code and every password
 *   reset is sent to, so a wrong one is an account nobody can enter again. It moves only
 *   after the current password has been checked — twice — and a code has come back from
 *   the new address. Most of this file is about what that flow refuses.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;

const PASSWORD = 'a-sufficiently-long-password';
const OTHER_PASSWORD = 'another-owners-long-password';

interface Owner {
  email: string;
  token: string;
  userId: string;
  companyId: string;
}

async function signUpOwner(
  companyName: string,
  email: string,
  password = PASSWORD,
): Promise<Owner> {
  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName,
      ownerName: 'Anoop Kumar',
      email,
      password,
      confirmPassword: password,
    },
  });
  expect(details.statusCode, details.body).toBe(201);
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
  expect(complete.statusCode, complete.body).toBe(201);

  const { rows } = await h.superuser.query(
    `SELECT id, company_id FROM users WHERE email = $1 AND role = 'owner'`,
    [email],
  );
  return {
    email,
    token: complete.json().accessToken as string,
    userId: rows[0].id as string,
    companyId: rows[0].company_id as string,
  };
}

beforeAll(async () => {
  h = await startHarness();
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

const as = (owner: Owner) => ({ authorization: `Bearer ${owner.token}` });

async function userRow(owner: Owner) {
  const { rows } = await h.superuser.query(
    `SELECT name, phone, email::text AS email, email_verified FROM users WHERE id = $1`,
    [owner.userId],
  );
  return rows[0];
}

const audit = async (owner: Owner, action: string) => {
  const res = await h.inject({
    method: 'GET',
    url: `/api/owner/audit?action=${action}`,
    headers: as(owner),
  });
  return res.json().entries as {
    actorName: string | null;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  }[];
};

describe('editing the owner’s name and phone', () => {
  const patch = (owner: Owner, payload: Record<string, unknown>) =>
    h.inject({ method: 'PATCH', url: '/api/owner/profile', headers: as(owner), payload });

  it('changes the name, and the profile and the session both show it', async () => {
    const owner = await signUpOwner('Profile Name Co', 'name@owner-profile.test');

    const res = await patch(owner, { name: '  Anoop Kumar Chaudhari  ' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await userRow(owner)).name).toBe('Anoop Kumar Chaudhari');

    const profile = await h.inject({
      method: 'GET',
      url: '/api/owner/profile',
      headers: as(owner),
    });
    expect(profile.json().owner.name).toBe('Anoop Kumar Chaudhari');

    // The console header's "Owner · <name>" is drawn from /auth/me.
    const me = await h.inject({ method: 'GET', url: '/api/auth/me', headers: as(owner) });
    expect(me.json().user.name).toBe('Anoop Kumar Chaudhari');
  });

  it('sets a phone, leaves it alone when absent, and clears it when sent blank', async () => {
    const owner = await signUpOwner('Profile Phone Co', 'phone@owner-profile.test');
    expect((await userRow(owner)).phone).toBeNull();

    expect((await patch(owner, { phone: '+91 98765 43210' })).statusCode).toBe(200);
    expect((await userRow(owner)).phone).toBe('+91 98765 43210');

    // Only the name is sent. The phone must survive it.
    expect((await patch(owner, { name: 'Anoop K' })).statusCode).toBe(200);
    expect((await userRow(owner)).phone).toBe('+91 98765 43210');

    // An empty string is how a text box says "cleared", and it lands as NULL.
    expect((await patch(owner, { phone: '' })).statusCode).toBe(200);
    expect((await userRow(owner)).phone).toBeNull();
  });

  it('refuses a blank name, a malformed phone and an empty body, and changes nothing', async () => {
    const owner = await signUpOwner('Profile Invalid Co', 'invalid@owner-profile.test');
    const before = await userRow(owner);

    // The name is the actor on every history entry; unlike the phone it cannot be cleared.
    expect((await patch(owner, { name: ' ' })).statusCode).toBe(400);
    expect((await patch(owner, { name: null })).statusCode).toBe(400);
    expect((await patch(owner, { phone: 'call me' })).statusCode).toBe(400);

    const empty = await patch(owner, {});
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error.code).toBe('NOTHING_TO_UPDATE');

    expect(await userRow(owner)).toEqual(before);
  });

  /**
   * THE EMAIL IS NOT A FIELD HERE. Sent to this route it is simply not read — the account
   * must not be movable to another mailbox by a form that asks for no password.
   */
  it('ignores an email sent to the form route', async () => {
    const owner = await signUpOwner('Profile Sneak Co', 'sneak@owner-profile.test');
    await patch(owner, { name: 'Anoop Kumar', email: 'attacker@owner-profile.test' });
    expect((await userRow(owner)).email).toBe('sneak@owner-profile.test');
  });

  it('records the change under the name the owner had when they made it', async () => {
    const owner = await signUpOwner('Profile Audit Co', 'audit@owner-profile.test');
    await patch(owner, { name: 'Renamed Owner' });
    // Pressed twice: one fact, one entry.
    await patch(owner, { name: 'Renamed Owner' });

    const entries = await audit(owner, 'owner.profile.update');
    expect(entries).toHaveLength(1);
    expect(entries[0]?.actorName).toBe('Anoop Kumar');
    expect(entries[0]?.before).toEqual({ name: 'Anoop Kumar' });
    expect(entries[0]?.after).toEqual({ name: 'Renamed Owner' });
  });
});

describe('changing the sign-in email', () => {
  const request = (owner: Owner, newEmail: string, password = PASSWORD) =>
    h.inject({
      method: 'POST',
      url: '/api/auth/email/change',
      headers: as(owner),
      payload: { newEmail, password },
    });

  const verify = (owner: Owner, newEmail: string, code: string, password = PASSWORD) =>
    h.inject({
      method: 'POST',
      url: '/api/auth/email/change/verify',
      headers: as(owner),
      payload: { newEmail, password, code },
    });

  const mailTo = (address: string) => h.sentMail.filter((mail) => mail.to === address);

  it('moves the account only after a code comes back from the new address', async () => {
    const owner = await signUpOwner('Email Happy Co', 'old@email-change.test');
    const next = 'new@email-change.test';

    const step1 = await request(owner, next);
    expect(step1.statusCode, step1.body).toBe(200);

    // NOTHING HAS CHANGED YET. A code was sent; the account still belongs to the old
    // address, so an owner who never receives the code has lost nothing.
    expect((await userRow(owner)).email).toBe('old@email-change.test');

    const step2 = await verify(owner, next, latestOtpFor(h, next));
    expect(step2.statusCode, step2.body).toBe(200);
    expect(step2.json().email).toBe(next);

    expect(await userRow(owner)).toMatchObject({ email: next, email_verified: true });

    // Both lookup tables followed by trigger — they are what a sign-in resolves through.
    const { rows: directory } = await h.superuser.query(
      `SELECT (SELECT email::text FROM owner_directory WHERE user_id = $1) AS owner_email,
              (SELECT email::text FROM user_directory  WHERE user_id = $1) AS user_email`,
      [owner.userId],
    );
    expect(directory[0]).toEqual({ owner_email: next, user_email: next });

    // The OLD address is told, after the fact — the only notice its owner would get if
    // the change were not theirs.
    await expect
      .poll(() => mailTo('old@email-change.test').some((mail) => mail.text.includes(next)))
      .toBe(true);

    const entries = await audit(owner, 'owner.email.change');
    expect(entries[0]?.before).toEqual({ email: 'old@email-change.test' });
    expect(entries[0]?.after).toEqual({ email: next });

    // And the point of it all: the new address signs in, the old one no longer does.
    const withNew = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner',
      payload: { email: next, password: PASSWORD },
    });
    expect(withNew.statusCode, withNew.body).toBe(200);

    const withOld = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner',
      payload: { email: 'old@email-change.test', password: PASSWORD },
    });
    expect(withOld.statusCode).not.toBe(200);
  });

  /**
   * THE PASSWORD IS THE PROOF OF WHO IS ASKING. The code goes to an address the caller
   * chose, so it proves nothing about them; without this, anybody at an unlocked screen
   * could move the account to their own mailbox and reset the password through it.
   */
  it('sends nothing without the current password', async () => {
    const owner = await signUpOwner('Email Password Co', 'pw@email-change.test');
    const next = 'pw-new@email-change.test';

    const res = await request(owner, next, 'not-the-right-password');
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('WRONG_PASSWORD');
    expect(mailTo(next)).toHaveLength(0);
  });

  /**
   * THE ATTACK THE SECOND PASSWORD CHECK EXISTS FOR.
   *
   * A code is matched on address and purpose alone. So an attacker with their OWN
   * account can have a perfectly genuine code sent to their own mailbox — and then
   * present it from a victim's unlocked session. The code is right. The only thing wrong
   * is whose account it is being spent on, and the password is what says so.
   */
  it('will not spend a code that another account had sent', async () => {
    const victim = await signUpOwner('Email Victim Co', 'victim@email-change.test');
    const attacker = await signUpOwner(
      'Email Attacker Co',
      'attacker@email-change.test',
      OTHER_PASSWORD,
    );
    const mailbox = 'attacker-inbox@email-change.test';

    // The attacker asks, from their own account and with their own password.
    expect((await request(attacker, mailbox, OTHER_PASSWORD)).statusCode).toBe(200);
    const code = latestOtpFor(h, mailbox);

    // ...and presents the code in the victim's session. They do not have the victim's
    // password, so they send the one they do have.
    const res = await verify(victim, mailbox, code, OTHER_PASSWORD);
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('WRONG_PASSWORD');
    expect((await userRow(victim)).email).toBe('victim@email-change.test');

    // The refusal came BEFORE the code was looked at, so the genuine request it belongs
    // to still works — a wrong password must not burn somebody else's challenge.
    expect((await verify(attacker, mailbox, code, OTHER_PASSWORD)).statusCode).toBe(200);
  });

  it('refuses a wrong code and leaves the account where it was', async () => {
    const owner = await signUpOwner('Email Code Co', 'code@email-change.test');
    const next = 'code-new@email-change.test';
    await request(owner, next);
    const real = latestOtpFor(h, next);
    const wrong = real === '000000' ? '000001' : '000000';

    const res = await verify(owner, next, wrong);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('OTP_INCORRECT');
    expect((await userRow(owner)).email).toBe('code@email-change.test');
  });

  it('refuses a code for an address that was never asked about', async () => {
    const owner = await signUpOwner('Email Skip Co', 'skip@email-change.test');
    // Straight to step two. There is no challenge for this address, so no code is right.
    const res = await verify(owner, 'skip-new@email-change.test', '123456');
    expect(res.statusCode).toBe(400);
    expect((await userRow(owner)).email).toBe('skip@email-change.test');
  });

  it('refuses an address somebody else already signs in with, before sending anything', async () => {
    const owner = await signUpOwner('Email Taken Co', 'taken-a@email-change.test');
    const other = await signUpOwner('Email Taken Other Co', 'taken-b@email-change.test');
    const sentBefore = mailTo(other.email).length;

    const res = await request(owner, other.email);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('EMAIL_TAKEN');
    // No code lands in the other owner's inbox for a change they know nothing about.
    expect(mailTo(other.email)).toHaveLength(sentBefore);
  });

  it('refuses the address the account already has', async () => {
    const owner = await signUpOwner('Email Same Co', 'same@email-change.test');
    // Case and spacing are not a different address.
    const res = await request(owner, '  SAME@email-change.test ');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('SAME_EMAIL');
  });

  it('is refused to anybody who is not signed in', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/email/change',
      payload: { newEmail: 'nobody@email-change.test', password: PASSWORD },
    });
    expect(res.statusCode).toBe(401);
  });
});

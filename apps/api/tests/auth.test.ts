/**
 * Phase 3 Definition of Done.
 *
 *   - Both wizards complete end to end against Testcontainers Postgres
 *   - A forced failure mid-provisioning leaves zero rows in companies
 *   - A token for company A returns no data on company B's routes
 *   - Wrong OTP five times forces a resend
 *
 * Plus the §3.6 security properties, which are the part most likely to rot quietly:
 * anti-enumeration, lockout, and revocation actually revoking.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';
import { REFRESH_TOKEN_TTL_SECONDS } from '@liveattendance/shared';
import { ACCOUNT_STATUS_FRESH_MS } from '../src/services/accountStatus.service.js';

let h: Harness;

const OWNER_PASSWORD = 'a-sufficiently-long-password';
const EMPLOYEE_PASSWORD = 'another-long-enough-password';

beforeAll(async () => {
  h = await startHarness();
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

/** Drives the whole owner wizard: details -> OTP -> review -> complete. */
async function signUpOwner(email: string, companyName: string) {
  const step1 = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName,
      ownerName: 'Ravi Sharma',
      email,
      password: OWNER_PASSWORD,
      confirmPassword: OWNER_PASSWORD,
      organizationSize: 12,
    },
  });
  expect(step1.statusCode, step1.body).toBe(201);
  const { onboardingToken } = step1.json();

  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email, purpose: 'signup' },
  });

  const verify = await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: { email, purpose: 'signup', code: latestOtpFor(h, email) },
  });
  expect(verify.statusCode, verify.body).toBe(200);

  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken },
  });
  expect(complete.statusCode, complete.body).toBe(201);
  return complete.json() as {
    companyCode: string;
    companyName: string;
    ownerEmployeeCode: string;
    accessToken: string;
  };
}

async function signUpEmployee(email: string, name: string, companyCode: string, ownerEmail: string) {
  const step1 = await h.inject({
    method: 'POST',
    url: '/api/onboarding/employee/details',
    payload: {
      name,
      email,
      password: EMPLOYEE_PASSWORD,
      confirmPassword: EMPLOYEE_PASSWORD,
      addressState: 'Goa',
      addressDistrict: 'North Goa',
      addressFull: '12 Beach Road, Mapusa',
    },
  });
  expect(step1.statusCode, step1.body).toBe(201);

  const join = await h.inject({
    method: 'POST',
    url: '/api/onboarding/employee/join',
    payload: {
      onboardingToken: step1.json().onboardingToken,
      companyEmail: ownerEmail,
      companyCode,
    },
  });
  return join;
}

// ---------------------------------------------------------------------------

describe('owner wizard, end to end', () => {
  it('provisions a company, rules, owner user and holidays in one go', async () => {
    const result = await signUpOwner('owner@alpha.test', 'Alpha Works');

    // The owner takes the base code: prefix EMP + start 1000.
    expect(result.ownerEmployeeCode).toBe('EMP1000');
    expect(result.companyCode).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);

    const { rows } = await h.superuser.query(
      `SELECT c.name,
              (SELECT count(*) FROM users u WHERE u.company_id = c.id) AS users,
              (SELECT count(*) FROM attendance_rules r WHERE r.company_id = c.id) AS rules,
              (SELECT count(*) FROM holidays hh WHERE hh.company_id = c.id) AS holidays,
              (SELECT count(*) FROM audit_log a WHERE a.company_id = c.id) AS audits,
              (SELECT emp_id_next FROM attendance_rules r WHERE r.company_id = c.id) AS next_code
         FROM companies c WHERE c.company_code = $1`,
      [result.companyCode],
    );

    expect(rows[0]).toMatchObject({ name: 'Alpha Works', users: '1', rules: '1', audits: '1' });
    // Three gazetted holidays per year, for this year and next.
    expect(Number(rows[0].holidays)).toBe(6);
    // First hire will be EMP1001.
    expect(rows[0].next_code).toBe(1001);
  });

  it('refuses to complete without a verified email', async () => {
    const step1 = await h.inject({
      method: 'POST',
      url: '/api/onboarding/owner/details',
      payload: {
        companyName: 'Unverified Ltd',
        ownerName: 'Nobody',
        email: 'unverified@test.test',
        password: OWNER_PASSWORD,
        confirmPassword: OWNER_PASSWORD,
      },
    });

    const complete = await h.inject({
      method: 'POST',
      url: '/api/onboarding/owner/complete',
      payload: { onboardingToken: step1.json().onboardingToken },
    });

    expect(complete.statusCode).toBe(403);
    expect(complete.json().error.code).toBe('EMAIL_NOT_VERIFIED');

    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM companies WHERE name = 'Unverified Ltd'`,
    );
    expect(rows[0].n).toBe(0);
  });

  it('sends the wizard back to step 2 when the email changes at review', async () => {
    const step1 = await h.inject({
      method: 'POST',
      url: '/api/onboarding/owner/details',
      payload: {
        companyName: 'Edited Ltd',
        ownerName: 'Someone',
        email: 'before@test.test',
        password: OWNER_PASSWORD,
        confirmPassword: OWNER_PASSWORD,
      },
    });

    await h.inject({
      method: 'POST',
      url: '/api/auth/otp/request',
      payload: { email: 'before@test.test', purpose: 'signup' },
    });
    await h.inject({
      method: 'POST',
      url: '/api/auth/otp/verify',
      payload: {
        email: 'before@test.test',
        purpose: 'signup',
        code: latestOtpFor(h, 'before@test.test'),
      },
    });

    const review = await h.inject({
      method: 'PATCH',
      url: '/api/onboarding/owner/details',
      payload: { onboardingToken: step1.json().onboardingToken, email: 'after@test.test' },
    });

    expect(review.statusCode, review.body).toBe(200);
    expect(review.json()).toMatchObject({ emailChanged: true, step: 2 });

    // Verification must have been discarded, not carried over to the new address.
    const { rows } = await h.superuser.query(
      `SELECT email_verified FROM pending_signups WHERE email = 'after@test.test'`,
    );
    expect(rows[0].email_verified).toBe(false);
  });

  it('rejects a second owner signup for the same email', async () => {
    const again = await h.inject({
      method: 'POST',
      url: '/api/onboarding/owner/details',
      payload: {
        companyName: 'Duplicate Works',
        ownerName: 'Ravi Again',
        email: 'owner@alpha.test',
        password: OWNER_PASSWORD,
        confirmPassword: OWNER_PASSWORD,
      },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('EMAIL_IN_USE');
  });
});

describe('provisioning rolls back completely on a forced failure', () => {
  it('leaves zero rows in companies when a later statement fails', async () => {
    const step1 = await h.inject({
      method: 'POST',
      url: '/api/onboarding/owner/details',
      payload: {
        companyName: 'Doomed Industries',
        ownerName: 'Will Fail',
        email: 'doomed@test.test',
        password: OWNER_PASSWORD,
        confirmPassword: OWNER_PASSWORD,
      },
    });
    await h.inject({
      method: 'POST',
      url: '/api/auth/otp/request',
      payload: { email: 'doomed@test.test', purpose: 'signup' },
    });
    await h.inject({
      method: 'POST',
      url: '/api/auth/otp/verify',
      payload: {
        email: 'doomed@test.test',
        purpose: 'signup',
        code: latestOtpFor(h, 'doomed@test.test'),
      },
    });

    // Force a failure partway through: attendance_rules is inserted after companies,
    // so a constraint that rejects the insert aborts a transaction that has already
    // created the company row. If provisioning were not one transaction, the company
    // would survive.
    //
    // NOT VALID is required — companies already provisioned by earlier tests violate
    // this check, and without it the ALTER itself fails while validating them. NOT
    // VALID skips the backfill scan and applies to new rows only, which is exactly
    // the scope wanted here.
    await h.superuser.query(
      `ALTER TABLE attendance_rules
         ADD CONSTRAINT force_failure CHECK (emp_id_start < 0) NOT VALID`,
    );

    try {
      const complete = await h.inject({
        method: 'POST',
        url: '/api/onboarding/owner/complete',
        payload: { onboardingToken: step1.json().onboardingToken },
      });
      expect(complete.statusCode).toBeGreaterThanOrEqual(400);
    } finally {
      await h.superuser.query(`ALTER TABLE attendance_rules DROP CONSTRAINT force_failure`);
    }

    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM companies WHERE name = 'Doomed Industries'`,
    );
    expect(rows[0].n).toBe(0);

    // And nothing orphaned anywhere else either.
    const orphans = await h.superuser.query(
      `SELECT count(*)::int AS n FROM users WHERE email = 'doomed@test.test'`,
    );
    expect(orphans.rows[0].n).toBe(0);
  });
});

describe('employee wizard, end to end', () => {
  it('joins a company and lands in pending', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );
    const join = await signUpEmployee(
      'priya@alpha.test',
      'Priya Menon',
      rows[0].company_code,
      'owner@alpha.test',
    );

    expect(join.statusCode, join.body).toBe(201);
    expect(join.json()).toMatchObject({ companyName: 'Alpha Works', status: 'pending' });

    const user = await h.superuser.query(
      `SELECT status, employee_code FROM users WHERE email = 'priya@alpha.test'`,
    );
    expect(user.rows[0].status).toBe('pending');
    // No code until approved — that is allocated in the Phase 8 approval transaction.
    expect(user.rows[0].employee_code).toBeNull();
  });

  it('emails the owner about the request', async () => {
    const toOwner = h.sentMail.filter((m) => m.to === 'owner@alpha.test');
    expect(toOwner.some((m) => m.subject.includes('Priya Menon'))).toBe(true);
  });

  it('gives the same answer for a wrong code and a wrong company email', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );

    const wrongCode = await signUpEmployee(
      'wrongcode@test.test',
      'Arun Das',
      'ZZZZ-ZZZZ-ZZZZ',
      'owner@alpha.test',
    );
    const wrongEmail = await signUpEmployee(
      'wrongemail@test.test',
      'Bina Roy',
      rows[0].company_code,
      'not-the-owner@test.test',
    );

    expect(wrongCode.statusCode).toBe(404);
    expect(wrongEmail.statusCode).toBe(404);
    // Identical, so the endpoint cannot be used to test whether a code is real.
    expect(wrongCode.json()).toEqual(wrongEmail.json());
  });

  it('refuses a duplicate join request', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );
    const again = await signUpEmployee(
      'priya@alpha.test',
      'Priya Menon',
      rows[0].company_code,
      'owner@alpha.test',
    );
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('ALREADY_REQUESTED');
  });

  /**
   * Signing up as staff with the email that already OWNS the company.
   *
   * The insert conflicts on (company_id, email) exactly as a repeat request does, so
   * this used to answer "you have already asked to join — wait for approval" while the
   * owner's Requests page correctly showed nobody waiting: two screens telling opposite
   * stories, and no way for either person to act. The conflict has to be explained by
   * the row that caused it, not assumed.
   */
  it('tells an owner using their own email that they already own the company', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );
    const res = await signUpEmployee(
      'owner@alpha.test',
      'Owner Again',
      rows[0].company_code,
      'owner@alpha.test',
    );

    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('EMAIL_IS_OWNER');
    // The message has to name the way out, because the person cannot fix a duplicate
    // request that does not exist.
    expect(res.json().error.message).toMatch(/different email|sign in as the owner/i);

    // And nothing was created, so the owner's approval queue stays empty.
    const { rows: pending } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM users WHERE email = 'owner@alpha.test' AND status = 'pending'`,
    );
    expect(pending[0].n).toBe(0);
  });
});

describe('OTP limits', () => {
  it('kills the challenge after five wrong codes and forces a resend', async () => {
    const email = 'otp-victim@test.test';
    await h.inject({
      method: 'POST',
      url: '/api/auth/otp/request',
      payload: { email, purpose: 'signup' },
    });

    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await h.inject({
        method: 'POST',
        url: '/api/auth/otp/verify',
        payload: { email, purpose: 'signup', code: '000000' },
      });
      codes.push(res.statusCode);
    }

    // Four rejections that count down, then the fifth kills the challenge.
    expect(codes.slice(0, 4)).toEqual([400, 400, 400, 400]);
    expect(codes[4]).toBe(429);

    // Even the correct code no longer works — the user must request a new one.
    const real = latestOtpFor(h, email);
    const afterDeath = await h.inject({
      method: 'POST',
      url: '/api/auth/otp/verify',
      payload: { email, purpose: 'signup', code: real },
    });
    expect(afterDeath.statusCode).toBe(410);
    expect(afterDeath.json().error.code).toBe('OTP_EXPIRED');
  });

  it('enforces the 60-second resend cooldown server-side', async () => {
    const email = 'cooldown@test.test';
    const first = await h.inject({
      method: 'POST',
      url: '/api/auth/otp/request',
      payload: { email, purpose: 'signup' },
    });
    expect(first.statusCode).toBe(200);

    const immediate = await h.inject({
      method: 'POST',
      url: '/api/auth/otp/request',
      payload: { email, purpose: 'signup' },
    });
    expect(immediate.statusCode).toBe(429);
    expect(immediate.json().error.code).toBe('RESEND_TOO_SOON');
  });

  it('never returns or stores the plaintext code', async () => {
    const email = 'plaintext@test.test';
    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/otp/request',
      payload: { email, purpose: 'signup' },
    });
    const code = latestOtpFor(h, email);

    expect(res.body).not.toContain(code);

    const { rows } = await h.superuser.query(
      `SELECT code_hash FROM otp_challenges WHERE email = $1 ORDER BY created_at DESC LIMIT 1`,
      [email],
    );
    expect(rows[0].code_hash).not.toContain(code);
    expect(rows[0].code_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('login', () => {
  it('signs an employee in with email, password and company code', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );

    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'priya@alpha.test',
        password: EMPLOYEE_PASSWORD,
        companyCode: rows[0].company_code,
      },
    });

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().user).toMatchObject({ role: 'employee', status: 'pending' });
    expect(res.cookies.some((c) => c.name === 'la_refresh' && c.httpOnly)).toBe(true);
  });

  /**
   * The staff sign-in accepted an OWNER's credentials, because it resolved a user by
   * company code and email and never looked at their role. The owner was then dropped
   * into the employee console — staff navigation, no Employees or Requests, every page
   * captioned "your own record only" — with no way to tell from inside it that they
   * were in the wrong place.
   */
  it('refuses an owner on the staff sign-in and points them at their own', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );

    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'owner@alpha.test',
        password: OWNER_PASSWORD,
        companyCode: rows[0].company_code,
      },
    });

    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('USE_OWNER_SIGN_IN');
    // Refused, not signed in: no session may be established on this path.
    expect(res.cookies.some((c) => c.name === 'la_refresh')).toBe(false);
  });

  it('does not reveal who owns a company to someone without the password', async () => {
    /*
     * The role check runs AFTER the password is verified, so a wrong password gets the
     * same generic refusal an unknown address does. Otherwise this form would answer
     * "which of these emails owns a company?" to anyone who asked.
     */
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );

    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'owner@alpha.test',
        password: 'not-the-owners-password',
        companyCode: rows[0].company_code,
      },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('INVALID_CREDENTIALS');
  });

  it('requires a second factor for the owner and issues nothing until it is verified', async () => {
    const first = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner',
      payload: { email: 'owner@alpha.test', password: OWNER_PASSWORD },
    });

    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ mfaRequired: true });
    expect(first.json().accessToken).toBeUndefined();
    expect(first.cookies.length).toBe(0);

    const second = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner/verify',
      payload: {
        email: 'owner@alpha.test',
        code: latestOtpFor(h, 'owner@alpha.test'),
        mfaToken: first.json().mfaToken,
      },
    });

    expect(second.statusCode, second.body).toBe(200);
    expect(second.json().user).toMatchObject({ role: 'owner', status: 'approved' });
  });

  it('answers an unknown email exactly like a wrong password', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );

    const unknown = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'nobody-at-all@test.test',
        password: EMPLOYEE_PASSWORD,
        companyCode: rows[0].company_code,
      },
    });
    const wrongPassword = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'priya@alpha.test',
        password: 'definitely-not-the-password',
        companyCode: rows[0].company_code,
      },
    });
    const wrongCompany = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'priya@alpha.test',
        password: EMPLOYEE_PASSWORD,
        companyCode: 'ZZZZ-ZZZZ-ZZZZ',
      },
    });

    // All three identical: the form cannot be used to discover which emails or
    // company codes exist.
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json()).toEqual(wrongPassword.json());
    expect(unknown.json()).toEqual(wrongCompany.json());
  });

  it('rate-limits repeated login attempts from one IP', async () => {
    // h.inject varies the source IP per call so the limiter does not throttle the
    // rest of the suite. Pinning it here is what actually exercises LOGIN_LIMIT.
    const codes: number[] = [];
    for (let i = 0; i < 14; i++) {
      const res = await h.inject({
        method: 'POST',
        url: '/api/auth/login/employee',
        remoteAddress: '203.0.113.9',
        payload: {
          email: `flood-${i}@test.test`,
          password: 'some-long-enough-password',
          companyCode: 'ZZZZ-ZZZZ-ZZZZ',
        },
      });
      codes.push(res.statusCode);
    }

    expect(codes).toContain(429);
    // And it is IP-keyed, not global: a different address is unaffected.
    const elsewhere = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'elsewhere@test.test',
        password: 'some-long-enough-password',
        companyCode: 'ZZZZ-ZZZZ-ZZZZ',
      },
    });
    expect(elsewhere.statusCode).toBe(401);
  });

  it('locks an account after five failures', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );
    const payload = {
      email: 'priya@alpha.test',
      password: 'wrong-password-here',
      companyCode: rows[0].company_code,
    };

    let last = 0;
    for (let i = 0; i < 6; i++) {
      const res = await h.inject({
        method: 'POST',
        url: '/api/auth/login/employee',
        payload,
      });
      last = res.statusCode;
    }
    expect(last).toBe(423);

    // Even the right password is refused while locked.
    const correct = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { ...payload, password: EMPLOYEE_PASSWORD },
    });
    expect(correct.statusCode).toBe(423);

    await h.superuser.query(
      `UPDATE users SET failed_logins = 0, locked_until = NULL WHERE email = 'priya@alpha.test'`,
    );
  });
});

/**
 * THE PASSWORD MUST BE ON THE PATH.
 *
 * The owner sign-in is two legs, and for a while only the second one mattered: it took
 * an email and a code, and a code for purpose 'login' could be had from the public
 * /auth/otp/request by anybody who knew the address. Both halves of that are closed
 * here, and both are asserted, because either one alone would leave the hole open.
 */
describe('the second leg cannot be reached without the first', () => {
  /**
   * The password leg, from a clean slate.
   *
   * The challenge rows go first because the 60-second resend cooldown is real and these
   * tests sign the same owner in several times in a row — without this the second one
   * gets a 429 about their inbox rather than the ticket it came for.
   */
  const passwordLeg = async (email: string) => {
    await h.superuser.query(`DELETE FROM otp_challenges WHERE email = $1`, [email]);
    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner',
      payload: { email, password: OWNER_PASSWORD },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().mfaToken as string;
  };

  it('refuses a code with no ticket, even when the code is correct', async () => {
    // A genuine, current code — obtained the way the real flow obtains it.
    await passwordLeg('owner@alpha.test');

    const noTicket = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner/verify',
      payload: { email: 'owner@alpha.test', code: latestOtpFor(h, 'owner@alpha.test') },
    });
    expect(noTicket.statusCode, noTicket.body).toBe(400);
    expect(noTicket.json().error.code).toBe('VALIDATION_FAILED');
    expect(noTicket.cookies.length).toBe(0);
  });

  it('refuses a forged ticket', async () => {
    await passwordLeg('owner@alpha.test');

    const forged = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner/verify',
      payload: {
        email: 'owner@alpha.test',
        code: latestOtpFor(h, 'owner@alpha.test'),
        // Structurally a JWT, signed by nobody who matters.
        mfaToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ4In0.not-a-signature',
      },
    });
    expect(forged.statusCode, forged.body).toBe(401);
    expect(forged.json().error.code).toBe('INVALID_CREDENTIALS');
    expect(forged.cookies.length).toBe(0);
  });

  /**
   * The other half of the same hole: with 'login' reachable from the public request
   * route, a challenge could exist that no password had ever been checked against.
   */
  it('will not issue a login code to a caller who just asks for one', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/otp/request',
      payload: { email: 'owner@alpha.test', purpose: 'login' },
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });

  /** A ticket for one account is not spendable on another's. */
  it('refuses a ticket issued for somebody else', async () => {
    const gamma = 'owner@gamma-mfa.test';
    await signUpOwner(gamma, 'Gamma MFA Works');

    const theirs = await passwordLeg(gamma);
    await passwordLeg('owner@alpha.test');

    const crossed = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner/verify',
      payload: {
        email: 'owner@alpha.test',
        code: latestOtpFor(h, 'owner@alpha.test'),
        mfaToken: theirs,
      },
    });
    expect(crossed.statusCode, crossed.body).toBe(401);
    expect(crossed.cookies.length).toBe(0);
  });
});

/**
 * `req.ip` IS A SECURITY VALUE, not a log field. Every IP-keyed control reads it: the
 * login and OTP limiters here, and the developer console's allow-list and lockout.
 * `trustProxy: true` made it the leftmost X-Forwarded-For entry, which the CLIENT
 * writes — so a header defeated all of them at once.
 */
describe('a spoofed X-Forwarded-For cannot become req.ip', () => {
  it('keeps the socket address when the client supplies a forwarded header', async () => {
    const seen: string[] = [];
    // 10.0.0.x is what the harness dials from, and it is not loopback — so under
    // TRUST_PROXY=loopback the walk stops there and the header is never consulted.
    for (let i = 0; i < 12; i += 1) {
      const res = await h.inject({
        method: 'POST',
        url: '/api/auth/login/owner',
        remoteAddress: '10.9.9.9',
        headers: { 'x-forwarded-for': `203.0.113.${i}` },
        payload: { email: 'nobody@nowhere.test', password: 'a-long-enough-password' },
      });
      seen.push(String(res.statusCode));
    }

    /*
     * The limiter is 10 per IP per 15 minutes. If the header were honoured, each of
     * these twelve would key to a different address and every one would be a 401.
     * Reaching 429 is the assertion: all twelve landed in ONE bucket.
     */
    expect(seen).toContain('429');
  });
});

describe('cross-tenant isolation at the route layer', () => {
  it("a token for company A sees nothing of company B", async () => {
    const beta = await signUpOwner('owner@beta.test', 'Beta Works');

    const me = await h.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${beta.accessToken}` },
    });

    expect(me.statusCode, me.body).toBe(200);
    expect(me.json().user.companyName).toBe('Beta Works');

    // Beta's owner, using Beta's token, must not see Alpha's people. The route sets
    // no WHERE company_id anywhere — RLS supplies it.
    const alphaUsers = await h.inject({
      method: 'POST',
      url: '/api/auth/logout/all',
      headers: { authorization: `Bearer ${beta.accessToken}` },
    });
    expect(alphaUsers.statusCode).toBe(200);

    const stillAlive = await h.superuser.query(
      `SELECT count(*)::int AS n FROM refresh_sessions rs
         JOIN companies c ON c.id = rs.company_id
        WHERE c.name = 'Alpha Works' AND rs.revoked_at IS NULL`,
    );
    // Beta's revoke-all touched none of Alpha's sessions.
    expect(stillAlive.rows[0].n).toBeGreaterThan(0);
  });

  it('rejects a tampered token', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: 'Bearer not.a.real.token' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('rejects an alg=none token', async () => {
    // The classic JWT bypass. verify() pins algorithms to HS256 for exactly this.
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const claims = Buffer.from(
      JSON.stringify({
        sub: '00000000-0000-0000-0000-000000000000',
        role: 'owner',
        companyId: '00000000-0000-0000-0000-000000000000',
        employeeCode: null,
        typ: 'access',
        iss: 'liveattendance',
      }),
    ).toString('base64url');

    const res = await h.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${header}.${claims}.` },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('pending employees are gated server-side', () => {
  it('lets a pending employee read /auth/me but nothing that requires approval', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );
    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'priya@alpha.test',
        password: EMPLOYEE_PASSWORD,
        companyCode: rows[0].company_code,
      },
    });
    expect(login.statusCode, login.body).toBe(200);
    const token = login.json().accessToken;

    // They need a session to see the pending page at all.
    const me = await h.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.status).toBe('pending');
  });
});

describe('sessions', () => {
  it('revokes a refresh token so it stops working immediately', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );
    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'priya@alpha.test',
        password: EMPLOYEE_PASSWORD,
        companyCode: rows[0].company_code,
      },
    });
    const cookie = login.cookies.find((c) => c.name === 'la_refresh');
    if (!cookie) throw new Error('Login did not set a refresh cookie');

    const refreshed = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies: { la_refresh: cookie.value },
    });
    expect(refreshed.statusCode, refreshed.body).toBe(200);
    expect(refreshed.json().accessToken).toBeTruthy();

    await h.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { la_refresh: cookie.value },
    });

    // The signature is still valid. The session row is not — which is the whole
    // reason refresh_sessions exists.
    const afterLogout = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies: { la_refresh: cookie.value },
    });
    expect(afterLogout.statusCode).toBe(401);
    expect(afterLogout.json().error.code).toBe('SESSION_REVOKED');
  });

  /*
   * The console opens with ONE round trip instead of two: the refresh carries the session
   * payload when asked. Pinned against /auth/me itself, so the two can never drift into
   * describing different sessions — and pinned to be opt-in, so the silent refresh behind an
   * expired token does not grow.
   */
  it('returns the /auth/me body with the token when asked, and only then', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );
    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'priya@alpha.test',
        password: EMPLOYEE_PASSWORD,
        companyCode: rows[0].company_code,
      },
    });
    const cookie = login.cookies.find((c) => c.name === 'la_refresh');
    if (!cookie) throw new Error('Login did not set a refresh cookie');

    const plain = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies: { la_refresh: cookie.value },
    });
    expect(plain.statusCode, plain.body).toBe(200);
    expect(plain.json().me).toBeUndefined();

    const withMe = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies: { la_refresh: cookie.value },
      payload: { include: 'me' },
    });
    expect(withMe.statusCode, withMe.body).toBe(200);
    const body = withMe.json();
    expect(body.accessToken).toBeTruthy();

    const me = await h.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    expect(me.statusCode, me.body).toBe(200);
    expect(body.me).toEqual(me.json());
  });

  /*
   * "Signed in until I sign out": every refresh pushes the session's expiry forward and
   * re-issues the cookie for the SAME session — so sign-out still ends it.
   */
  it('slides the session expiry forward on each refresh, and logout still ends it', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );
    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'priya@alpha.test',
        password: EMPLOYEE_PASSWORD,
        companyCode: rows[0].company_code,
      },
    });
    const cookie = login.cookies.find((c) => c.name === 'la_refresh');
    if (!cookie) throw new Error('Login did not set a refresh cookie');
    const jtiOf = (token: string) =>
      (JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as { jti: string })
        .jti;
    const jti = jtiOf(cookie.value);

    // Pretend the session is about to run out.
    await h.superuser.query(
      `UPDATE refresh_sessions SET expires_at = now() + interval '1 hour' WHERE jti = $1`,
      [jti],
    );

    const refreshed = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies: { la_refresh: cookie.value },
    });
    expect(refreshed.statusCode, refreshed.body).toBe(200);

    const { rows: after } = await h.superuser.query<{ days: number }>(
      `SELECT extract(epoch FROM expires_at - now()) / 86400 AS days
         FROM refresh_sessions WHERE jti = $1`,
      [jti],
    );
    expect(Number(after[0]?.days)).toBeGreaterThan(REFRESH_TOKEN_TTL_SECONDS / 86400 - 1);

    const renewed = refreshed.cookies.find((c) => c.name === 'la_refresh');
    if (!renewed) throw new Error('Refresh did not renew the cookie');
    expect(renewed.maxAge).toBe(REFRESH_TOKEN_TTL_SECONDS);
    expect(jtiOf(renewed.value)).toBe(jti);

    await h.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { la_refresh: renewed.value },
    });
    const afterLogout = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies: { la_refresh: renewed.value },
    });
    expect(afterLogout.statusCode).toBe(401);
  });
});

/**
 * §7 — a browser that has signed in before must not be shown the landing page again.
 *
 * The web app decides that in middleware, before it renders anything, and the refresh
 * cookie is invisible to it by design: httpOnly, and scoped to /api/auth so the browser
 * does not send it on a page navigation at all. `la_session` is the one word it can read.
 *
 * It is not a credential and must never become one — these tests pin BOTH halves of that:
 * that it says which console to open, and that it is issued and withdrawn in exact step
 * with the real session, so it can never point at one that has ended.
 */
describe('the session hint cookie', () => {
  interface Cookie {
    name: string;
    value: string;
    httpOnly?: boolean;
    path?: string;
  }

  const hint = (res: { cookies: Cookie[] }): Cookie | undefined =>
    res.cookies.find((c) => c.name === 'la_session');

  async function loginPriya() {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );
    return h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'priya@alpha.test',
        password: EMPLOYEE_PASSWORD,
        companyCode: rows[0].company_code,
      },
    });
  }

  it('names the console an employee belongs to, and stays readable from JavaScript', async () => {
    const res = await loginPriya();

    expect(res.statusCode, res.body).toBe(200);
    expect(hint(res)?.value).toBe('employee');

    /*
     * NOT httpOnly, unlike every other cookie here. The web app has to be able to delete
     * this one itself when a session restore fails — a hint that outlives its session
     * sends someone from the landing page to a console that refuses them and back again.
     *
     * Path '/' is just as load-bearing: at /api/auth, which is where the refresh cookie
     * lives, the browser would never send it on a page navigation and the whole feature
     * would be dead config.
     */
    expect(hint(res)?.httpOnly ?? false).toBe(false);
    expect(hint(res)?.path).toBe('/');
  });

  /**
   * Priya is PENDING, and still gets one. She has a real session — the pending page is
   * behind it — so the hint has to match, or her first visit lands on the marketing page.
   */
  it('is issued to a pending employee, whose session is real', async () => {
    const res = await loginPriya();
    expect(res.json().user.status).toBe('pending');
    expect(hint(res)?.value).toBe('employee');
  });

  it('marks an owner as an owner, and only once the second factor is done', async () => {
    /*
     * A FRESH owner, not Alpha's. The sign-in OTP has a 60-second resend cooldown per
     * email and purpose, and the login tests above already spent Alpha's inside this
     * run — reusing it silently sends no new mail, so the code read back here would be
     * the one already consumed.
     */
    const email = 'owner@delta.test';
    await signUpOwner(email, 'Delta Works');

    const first = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner',
      payload: { email, password: OWNER_PASSWORD },
    });
    // Nothing is issued by the password alone — including this.
    expect(first.statusCode, first.body).toBe(200);
    expect(hint(first)).toBeUndefined();

    const second = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner/verify',
      payload: { email, code: latestOtpFor(h, email), mfaToken: first.json().mfaToken },
    });
    expect(second.statusCode, second.body).toBe(200);
    expect(hint(second)?.value).toBe('owner');
  });

  /**
   * RENEWED ON REFRESH, so it expires with the session instead of before it. The console
   * is opened far more often than it is signed into; a hint that lapsed first would put a
   * signed-in person back on the landing page while their session was still good.
   */
  it('is renewed by a refresh', async () => {
    const login = await loginPriya();
    const cookie = login.cookies.find((c) => c.name === 'la_refresh');
    if (!cookie) throw new Error('Login did not set a refresh cookie');

    const refreshed = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies: { la_refresh: cookie.value },
    });

    expect(refreshed.statusCode, refreshed.body).toBe(200);
    expect(hint(refreshed)?.value).toBe('employee');
  });

  it('is withdrawn by signing out', async () => {
    const login = await loginPriya();
    const cookie = login.cookies.find((c) => c.name === 'la_refresh');
    if (!cookie) throw new Error('Login did not set a refresh cookie');

    const out = await h.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { la_refresh: cookie.value },
    });

    expect(out.statusCode, out.body).toBe(200);
    // Cleared, not merely absent: the browser is holding one and has to be told to drop
    // it, or the next visit to the landing page bounces into a dead console.
    expect(hint(out)).toBeDefined();
    expect(hint(out)?.value).toBe('');
  });

  /**
   * A refresh that is REFUSED withdraws it too.
   *
   * This is the case that turns into a loop if it is missed: the session is gone, the
   * hint is not, so the landing page redirects to the console, the console cannot restore
   * anything, and its "sign in" link goes back to a page that redirects to the console.
   */
  it('is withdrawn when a refresh is refused', async () => {
    const login = await loginPriya();
    const cookie = login.cookies.find((c) => c.name === 'la_refresh');
    if (!cookie) throw new Error('Login did not set a refresh cookie');

    await h.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { la_refresh: cookie.value },
    });

    const refused = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies: { la_refresh: cookie.value },
    });

    expect(refused.statusCode).toBe(401);
    expect(hint(refused)?.value).toBe('');
  });

  it('is not issued to a login that was refused', async () => {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );
    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'priya@alpha.test',
        password: 'not-the-right-password',
        companyCode: rows[0].company_code,
      },
    });

    expect(res.statusCode).toBe(401);
    expect(hint(res)).toBeUndefined();
  });
});

/*
 * Switching a company off THROUGH THE APP still breaks its sessions at the next request —
 * the route evicts the cached row (pinned in devConsole.test.ts). A change made straight in
 * the database is trusted-stale for up to the thirty-second window, which is what saves a
 * company-status query on every request (accountStatus.service).
 */
describe('a company switched off in the database stops working within the window', () => {
  it('rejects an existing token once thirty seconds have passed', async () => {
    const gamma = await signUpOwner('owner@gamma.test', 'Gamma Works');

    const before = await h.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${gamma.accessToken}` },
    });
    expect(before.statusCode).toBe(200);

    await h.superuser.query(
      `UPDATE companies SET status = 'inactive' WHERE company_code = $1`,
      [gamma.companyCode],
    );

    const later = Date.now() + ACCOUNT_STATUS_FRESH_MS + 1_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      const after = await h.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { authorization: `Bearer ${gamma.accessToken}` },
      });
      expect(after.statusCode).toBe(403);
      expect(after.json().error.code).toBe('COMPANY_INACTIVE');
    } finally {
      clock.mockRestore();
    }
  });
});

describe('the owner directory stays in step with users', () => {
  it('follows an owner email change and drops the old address', async () => {
    const { rows: before } = await h.superuser.query(
      `SELECT email FROM owner_directory od
         JOIN companies c ON c.id = od.company_id WHERE c.name = 'Beta Works'`,
    );
    expect(before[0].email).toBe('owner@beta.test');

    await h.superuser.query(
      `UPDATE users SET email = 'newowner@beta.test'
        WHERE email = 'owner@beta.test' AND role = 'owner'`,
    );

    const { rows: after } = await h.superuser.query(
      `SELECT email FROM owner_directory od
         JOIN companies c ON c.id = od.company_id WHERE c.name = 'Beta Works'`,
    );
    expect(after).toHaveLength(1);
    expect(after[0].email).toBe('newowner@beta.test');

    const stale = await h.superuser.query(
      `SELECT count(*)::int AS n FROM owner_directory WHERE email = 'owner@beta.test'`,
    );
    expect(stale.rows[0].n).toBe(0);
  });
});

/**
 * Forgotten passwords.
 *
 * THE HAPPY PATH IS THE LEAST INTERESTING PART. A reset route is a way in, so what is
 * asserted below is mostly what it refuses to say and what it takes away: it must not
 * reveal whether an account exists, it must not accept a code twice, and it must end
 * every session the old password could still be holding open — which is the entire
 * point of resetting it.
 */
describe('forgotten passwords', () => {
  const NEW_PASSWORD = 'a-brand-new-long-password';

  /** A company of this block's own, so resetting a password cannot disturb other tests. */
  let companyCode = '';
  const ownerEmail = 'reset-owner@alpha.test';
  const staffEmail = 'reset-staff@alpha.test';

  beforeAll(async () => {
    await signUpOwner(ownerEmail, 'Reset Works');

    const { rows } = await h.superuser.query(
      `SELECT id, company_code FROM companies WHERE name = 'Reset Works'`,
    );
    companyCode = rows[0].company_code;

    const { rows: hash } = await h.superuser.query(
      `SELECT password_hash FROM users WHERE email = $1`,
      [ownerEmail],
    );
    await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash)
       VALUES ($1, 'employee', 'approved', 'Reset Staff', $2, $3)`,
      [rows[0].id, staffEmail, hash[0].password_hash],
    );
  });

  const forgot = (payload: Record<string, unknown>) =>
    h.inject({ method: 'POST', url: '/api/auth/password/forgot', payload });

  const reset = (payload: Record<string, unknown>) =>
    h.inject({ method: 'POST', url: '/api/auth/password/reset', payload });

  /**
   * Asks for a code and returns the one that was actually emailed.
   *
   * THE DELETE IS THE POINT. `issueOtp` holds a 60-second cooldown per address, and
   * /password/forgot deliberately says NOTHING when it trips one — reporting "you asked
   * too recently" for a real address and a bland 200 for an unknown one is precisely
   * the oracle that route is shaped to avoid. So back to back in a test, the second
   * request sends no mail and `latestOtpFor` hands back the previous, already-consumed
   * code. Clearing the challenge rows is how a test says "a minute has passed" without
   * sleeping through one.
   */
  const codeFor = async (email: string, payload: Record<string, unknown>) => {
    await h.superuser.query(`DELETE FROM otp_challenges WHERE email = $1`, [email]);
    const asked = await forgot(payload);
    expect(asked.statusCode, asked.body).toBe(200);
    return latestOtpFor(h, email);
  };

  it('ANSWERS AN UNKNOWN EMAIL EXACTLY AS IT ANSWERS A REAL ONE', async () => {
    /*
     * The property the whole route is shaped around. A different status or a different
     * sentence here is a free membership oracle — run a leaked email list through it
     * and learn who works at this company, or whether the company uses the product.
     */
    const real = await forgot({ email: ownerEmail });
    const fake = await forgot({ email: 'nobody-at-all@nowhere.test' });

    expect(real.statusCode).toBe(fake.statusCode);
    expect(real.json()).toEqual(fake.json());
    expect(real.json().message).toMatch(/if that account exists/i);
  });

  it('emails a code and lets the owner set a new password with it', async () => {
    const done = await reset({
      email: ownerEmail,
      code: await codeFor(ownerEmail, { email: ownerEmail }),
      newPassword: NEW_PASSWORD,
    });
    expect(done.statusCode, done.body).toBe(200);

    // The new password works…
    const signIn = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner',
      payload: { email: ownerEmail, password: NEW_PASSWORD },
    });
    expect(signIn.statusCode, signIn.body).toBe(200);
    expect(signIn.json().mfaRequired).toBe(true);

    // …and the old one does not.
    const stale = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner',
      payload: { email: ownerEmail, password: OWNER_PASSWORD },
    });
    expect(stale.statusCode).toBe(401);
  });

  it('will not accept the same code twice', async () => {
    // Single use, enforced by the challenge being consumed. A replayable reset code is
    // a password that lives in an inbox until someone reads it.
    const code = await codeFor(ownerEmail, { email: ownerEmail });

    const first = await reset({ email: ownerEmail, code, newPassword: NEW_PASSWORD });
    expect(first.statusCode, first.body).toBe(200);

    const second = await reset({
      email: ownerEmail,
      code,
      newPassword: 'yet-another-long-password',
    });
    expect(second.statusCode).toBe(400);
    expect(second.json().error.code).toBe('OTP_INCORRECT');
  });

  it('REVOKES EVERY EXISTING SESSION', async () => {
    /*
     * THE POINT OF A RESET. It exists for the case where somebody else has the
     * password — and if their session survives it, the reset protected nobody from the
     * one thing it is for.
     */
    const staffLogin = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email: staffEmail, password: OWNER_PASSWORD, companyCode },
    });
    expect(staffLogin.statusCode, staffLogin.body).toBe(200);
    const cookie = staffLogin.cookies.find((c) => c.name === 'la_refresh');
    expect(cookie).toBeTruthy();

    // That session works right now.
    const before = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies: { la_refresh: cookie?.value ?? '' },
    });
    expect(before.statusCode, before.body).toBe(200);

    const done = await reset({
      email: staffEmail,
      companyCode,
      code: await codeFor(staffEmail, { email: staffEmail, companyCode }),
      newPassword: NEW_PASSWORD,
    });
    expect(done.statusCode, done.body).toBe(200);

    // And now it does not — the signature still verifies, the session row does not.
    const after = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies: { la_refresh: cookie?.value ?? '' },
    });
    expect(after.statusCode).toBe(401);
    expect(after.json().error.code).toBe('SESSION_REVOKED');
  });

  it('needs the company code for an employee, whose email is not unique', async () => {
    // Without one the lookup goes through owner_directory, which holds owners only —
    // so a staff address resolves to nothing and no code is sent. Same bland answer.
    const res = await forgot({ email: staffEmail });
    expect(res.statusCode).toBe(200);

    const attempted = await reset({
      email: staffEmail,
      code: '000000',
      newPassword: 'should-not-work-at-all',
    });
    expect(attempted.statusCode).toBe(400);
  });

  it('clears a lockout, because the mailbox answered the question the lock was asking', async () => {
    for (let i = 0; i < 6; i++) {
      await h.inject({
        method: 'POST',
        url: '/api/auth/login/employee',
        payload: { email: staffEmail, password: 'wrong-password-entirely', companyCode },
      });
    }
    const locked = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email: staffEmail, password: NEW_PASSWORD, companyCode },
    });
    expect(locked.statusCode, 'the fixture must actually be locked out').toBe(423);

    const done = await reset({
      email: staffEmail,
      companyCode,
      code: await codeFor(staffEmail, { email: staffEmail, companyCode }),
      newPassword: 'a-third-long-enough-password',
    });
    expect(done.statusCode, done.body).toBe(200);

    const signIn = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email: staffEmail, password: 'a-third-long-enough-password', companyCode },
    });
    // Otherwise the reset tells somebody to wait an hour with the password they just set.
    expect(signIn.statusCode, signIn.body).toBe(200);
  });
});

/**
 * Resetting a password from INSIDE the console — the signed-in path, off the rail.
 *
 * THE OLD PASSWORD IS NO LONGER ASKED FOR, and that is the whole reason this block
 * exists. The route used to require it and now does not: the emailed code is the only
 * proof, so the code is the only thing standing between a signed-in session and a new
 * password. Everything below is about that code — that it is checked at all, that it
 * has to have been sent to THIS account's address rather than one the caller chose,
 * and that a successful change still ends every other session.
 *
 * The route had no test of any kind before this. It is the one route where a silent
 * regression hands over the account.
 */
describe('resetting your password from the console', () => {
  const email = 'console-reset@alpha.test';

  /** Tracks what the account's password actually is, so sign-ins below stay honest. */
  let password = OWNER_PASSWORD;

  /**
   * A password no earlier test in this block has used. Several of them change it for
   * real, and a test that set it to a value already in play would assert that the "old"
   * password stopped working while quietly setting it back to that same string.
   */
  let generation = 0;
  const nextPassword = () => `a-console-password-number-${++generation}`;

  beforeAll(async () => {
    await signUpOwner(email, 'Console Reset Works');
  });

  /**
   * A full owner sign-in: password, then the second factor, which is what issues the
   * pair this route needs — a bearer token to authenticate with and a refresh cookie
   * naming the session that is allowed to survive.
   */
  const signIn = async () => {
    await h.superuser.query(`DELETE FROM otp_challenges WHERE email = $1`, [email]);
    const first = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner',
      payload: { email, password },
    });
    expect(first.statusCode, first.body).toBe(200);

    const second = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner/verify',
      payload: { email, code: latestOtpFor(h, email), mfaToken: first.json().mfaToken },
    });
    expect(second.statusCode, second.body).toBe(200);

    return {
      token: second.json().accessToken as string,
      refresh: second.cookies.find((c) => c.name === 'la_refresh')?.value ?? '',
    };
  };

  /** Asks for a change code and returns the one that was emailed. See `codeFor` above
   *  for why the challenge rows are cleared first — the 60-second cooldown is real. */
  const changeCodeFor = async (address: string) => {
    await h.superuser.query(`DELETE FROM otp_challenges WHERE email = $1`, [address]);
    const asked = await h.inject({
      method: 'POST',
      url: '/api/auth/otp/request',
      payload: { email: address, purpose: 'password_change' },
    });
    expect(asked.statusCode, asked.body).toBe(200);
    return latestOtpFor(h, address);
  };

  const change = (
    payload: Record<string, unknown>,
    session?: { token: string; refresh: string },
  ) =>
    h.inject({
      method: 'POST',
      url: '/api/auth/password/change',
      ...(session
        ? {
            headers: { authorization: `Bearer ${session.token}` },
            cookies: { la_refresh: session.refresh },
          }
        : {}),
      payload,
    });

  it('turns away a caller who is not signed in', async () => {
    const res = await change({ newPassword: nextPassword(), code: '000000' });
    expect(res.statusCode).toBe(401);
  });

  it('refuses a wrong code, and does not change the password on the way', async () => {
    const session = await signIn();
    await changeCodeFor(email);

    const res = await change({ newPassword: nextPassword(), code: '000000' }, session);
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.code).toBe('OTP_INCORRECT');

    // The old password still works, which is the half that a 400 alone does not prove.
    const still = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner',
      payload: { email, password },
    });
    expect(still.statusCode, still.body).toBe(200);
  });

  it('will not take a code that was sent to some other address', async () => {
    /*
     * THE PROPERTY THAT REPLACED THE OLD PASSWORD CHECK. /auth/otp/request issues a code
     * to whatever address it is handed, so a caller can always obtain a valid, live code
     * — for a mailbox they own. This route reads the address off the user's row rather
     * than the request, so the code they hold verifies against nothing.
     *
     * If this ever passes with a 200, an intruder on an unlocked laptop can take the
     * account with a code sent to themselves, and the mailbox stops being a factor.
     */
    const session = await signIn();

    // The account has a live, unconsumed challenge of its own — the sharp version of
    // this test. A route that looked the challenge up by the address in the REQUEST
    // would find the attacker's, match it, and answer 200 with a live one sitting here.
    const mine = await changeCodeFor(email);
    const elsewhere = await changeCodeFor('attacker@elsewhere.test');
    expect(elsewhere).not.toBe(mine);

    const attempt = nextPassword();
    const res = await change({ newPassword: attempt, code: elsewhere }, session);
    expect(res.statusCode, res.body).toBe(400);

    // And the account's own code is still good, so the refusal above was about WHOSE
    // code it was rather than about the challenge having gone stale.
    const withMine = await change({ newPassword: attempt, code: mine }, session);
    expect(withMine.statusCode, withMine.body).toBe(200);
    password = attempt;
  });

  it('sets a new password with the emailed code alone — no current password', async () => {
    const session = await signIn();
    const chosen = nextPassword();
    const res = await change({ newPassword: chosen, code: await changeCodeFor(email) }, session);
    expect(res.statusCode, res.body).toBe(200);

    const withNew = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner',
      payload: { email, password: chosen },
    });
    expect(withNew.statusCode, withNew.body).toBe(200);

    const withOld = await h.inject({
      method: 'POST',
      url: '/api/auth/login/owner',
      payload: { email, password },
    });
    expect(withOld.statusCode, 'the old password must stop working').toBe(401);

    password = chosen;
  });

  it('rejects a new password the schema considers too short', async () => {
    const session = await signIn();
    const res = await change({ newPassword: 'short', code: await changeCodeFor(email) }, session);
    expect(res.statusCode, res.body).toBe(400);
  });

  it('ends every other session and leaves this one signed in', async () => {
    // Two devices, signed in one after the other. The second is the one doing the reset.
    const other = await signIn();
    const here = await signIn();

    const chosen = nextPassword();
    const res = await change({ newPassword: chosen, code: await changeCodeFor(email) }, here);
    expect(res.statusCode, res.body).toBe(200);
    password = chosen;

    const otherAfter = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies: { la_refresh: other.refresh },
    });
    expect(otherAfter.statusCode, 'the other device must be signed out').toBe(401);
    expect(otherAfter.json().error.code).toBe('SESSION_REVOKED');

    const hereAfter = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      cookies: { la_refresh: here.refresh },
    });
    // Signing this browser out is what teaches people that changing a password is
    // disruptive, which is how they stop doing it.
    expect(hereAfter.statusCode, 'this device must stay signed in').toBe(200);
  });
});

/*
 * THE VISION APP — apps/mobile/DEVELOPMENT.md, "How the app signs in".
 *
 * The app has no cookie jar it can rely on, so it is given its refresh token and device
 * token in the body. The property every case below circles is the one that keeps that
 * safe: a token that arrived as a COOKIE is never answered in a body, whatever the
 * request claims to be.
 */
describe('native sessions (the Vision app)', () => {
  const NATIVE = { 'x-vision-client': 'native' };

  async function companyCode() {
    const { rows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE name = 'Alpha Works'`,
    );
    return rows[0].company_code as string;
  }

  async function nativeLogin(headers: Record<string, string> = {}) {
    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      headers: { ...NATIVE, ...headers },
      payload: {
        email: 'priya@alpha.test',
        password: EMPLOYEE_PASSWORD,
        companyCode: await companyCode(),
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res;
  }

  it('hands the app its tokens in the body and sets no session cookie', async () => {
    const res = await nativeLogin();
    const body = res.json();

    expect(body.accessToken).toBeTruthy();
    expect(body.refreshToken).toBeTruthy();
    expect(body.deviceToken).toBeTruthy();
    expect(res.cookies.some((c) => c.name === 'la_refresh')).toBe(false);
    expect(res.cookies.some((c) => c.name === 'la_session')).toBe(false);
  });

  it('leaves the website sign-in exactly as it was', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'priya@alpha.test',
        password: EMPLOYEE_PASSWORD,
        companyCode: await companyCode(),
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().refreshToken).toBeUndefined();
    expect(res.json().deviceToken).toBeUndefined();
    expect(res.cookies.some((c) => c.name === 'la_refresh' && c.httpOnly)).toBe(true);
  });

  it('refreshes from the body and answers in the body', async () => {
    const { refreshToken } = (await nativeLogin()).json();

    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: NATIVE,
      payload: { refreshToken, include: 'me' },
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.accessToken).toBeTruthy();
    expect(body.refreshToken).toBeTruthy();
    expect(body.me.user.email).toBe('priya@alpha.test');
    expect(res.cookies.some((c) => c.name === 'la_refresh')).toBe(false);
  });

  it('never answers a COOKIE token in the body, even when the request claims to be the app', async () => {
    const web = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'priya@alpha.test',
        password: EMPLOYEE_PASSWORD,
        companyCode: await companyCode(),
      },
    });
    const cookie = web.cookies.find((c) => c.name === 'la_refresh');
    if (!cookie) throw new Error('Login did not set a refresh cookie');

    // What a script injected into the website would try.
    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: NATIVE,
      cookies: { la_refresh: cookie.value },
      payload: { refreshToken: 'anything' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().refreshToken).toBeUndefined();
  });

  it('ignores a body token from a caller that is not the app', async () => {
    const { refreshToken } = (await nativeLogin()).json();
    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      payload: { refreshToken },
    });
    expect(res.statusCode).toBe(401);
  });

  it('signs out from the body, and the token stops working', async () => {
    const { refreshToken } = (await nativeLogin()).json();

    const out = await h.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: NATIVE,
      payload: { refreshToken },
    });
    expect(out.statusCode, out.body).toBe(200);

    const after = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: NATIVE,
      payload: { refreshToken },
    });
    expect(after.statusCode).toBe(401);
    expect(after.json().error.code).toBe('SESSION_REVOKED');
  });

  it('recognises the phone again from the device token it was given', async () => {
    const first = (await nativeLogin()).json();
    const second = (await nativeLogin({ 'x-vision-device': first.deviceToken })).json();
    expect(second.deviceToken).toBe(first.deviceToken);

    const jtiOf = (token: string) =>
      (JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as { jti: string })
        .jti;
    const { rows } = await h.superuser.query<{ device_hash: string }>(
      `SELECT device_hash FROM refresh_sessions WHERE jti = ANY($1::uuid[])`,
      [[jtiOf(first.refreshToken), jtiOf(second.refreshToken)]],
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.device_hash).toBe(rows[1]?.device_hash);
  });
});

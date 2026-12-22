/**
 * Activate / deactivate / remove, and the two rules that made them possible:
 * one email per account across the whole system, and a sign-in that needs no company
 * code (migrations 0023 and 0024).
 *
 * WHAT IS ACTUALLY WORTH ASSERTING HERE, in rough order of how badly it fails if wrong:
 *
 *   1. Removal KEEPS the record. That is the entire promise of making deletion a
 *      status, and a cascade would take last month's payroll with it — silently, and
 *      correctly as far as any foreign key is concerned.
 *   2. Deactivating ends a live session NOW. Status is re-read on refresh, so a bug
 *      here does not fail loudly; it just leaves somebody able to punch for another
 *      fifteen minutes on a shift they no longer work.
 *   3. The email really is released, and really is reclaimed, and the reclaim really
 *      does fail when somebody else took it. All three, because a half-implemented
 *      release is worse than not releasing at all: the address looks free and is not.
 *   4. The owner cannot be removed. There is no way back into a console with no owner.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;
let companyId = '';
let companyCode = '';
let ownerId = '';
let ownerToken = '';
let passwordHash = '';

const PASSWORD = 'a-sufficiently-long-password';

/** Signs somebody in with email and password ALONE — no company code anywhere. */
async function signIn(email: string, password = PASSWORD) {
  return h.inject({
    method: 'POST',
    url: '/api/auth/login/employee',
    payload: { email, password },
  });
}

async function addApproved(name: string, email: string): Promise<string> {
  const { rows } = await h.superuser.query(
    `INSERT INTO users (company_id, role, status, name, email, password_hash)
     VALUES ($1, 'employee', 'pending', $2, $3, $4) RETURNING id`,
    [companyId, name, email, passwordHash],
  );
  const id = rows[0].id as string;

  const approved = await h.inject({
    method: 'POST',
    url: `/api/owner/employees/${id}/approve`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { joiningDate: '2026-01-01' },
  });
  expect(approved.statusCode, approved.body).toBe(200);
  return id;
}

function setStatus(id: string, status: string) {
  return h.inject({
    method: 'PATCH',
    url: `/api/owner/employees/${id}/status`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { status },
  });
}

function roster(includeRemoved = false) {
  return h.inject({
    method: 'GET',
    url: `/api/owner/employees${includeRemoved ? '?includeRemoved=true' : ''}`,
    headers: { authorization: `Bearer ${ownerToken}` },
  });
}

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Lifecycle Ltd',
      ownerName: 'Meera Iyer',
      email: 'owner@lifecycle.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@lifecycle.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@lifecycle.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@lifecycle.test'),
    },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });
  expect(complete.statusCode, complete.body).toBe(201);
  ownerToken = complete.json().accessToken;
  companyCode = complete.json().companyCode;

  const { rows } = await h.superuser.query(
    `SELECT id FROM companies WHERE name = 'Lifecycle Ltd'`,
  );
  companyId = rows[0].id;

  const { rows: owner } = await h.superuser.query(
    `SELECT id, password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
    [companyId],
  );
  ownerId = owner[0].id;
  passwordHash = owner[0].password_hash;
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

describe('signing in without a company code', () => {
  it('resolves the company from the email alone', async () => {
    await addApproved('Nikhil Rao', 'nikhil@lifecycle.test');

    const login = await signIn('nikhil@lifecycle.test');
    expect(login.statusCode, login.body).toBe(200);
    expect(login.json().user.companyCode).toBe(companyCode);
  });

  /**
   * A cached client still posting the old body must keep working — that is the whole
   * reason `companyCode` survived as an optional field rather than being deleted.
   */
  it('still accepts a company code from an old client', async () => {
    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email: 'nikhil@lifecycle.test', password: PASSWORD, companyCode },
    });
    expect(login.statusCode, login.body).toBe(200);
  });

  /**
   * AND STILL CHECKS IT. Ignoring the field would mean an old client naming the wrong
   * company is signed into the right one anyway — a silent disagreement between what
   * somebody typed and what happened.
   */
  it('refuses a company code that does not match the email', async () => {
    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'nikhil@lifecycle.test',
        password: PASSWORD,
        companyCode: 'ZZZZ-ZZZZ-ZZZZ',
      },
    });
    expect(login.statusCode).toBe(401);
    // Same answer as a wrong password: the form must not report which codes are real.
    expect(login.json().error.code).toBe('INVALID_CREDENTIALS');
  });

  it('lets an employee reset their password without one', async () => {
    const forgot = await h.inject({
      method: 'POST',
      url: '/api/auth/password/forgot',
      payload: { email: 'nikhil@lifecycle.test' },
    });
    expect(forgot.statusCode, forgot.body).toBe(200);

    const reset = await h.inject({
      method: 'POST',
      url: '/api/auth/password/reset',
      payload: {
        email: 'nikhil@lifecycle.test',
        code: latestOtpFor(h, 'nikhil@lifecycle.test'),
        newPassword: 'another-sufficiently-long-password',
      },
    });
    expect(reset.statusCode, reset.body).toBe(200);
    // Which sign-in page to send them to, now that the code no longer says.
    expect(reset.json().role).toBe('employee');

    const login = await signIn('nikhil@lifecycle.test', 'another-sufficiently-long-password');
    expect(login.statusCode, login.body).toBe(200);
  });
});

describe('one email, one account', () => {
  it('refuses a second account with an address already in use, in any company', async () => {
    // A second company, so this is the cross-tenant case rather than the old
    // UNIQUE (company_id, email) one that has always been refused.
    const details = await h.inject({
      method: 'POST',
      url: '/api/onboarding/owner/details',
      payload: {
        companyName: 'Rival Ltd',
        ownerName: 'Sanjay Bose',
        email: 'nikhil@lifecycle.test',
        password: PASSWORD,
        confirmPassword: PASSWORD,
      },
    });
    expect(details.statusCode, details.body).toBe(409);
    expect(details.json().error.code).toBe('EMAIL_IN_USE');
  });

  it('refuses it at the database even when the route is bypassed', async () => {
    await expect(
      h.superuser.query(
        `INSERT INTO users (company_id, role, status, name, email, password_hash)
         VALUES ($1, 'employee', 'pending', 'Impostor', 'nikhil@lifecycle.test', $2)`,
        [companyId, passwordHash],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });
});

describe('deactivating', () => {
  let id = '';

  beforeAll(async () => {
    id = await addApproved('Farida Khan', 'farida@lifecycle.test');
  });

  it('ends a session that is already open', async () => {
    const login = await signIn('farida@lifecycle.test');
    expect(login.statusCode, login.body).toBe(200);
    const cookie = String(login.headers['set-cookie']).split(';')[0];

    const before = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie },
    });
    expect(before.statusCode, before.body).toBe(200);

    const off = await setStatus(id, 'inactive');
    expect(off.statusCode, off.body).toBe(200);

    /*
     * The refresh token itself is still perfectly valid and unexpired. What must stop
     * it is the revoked session row — which is why this is asserted through the real
     * cookie rather than by re-reading the user's status.
     */
    const after = await h.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      headers: { cookie },
    });
    expect(after.statusCode).toBe(401);
  });

  it('refuses a fresh sign-in', async () => {
    const login = await signIn('farida@lifecycle.test');
    expect(login.statusCode).toBe(403);
    expect(login.json().error.code).toBe('ACCOUNT_NOT_ACTIVE');
  });

  it('keeps them on the roster, marked', async () => {
    const list = await roster();
    const row = list.json().employees.find((e: { id: string }) => e.id === id);
    expect(row.status).toBe('inactive');
    expect(row.deactivatedAt).not.toBeNull();
  });

  it('lets them back in when reactivated', async () => {
    const on = await setStatus(id, 'approved');
    expect(on.statusCode, on.body).toBe(200);

    const login = await signIn('farida@lifecycle.test');
    expect(login.statusCode, login.body).toBe(200);
  });

  /** Two taps on a slow connection are one decision, not an error to read and dismiss. */
  it('is idempotent', async () => {
    const again = await setStatus(id, 'approved');
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().changed).toBe(false);
  });
});

describe('removing', () => {
  let id = '';
  let attendanceId = '';

  beforeAll(async () => {
    id = await addApproved('Gopal Verma', 'gopal@lifecycle.test');

    // A day of history to lose. This is the thing a real DELETE would have taken.
    const { rows } = await h.superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, live_status,
                               worked_minutes, rules_snapshot)
       VALUES ($1, $2, '2026-02-02', 'present', 'checked_out', 480, '{}'::jsonb)
       RETURNING id`,
      [companyId, id],
    );
    attendanceId = rows[0].id;
  });

  it('keeps the record, the attendance and the payslip workings', async () => {
    const removed = await setStatus(id, 'deleted');
    expect(removed.statusCode, removed.body).toBe(200);

    const { rows: user } = await h.superuser.query(
      `SELECT status, deleted_email, deleted_at FROM users WHERE id = $1`,
      [id],
    );
    expect(user).toHaveLength(1);
    expect(user[0].status).toBe('deleted');
    expect(String(user[0].deleted_email)).toBe('gopal@lifecycle.test');
    expect(user[0].deleted_at).not.toBeNull();

    const { rows: day } = await h.superuser.query(
      `SELECT id FROM attendance WHERE id = $1`,
      [attendanceId],
    );
    expect(day, 'the attendance row must survive removal').toHaveLength(1);

    // And the workings stay reachable, which is what keeping them is for.
    const salary = await h.inject({
      method: 'GET',
      url: `/api/owner/salary/${id}?period=2026-02`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(salary.statusCode, salary.body).toBe(200);
  });

  it('cannot sign in, and the address stops resolving at all', async () => {
    const login = await signIn('gopal@lifecycle.test');
    // Not 403. The directory row is gone, so this is indistinguishable from an email
    // that never had an account — which is the correct answer to give a stranger.
    expect(login.statusCode).toBe(401);
  });

  it('is off the roster until asked for', async () => {
    const hidden = await roster();
    expect(hidden.json().employees.some((e: { id: string }) => e.id === id)).toBe(false);

    const shown = await roster(true);
    const row = shown.json().employees.find((e: { id: string }) => e.id === id);
    expect(row.status).toBe('deleted');
    // The real address, not the tombstone the email column now holds.
    expect(row.email).toBe('gopal@lifecycle.test');
  });

  it('releases the email for a new account', async () => {
    const { rows } = await h.superuser.query(
      `SELECT 1 FROM user_directory WHERE email = 'gopal@lifecycle.test'`,
    );
    expect(rows).toHaveLength(0);

    const reused = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash)
       VALUES ($1, 'employee', 'pending', 'Gopal Verma (new)', 'gopal@lifecycle.test', $2)
       RETURNING id`,
      [companyId, passwordHash],
    );
    expect(reused.rows).toHaveLength(1);
  });

  /**
   * The one part of removal a restore cannot undo, and the reason the confirmation
   * dialog spells it out before the button is pressed.
   */
  it('refuses to restore when the released address has been taken', async () => {
    const restore = await setStatus(id, 'approved');
    expect(restore.statusCode).toBe(409);
    expect(restore.json().error.code).toBe('EMAIL_IN_USE');

    // And refusing left the record where it was rather than half-restoring it.
    const { rows } = await h.superuser.query(`SELECT status FROM users WHERE id = $1`, [id]);
    expect(rows[0].status).toBe('deleted');
  });

  it('restores and reclaims the address once it is free again', async () => {
    await h.superuser.query(
      `DELETE FROM users WHERE company_id = $1 AND name = 'Gopal Verma (new)'`,
      [companyId],
    );

    const restore = await setStatus(id, 'approved');
    expect(restore.statusCode, restore.body).toBe(200);

    const { rows } = await h.superuser.query(
      `SELECT status, email, deleted_email, deleted_at FROM users WHERE id = $1`,
      [id],
    );
    expect(rows[0].status).toBe('approved');
    expect(String(rows[0].email)).toBe('gopal@lifecycle.test');
    expect(rows[0].deleted_email).toBeNull();
    expect(rows[0].deleted_at).toBeNull();

    const login = await signIn('gopal@lifecycle.test');
    expect(login.statusCode, login.body).toBe(200);
  });
});

/**
 * THE QUIETEST WAY THIS FEATURE COULD HAVE GONE WRONG.
 *
 * Every payroll query read `status = 'approved'`, which was correct while nothing could
 * move somebody off that status mid-month. Add a deactivate button and it becomes: the
 * person who worked nineteen days and was let go on the 20th is dropped from the run the
 * instant the button is pressed, and the month-end snapshot never pays them. No error,
 * no empty row — they are simply not in the list, and the shortfall is discovered when
 * they ask about it.
 */
describe('a leaver still gets their last month', () => {
  it('includes somebody deactivated mid-period in the payroll register', async () => {
    const id = await addApproved('Latha Pillai', 'latha@lifecycle.test');

    await h.superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, live_status,
                               worked_minutes, rules_snapshot)
       VALUES ($1, $2, '2026-03-10', 'present', 'checked_out', 480, '{}'::jsonb)`,
      [companyId, id],
    );

    const off = await setStatus(id, 'inactive');
    expect(off.statusCode, off.body).toBe(200);

    const register = await h.inject({
      method: 'GET',
      url: '/api/owner/salary?period=2026-03',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(register.statusCode, register.body).toBe(200);
    expect(
      register.json().employees.some((e: { id: string }) => e.id === id),
      'a person deactivated during March must still appear in the March register',
    ).toBe(true);
  });

  it('leaves them out of a period that ended before they were here', async () => {
    const id = await addApproved('Old Leaver', 'old-leaver@lifecycle.test');
    await setStatus(id, 'deleted');

    // Removed today, so a register for a month long after that must not list them.
    const register = await h.inject({
      method: 'GET',
      url: '/api/owner/salary?period=2099-01',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(register.statusCode, register.body).toBe(200);
    expect(register.json().employees.some((e: { id: string }) => e.id === id)).toBe(false);
  });
});

/**
 * The joining date is defaulted at approval and bounds two things afterwards — where
 * markAbsent starts writing absences and where payroll starts paying week offs — so an
 * owner must be able to put it right, and the record of having done so must survive.
 */
describe('correcting the joining date', () => {
  let id = '';

  beforeAll(async () => {
    id = await addApproved('Late Entry', 'late@lifecycle.test');
  });

  function setJoiningDate(target: string, joiningDate: unknown) {
    return h.inject({
      method: 'PATCH',
      url: `/api/owner/employees/${target}/joining-date`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { joiningDate },
    });
  }

  it('moves the date, and the roster shows the new one', async () => {
    const res = await setJoiningDate(id, '2025-12-15');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ ok: true, joiningDate: '2025-12-15' });

    const list = await roster();
    const row = list.json().employees.find((e: { id: string }) => e.id === id);
    expect(row.joiningDate).toBe('2025-12-15');
  });

  it('records what it was and what it became', async () => {
    const { rows } = await h.superuser.query(
      `SELECT before, after FROM audit_log
        WHERE entity_id = $1 AND action = 'employee.joining_date'
        ORDER BY at DESC LIMIT 1`,
      [id],
    );
    expect(rows[0].before).toEqual({ joiningDate: '2026-01-01' });
    expect(rows[0].after).toEqual({ joiningDate: '2025-12-15' });
  });

  it('refuses anything that is not a calendar day', async () => {
    expect((await setJoiningDate(id, '2026-02-30')).statusCode).toBe(400);
    expect((await setJoiningDate(id, '15/12/2025')).statusCode).toBe(400);
  });

  /** NULL would switch off absences and week-off pay for the person; see the schema. */
  it('will not clear it', async () => {
    expect((await setJoiningDate(id, null)).statusCode).toBe(400);
    expect((await setJoiningDate(id, undefined)).statusCode).toBe(400);
  });

  it('will not set one on a pending join request', async () => {
    const { rows } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash)
       VALUES ($1, 'employee', 'pending', 'Not Yet In', 'notyet@lifecycle.test', $2)
       RETURNING id`,
      [companyId, passwordHash],
    );
    const res = await setJoiningDate(rows[0].id, '2026-01-01');
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('EMPLOYEE_NOT_FOUND');
  });
});

/**
 * The owner lifting a wrong-password lock — the "it says my account is locked" call.
 * What matters: the lock really ends (the right password works at once), the password
 * itself is untouched, the roster said it was locked beforehand, and it leaves a trail.
 */
describe('unlocking a wrong-password lock', () => {
  let id = '';
  const email = 'locked@lifecycle.test';

  beforeAll(async () => {
    id = await addApproved('Locked Out', email);
  });

  function unlock(target: string) {
    return h.inject({
      method: 'POST',
      url: `/api/owner/employees/${target}/unlock`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
  }

  it('shows the lock on the roster, then lets the right password in at once', async () => {
    for (let i = 0; i < 6; i++) await signIn(email, 'not-the-right-password');
    expect((await signIn(email)).statusCode).toBe(423);

    const before = (await roster()).json().employees.find((e: { id: string }) => e.id === id);
    expect(before.lockedUntil).not.toBeNull();

    const res = await unlock(id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, unlocked: true });

    // The same password as before — unlocking does not change it.
    expect((await signIn(email)).statusCode).toBe(200);

    const after = (await roster()).json().employees.find((e: { id: string }) => e.id === id);
    expect(after.lockedUntil).toBeNull();
  });

  it('resets the failure count, so one more mistype does not re-lock it', async () => {
    const { rows } = await h.superuser.query(
      `SELECT failed_logins, locked_until FROM users WHERE id = $1`,
      [id],
    );
    expect(rows[0]).toEqual({ failed_logins: 0, locked_until: null });
  });

  it('records who unlocked it and what the lock was', async () => {
    const { rows } = await h.superuser.query(
      `SELECT actor_id, before, after FROM audit_log
        WHERE entity_id = $1 AND action = 'employee.unlock'
        ORDER BY at DESC LIMIT 1`,
      [id],
    );
    expect(rows[0].actor_id).toBe(ownerId);
    expect(rows[0].before.failedLogins).toBeGreaterThanOrEqual(5);
    expect(rows[0].before.lockedUntil).not.toBeNull();
    expect(rows[0].after).toEqual({ failedLogins: 0, lockedUntil: null });
  });

  it('says so, and writes nothing, when there was no lock', async () => {
    const res = await unlock(id);
    expect(res.statusCode).toBe(200);
    expect(res.json().unlocked).toBe(false);
    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1 AND action = 'employee.unlock'`,
      [id],
    );
    expect(rows[0].n).toBe(1);
  });

  it('will not touch the owner, or another company', async () => {
    expect((await unlock(ownerId)).statusCode).toBe(404);
    expect((await unlock('00000000-0000-0000-0000-000000000000')).statusCode).toBe(404);
  });
});

describe('what it will not do', () => {
  it('will not remove the owner', async () => {
    const res = await setStatus(ownerId, 'deleted');
    expect(res.statusCode).toBe(409);
  });

  it('will not let an owner change their own account', async () => {
    const res = await setStatus(ownerId, 'inactive');
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('CANNOT_CHANGE_SELF');
  });

  it('will not decide a pending join request', async () => {
    const { rows } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash)
       VALUES ($1, 'employee', 'pending', 'Still Waiting', 'waiting@lifecycle.test', $2)
       RETURNING id`,
      [companyId, passwordHash],
    );
    const res = await setStatus(rows[0].id, 'approved');
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('EMPLOYEE_NOT_CHANGEABLE');
  });

  /** RLS scopes the read, so another company's employee is simply not there. */
  it('will not reach into another company', async () => {
    const res = await setStatus('00000000-0000-0000-0000-000000000000', 'inactive');
    expect(res.statusCode).toBe(409);
  });
});

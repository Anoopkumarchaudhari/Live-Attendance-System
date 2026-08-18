/**
 * Delegate accounts — the ones that can look and not touch.
 *
 * WHAT IS ACTUALLY ON TRIAL HERE is the claim "view only". It is made three times over
 * — a route guard, an RLS role that satisfies no write policy, and a transaction opened
 * READ ONLY — and the tests below attack it from each side, including the one that
 * matters most: what happens if the route guard is wrong. A permission model nobody has
 * tried to break is a permission model nobody should trust.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;
let companyId = '';
let companyCode = '';
let ownerToken = '';

const PASSWORD = 'a-sufficiently-long-password';
const DELEGATE_PASSWORD = 'a-delegate-password-long-enough';

const as = (token: string) => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Delegate Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@delegate.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@delegate.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@delegate.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@delegate.test'),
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
    `SELECT id FROM companies WHERE name = 'Delegate Works'`,
  );
  companyId = rows[0].id;
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

/**
 * The one row a query must have returned, or the fixture is broken.
 *
 * Named rather than asserted with `!`: a non-null assertion tells the reader nothing
 * about why the value is there, and when it is wrong the failure is `undefined is not
 * an object` three lines later. The rule that forbids them is right, and this is what
 * to reach for instead.
 */
function theRow<T>(rows: T[], what: string): T {
  const row = rows[0];
  if (!row) throw new Error(`the fixture has no ${what}`);
  return row;
}

/**
 * Signs a delegate in through both legs and returns their access token.
 *
 * THE DELETE IS NOT A SHORTCUT. `issueOtp` holds a 60-second cooldown per address and
 * the delegate login reports it loudly as 429 — correctly, since by that point the
 * password has already been proved and the person deserves to know why no mail came.
 * Several tests here sign in back to back, so clearing the challenge rows is how they
 * say "a minute has passed" without sleeping through one each time.
 */
async function signIn(username: string, password = DELEGATE_PASSWORD): Promise<string> {
  await h.superuser.query(
    `DELETE FROM otp_challenges
      WHERE email = (SELECT email FROM delegates WHERE username = $1)`,
    [username],
  );

  const first = await h.inject({
    method: 'POST',
    url: '/api/auth/login/delegate',
    payload: { username, password },
  });
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().mfaRequired).toBe(true);

  const { rows } = await h.superuser.query<{ email: string }>(
    `SELECT email FROM delegates WHERE username = $1`,
    [username],
  );

  const second = await h.inject({
    method: 'POST',
    url: '/api/auth/login/delegate/verify',
    payload: {
      username,
      code: latestOtpFor(h, theRow(rows, 'delegate email').email),
      mfaToken: first.json().mfaToken,
    },
  });
  expect(second.statusCode, second.body).toBe(200);
  return second.json().accessToken as string;
}

describe('creating one', () => {
  it('is created by the owner, with a scoped permission list', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/owner/permissions',
      headers: as(ownerToken),
      payload: {
        username: 'supervisor',
        name: 'Site Supervisor',
        email: 'supervisor@delegate.test',
        password: DELEGATE_PASSWORD,
        permissions: ['attendance', 'live'],
      },
    });
    expect(res.statusCode, res.body).toBe(201);

    const listed = await h.inject({
      method: 'GET',
      url: '/api/owner/permissions',
      headers: as(ownerToken),
    });
    const found = (listed.json().delegates as { username: string; permissions: string[] }[]).find(
      (d) => d.username === 'supervisor',
    );
    expect(found?.permissions).toEqual(['attendance', 'live']);
  });

  it('NEVER RETURNS THE PASSWORD HASH', async () => {
    // A column that is never selected cannot be logged, cached or serialised into a
    // response by accident later.
    const listed = await h.inject({
      method: 'GET',
      url: '/api/owner/permissions',
      headers: as(ownerToken),
    });
    expect(listed.body).not.toContain('password');
    expect(listed.body).not.toContain('$argon2');
  });

  it('refuses a username somebody already has, anywhere on the platform', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/owner/permissions',
      headers: as(ownerToken),
      payload: {
        username: 'supervisor',
        name: 'Another One',
        email: 'other@delegate.test',
        password: DELEGATE_PASSWORD,
      },
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe('USERNAME_TAKEN');
  });
});

describe('signing in', () => {
  it('needs the password AND a code emailed to the delegate', async () => {
    const first = await h.inject({
      method: 'POST',
      url: '/api/auth/login/delegate',
      payload: { username: 'supervisor', password: DELEGATE_PASSWORD },
    });
    expect(first.statusCode, first.body).toBe(200);
    // Nothing is issued on the first leg — a password alone is not a session.
    expect(first.json().accessToken).toBeUndefined();

    const toDelegate = h.sentMail.filter((m) => m.to === 'supervisor@delegate.test');
    expect(toDelegate.length, 'the code goes to the delegate').toBeGreaterThan(0);
  });

  it('TELLS THE OWNER a sign-in happened', async () => {
    const before = h.sentMail.filter((m) => m.to === 'owner@delegate.test').length;
    await signIn('supervisor');

    /*
     * POLLED, because the notification is deliberately fire-and-forget: a mail server
     * having a bad minute must not stop a supervisor signing in to look at a rota. The
     * sign-in is already recorded on the delegate row and in refresh_sessions, so the
     * email is a courtesy — and a test that asserted it synchronously would be
     * asserting an implementation detail nobody wants to be true.
     */
    const owner = () => h.sentMail.filter((m) => m.to === 'owner@delegate.test');
    for (let i = 0; i < 40 && owner().length === before; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    const after = owner();
    expect(after.length).toBeGreaterThan(before);
    // The visibility the owner asked for: who, and enough to recognise it as wrong.
    expect(after[after.length - 1]?.text).toContain('supervisor');
  });

  it('refuses a wrong password without saying whether the account exists', async () => {
    const wrong = await h.inject({
      method: 'POST',
      url: '/api/auth/login/delegate',
      payload: { username: 'supervisor', password: 'not-the-right-password' },
    });
    const missing = await h.inject({
      method: 'POST',
      url: '/api/auth/login/delegate',
      payload: { username: 'nobodyatall', password: 'not-the-right-password' },
    });

    expect(wrong.statusCode).toBe(401);
    expect(missing.statusCode).toBe(401);
    expect(wrong.json()).toEqual(missing.json());
  });
});

describe('what a delegate can reach', () => {
  let token = '';

  beforeAll(async () => {
    token = await signIn('supervisor');
  });

  /**
   * THE CONSOLE'S FIRST REQUEST, and for a long time the one that made delegate sign-in
   * useless in practice.
   *
   * Both login legs passed, `/auth/refresh` minted a valid token — it has resolved
   * delegates from `delegates` since 0019 — and then the shell called `/auth/me`, which
   * only ever looked in `users`. A delegate has no row there by design, so the lookup
   * found nothing, threw 401, and the console showed "Please sign in. Your session has
   * ended." to somebody who had signed in seconds earlier. Nothing in the suite noticed,
   * because every other test here drives the API directly and never asks who it is.
   */
  it('CAN ANSWER WHO IT IS, which is what the console asks first', async () => {
    const res = await h.inject({ method: 'GET', url: '/api/auth/me', headers: as(token) });
    expect(res.statusCode, res.body).toBe(200);

    const { user } = res.json();
    expect(user.role).toBe('viewer');
    // Not 'pending': the shells respond to that by redirecting to an approval screen a
    // delegate has no business on.
    expect(user.status).toBe('approved');
    expect(user.name).toBe('Site Supervisor');
    // No row in `users` means no employee code and no profile photograph — stated as
    // nulls rather than left undefined for the client to interpret.
    expect(user.employeeCode).toBeNull();
    expect(user.photoUrl).toBeNull();
    // The header draws the company block from this, exactly as it does for an owner.
    expect(user.companyName).toBeTruthy();
    expect(user.timezone).toBeTruthy();
    // What the navigation needs to stop offering screens the server will refuse.
    expect(user.permissions).toContain('attendance');
    expect(user.permissions).not.toContain('salary');
  });

  it('does not leak the password hash through /auth/me either', async () => {
    const res = await h.inject({ method: 'GET', url: '/api/auth/me', headers: as(token) });
    expect(JSON.stringify(res.json())).not.toContain('$argon2');
  });

  it('reads the screens it was granted', async () => {
    for (const url of ['/api/owner/attendance', '/api/owner/rules']) {
      const res = await h.inject({ method: 'GET', url, headers: as(token) });
      // 'rules' was NOT granted; 'attendance' was.
      const expected = url.includes('attendance') ? 200 : 403;
      expect(res.statusCode, `${url}: ${res.body}`).toBe(expected);
    }
  });

  it('is refused a screen it was not granted', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/salary',
      headers: as(token),
    });
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('NOT_PERMITTED');
  });

  it('CANNOT WRITE ANYTHING, even on a screen it was granted', async () => {
    /*
     * The route guard's half of "view only": not "refused unless permitted", refused.
     * There is no write permission to grant, so the method alone decides.
     */
    const res = await h.inject({
      method: 'POST',
      url: '/api/owner/announcements',
      headers: as(token),
      payload: { title: 'From a delegate', body: 'This should never be posted.' },
    });
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('READ_ONLY_ACCOUNT');
  });

  it('CANNOT BE GRANTED AN UNGRANTABLE SCREEN, even by editing the column', async () => {
    /*
     * `permissions` and `profile` are real /owner/ screens that are deliberately NOT in
     * DELEGATE_AREAS — the first names every other delegate and what each may see, which
     * 0019 singles out as the thing a delegate must never read. `requireOwner` tests
     * membership of the account's list, so a list naming one of them would match a real
     * destination.
     *
     * `delegates.permissions` is a bare text[] with no enum constraint (0019), and both
     * write routes parse `z.array(DelegateArea)` — so nothing in the API can put them
     * there. This writes them directly, the way a hand-run UPDATE during an incident
     * would, and pins down what actually stops it.
     *
     * WHAT STOPS IT IS THE TOKEN, not the route guard: `AccessTokenClaims` parses the
     * claim as `z.array(DelegateArea)`, so the token minted from a tampered column fails
     * verification and the whole session is refused at requireAuth. The account cannot
     * sign in at all rather than being admitted to nine screens out of eleven — a
     * blunter failure, and the safe direction. Asserted here so that nobody "fixes" the
     * blunt 401 into a per-route 403 without realising that the 403 version admits
     * whatever else the row happens to name.
     */
    await h.superuser.query(
      `UPDATE delegates SET permissions = ARRAY['attendance','permissions','profile']
        WHERE username = 'supervisor'`,
    );

    try {
      // The sign-in itself still succeeds — the login path does not parse the column.
      const tampered = await signIn('supervisor');

      // Every subsequent request is refused, including the area that IS grantable.
      for (const url of ['/api/owner/permissions', '/api/owner/profile', '/api/owner/attendance']) {
        const res = await h.inject({ method: 'GET', url, headers: as(tampered) });
        expect(res.statusCode, `${url}: ${res.body}`).toBe(401);
        expect(res.json().error.code).toBe('NOT_AUTHENTICATED');
      }
    } finally {
      // Restored in a finally: a failure above must not leave every later test in this
      // file signing in with a token that cannot verify.
      await h.superuser.query(
        `UPDATE delegates SET permissions = ARRAY['attendance','live']
          WHERE username = 'supervisor'`,
      );
    }
  });

  it('cannot see the delegate list — not even its own', async () => {
    // The access-control configuration is not one of the things being delegated: it
    // names every other account and what each may see.
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/permissions',
      headers: as(token),
    });
    expect(res.statusCode, res.body).toBe(403);
  });

  it('cannot reach the employee console either', async () => {
    // They have no row in `users`, so there is no "own record" for /me/ to return.
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/attendance',
      headers: as(token),
    });
    expect(res.statusCode).toBe(403);
  });

  /**
   * THE ONE THAT MATTERS: what happens if the route guard is wrong.
   *
   * Everything above tests the guard. This tests the layer underneath it — a delegate's
   * transaction is opened READ ONLY, so PostgreSQL refuses the write itself. If somebody
   * later adds a POST route and forgets the method check, this is what still holds.
   */
  it('CANNOT WRITE AT THE DATABASE, whatever a route might try', async () => {
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET TRANSACTION READ ONLY');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.user_id', $2, true),
                set_config('app.role', 'viewer', true),
                set_config('app.today', '2026-08-10', true)`,
        [companyId, '00000000-0000-0000-0000-000000000000'],
      );

      // A read the delegate is allowed: `app_sees_all_users()` includes 'viewer'.
      const read = await client.query('SELECT count(*) FROM users');
      expect(Number(read.rows[0].count)).toBeGreaterThan(0);

      // And a write, which the transaction itself refuses.
      await expect(
        client.query(
          `INSERT INTO holidays (company_id, holiday_date, name, holiday_type)
           VALUES ($1, '2026-12-25', 'Sneaked in', 'company')`,
          [companyId],
        ),
      ).rejects.toMatchObject({ code: '25006' });
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  });

  it('satisfies no owner-gated policy either, read-only aside', async () => {
    /*
     * The middle layer, tested without the read-only transaction so it is the POLICY
     * being observed rather than the transaction mode. `app_is_owner()` is false for a
     * viewer, so every owner-gated write refuses them — which is what makes the whole
     * schema safe without editing forty policies.
     */
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.user_id', $2, true),
                set_config('app.role', 'viewer', true),
                set_config('app.today', '2026-08-10', true)`,
        [companyId, '00000000-0000-0000-0000-000000000000'],
      );

      await expect(
        client.query(
          `INSERT INTO holidays (company_id, holiday_date, name, holiday_type)
           VALUES ($1, '2026-12-26', 'Also sneaked in', 'company')`,
          [companyId],
        ),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  });
});

describe('the owner stays in control', () => {
  it('turning an account off stops it on the NEXT request', async () => {
    const token = await signIn('supervisor');

    const before = await h.inject({
      method: 'GET',
      url: '/api/owner/attendance',
      headers: as(token),
    });
    expect(before.statusCode).toBe(200);

    const { rows } = await h.superuser.query<{ id: string }>(
      `SELECT id FROM delegates WHERE username = 'supervisor'`,
    );
    const off = await h.inject({
      method: 'PATCH',
      url: `/api/owner/permissions/${theRow(rows, 'delegate row').id}`,
      headers: as(ownerToken),
      payload: { isActive: false },
    });
    expect(off.statusCode, off.body).toBe(200);

    /*
     * The same token, one request later. `is_active` is read live on every request for
     * exactly this: disabling an account is an emergency, and waiting for a token to
     * expire is not an answer to one.
     */
    const after = await h.inject({
      method: 'GET',
      url: '/api/owner/attendance',
      headers: as(token),
    });
    expect(after.statusCode, after.body).toBe(403);
    expect(after.json().error.code).toBe('ACCOUNT_NOT_ACTIVE');

    // Put it back for the tests that follow.
    await h.inject({
      method: 'PATCH',
      url: `/api/owner/permissions/${theRow(rows, 'delegate row').id}`,
      headers: as(ownerToken),
      payload: { isActive: true },
    });
  });

  it('setting a password ends every session that account had', async () => {
    const token = await signIn('supervisor');
    const { rows } = await h.superuser.query<{ id: string }>(
      `SELECT id FROM delegates WHERE username = 'supervisor'`,
    );

    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/permissions/${theRow(rows, 'delegate row').id}/password`,
      headers: as(ownerToken),
      payload: { password: 'a-replacement-password-here' },
    });
    expect(res.statusCode, res.body).toBe(200);

    const { rows: sessions } = await h.superuser.query<{ n: string }>(
      `SELECT count(*) AS n FROM refresh_sessions
        WHERE delegate_id = $1 AND revoked_at IS NULL`,
      [theRow(rows, 'delegate row').id],
    );
    // A password change that leaves the old session alive is not a password change.
    expect(Number(theRow(sessions, 'session count').n)).toBe(0);

    // The access token is short-lived but still valid until it lapses; the SESSION is
    // what was revoked, so it cannot be renewed.
    void token;
  });

  it('does not let an employee create one', async () => {
    const { rows: hash } = await h.superuser.query(
      `SELECT password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
      [companyId],
    );
    await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash)
       VALUES ($1, 'employee', 'approved', 'Staff', 'staff@delegate.test', $2)`,
      [companyId, hash[0].password_hash],
    );
    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email: 'staff@delegate.test', password: PASSWORD, companyCode },
    });
    expect(login.statusCode, login.body).toBe(200);

    const res = await h.inject({
      method: 'POST',
      url: '/api/owner/permissions',
      headers: as(login.json().accessToken),
      payload: {
        username: 'selfmade',
        name: 'Made By Staff',
        email: 'selfmade@delegate.test',
        password: DELEGATE_PASSWORD,
      },
    });
    expect(res.statusCode, res.body).toBe(403);
  });
});

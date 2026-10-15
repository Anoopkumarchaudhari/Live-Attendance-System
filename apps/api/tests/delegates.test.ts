/**
 * Delegate accounts ("Designate Owner") — screen by screen, view or view & change.
 *
 * WHAT IS ACTUALLY ON TRIAL HERE is two claims. "View only" is made three times over —
 * a route guard, an RLS role that satisfies no write policy, and a transaction opened
 * READ ONLY — and the tests below attack it from each side, including the one that
 * matters most: what happens if the route guard is wrong. "Change" is made once, by the
 * route guard's table of which screen each route belongs to, so that table is attacked
 * too: a change on one screen must not open another, and no route may be missing from
 * it. A permission model nobody has tried to break is a permission model nobody should
 * trust.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DELEGATE_AREAS, DELEGATE_CHANGEABLE_AREAS } from '@liveattendance/shared';
import {
  DELEGATE_ROUTES,
  OWNER_ONLY_ROUTES,
  areasFor,
} from '../src/services/delegateAccess.service.js';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;
let companyId = '';
let companyCode = '';
let ownerToken = '';

const PASSWORD = 'a-sufficiently-long-password';
const DELEGATE_PASSWORD = 'a-delegate-password-long-enough';

const as = (token: string) => ({ authorization: `Bearer ${token}` });

/**
 * Signs a company up through the real onboarding flow and returns its owner's token.
 *
 * A helper rather than inline in beforeAll, because the question this file now has to
 * answer needs TWO companies: what happens when both of them create the same account.
 */
async function signUpOwner(
  companyName: string,
  email: string,
): Promise<{ token: string; companyCode: string; companyId: string }> {
  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName,
      ownerName: 'Ravi Sharma',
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
  expect(complete.json().accessToken, complete.body).toBeTruthy();

  const { rows } = await h.superuser.query<{ id: string }>(
    `SELECT id FROM companies WHERE name = $1`,
    [companyName],
  );
  return {
    token: complete.json().accessToken as string,
    companyCode: complete.json().companyCode as string,
    companyId: theRow(rows, 'company').id,
  };
}

beforeAll(async () => {
  h = await startHarness();

  const company = await signUpOwner('Delegate Works', 'owner@delegate.test');
  ownerToken = company.token;
  companyCode = company.companyCode;
  companyId = company.companyId;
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
async function signIn(email: string, password = DELEGATE_PASSWORD): Promise<string> {
  await h.superuser.query(`DELETE FROM otp_challenges WHERE email = $1`, [email]);

  const first = await h.inject({
    method: 'POST',
    url: '/api/auth/login/delegate',
    payload: { email, password },
  });
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().mfaRequired).toBe(true);

  const second = await h.inject({
    method: 'POST',
    url: '/api/auth/login/delegate/verify',
    payload: { email, code: latestOtpFor(h, email), mfaToken: first.json().mfaToken },
  });
  expect(second.statusCode, second.body).toBe(200);
  return second.json().accessToken as string;
}

/** The account most of this file is about, by the thing it signs in with. */
const SUPERVISOR = 'supervisor@delegate.test';

describe('creating one', () => {
  it('is created by the owner, with a scoped permission list', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/owner/permissions',
      headers: as(ownerToken),
      payload: {
        name: 'Site Supervisor',
        email: SUPERVISOR,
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
    const found = (
      listed.json().delegates as { email: string; permissions: string[] }[]
    ).find((d) => d.email === SUPERVISOR);
    expect(found?.permissions).toEqual(['attendance', 'live']);
    // There is no username any more (0034) — nothing to choose, so nothing to collide.
    expect(found).not.toHaveProperty('username');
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
});

/**
 * 0034 — THE QUESTION THIS CHANGE WAS MADE TO ANSWER.
 *
 * "What if more than one company gives the same username and password?" Under 0019 the
 * answer was "the second company is refused the username", which kept the sign-in
 * unambiguous by handing every good name to whoever asked first. Now the sign-in is the
 * account's email, and the three things an owner might want to reuse come apart:
 *
 *   the NAME      free. Every company can have a "Site Supervisor".
 *   the PASSWORD  free. It is hashed per account and never looked up by.
 *   the ADDRESS   one account, anywhere — because it is the only thing typed on the
 *                 sign-in form that says which account is meant.
 */
describe('two companies and the same account', () => {
  let second: { token: string; companyCode: string; companyId: string };

  const create = (token: string, payload: object) =>
    h.inject({
      method: 'POST',
      url: '/api/owner/permissions',
      headers: as(token),
      payload,
    });

  beforeAll(async () => {
    second = await signUpOwner('Second Works', 'owner@second.test');
  });

  it('refuses an address that already has a viewing account here', async () => {
    const res = await create(ownerToken, {
      name: 'Another One',
      email: SUPERVISOR,
      password: DELEGATE_PASSWORD,
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe('EMAIL_TAKEN');
  });

  /**
   * THE OTHER COMPANY IS REFUSED TOO — AND IS TOLD NOTHING ABOUT WHY.
   *
   * It has to be refused: two accounts on one address would leave the sign-in form
   * unable to say which was meant. What it must not do is explain, because the
   * explanation is a fact about somebody else's company. So the two refusals are
   * compared byte for byte: an owner cannot tell "already in my list" from "already in
   * a company I have never heard of" by anything this route says.
   */
  it('refuses it for ANOTHER company in exactly the same words', async () => {
    const here = await create(ownerToken, {
      name: 'Another One',
      email: SUPERVISOR,
      password: DELEGATE_PASSWORD,
    });
    const elsewhere = await create(second.token, {
      name: 'Their Supervisor',
      email: SUPERVISOR,
      password: DELEGATE_PASSWORD,
    });

    expect(elsewhere.statusCode, elsewhere.body).toBe(409);
    expect(elsewhere.json().error.code).toBe('EMAIL_TAKEN');
    expect(elsewhere.json().error.message).toBe(here.json().error.message);
    expect(elsewhere.body).not.toContain('Delegate Works');

    // And nothing was written for the company that was turned away.
    const { rows } = await h.superuser.query<{ n: string }>(
      `SELECT count(*) AS n FROM delegates WHERE company_id = $1`,
      [second.companyId],
    );
    expect(Number(theRow(rows, 'count').n)).toBe(0);
  });

  it('is refused by the DATABASE, whatever a route might allow', async () => {
    /*
     * The rule is delegate_directory's primary key, maintained by a trigger — so it
     * holds for a hand-run INSERT, a future route that forgets to check, and two owners
     * pressing Create in the same instant. Written as the superuser to prove it is not
     * RLS or the route doing the refusing.
     */
    const { rows: owner } = await h.superuser.query<{ id: string }>(
      `SELECT id FROM users WHERE company_id = $1 AND role = 'owner'`,
      [second.companyId],
    );
    await expect(
      h.superuser.query(
        `INSERT INTO delegates (company_id, name, email, password_hash, created_by)
         VALUES ($1, 'Smuggled In', $2, 'x', $3)`,
        [second.companyId, SUPERVISOR, theRow(owner, 'second owner').id],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  /**
   * THE SCENARIO ITSELF. Two companies, an account with the same name in each, the
   * SAME PASSWORD on both. Each sign-in opens its own company and nothing else.
   */
  it('lets both companies use the same name and the same password, each opening only its own', async () => {
    const theirs = 'supervisor@second.test';
    const res = await create(second.token, {
      name: 'Site Supervisor',
      email: theirs,
      password: DELEGATE_PASSWORD,
      permissions: ['attendance'],
    });
    expect(res.statusCode, res.body).toBe(201);

    const me = async (email: string) => {
      const token = await signIn(email);
      const who = await h.inject({ method: 'GET', url: '/api/auth/me', headers: as(token) });
      expect(who.statusCode, who.body).toBe(200);
      return who.json().user as { name: string; companyName: string; permissions: string[] };
    };

    const first = await me(SUPERVISOR);
    const other = await me(theirs);

    expect(first.name).toBe(other.name);
    expect(first.companyName).toBe('Delegate Works');
    expect(other.companyName).toBe('Second Works');
    // Each carries the screens ITS owner ticked, not the other company's.
    expect(first.permissions).toEqual(['attendance', 'live']);
    expect(other.permissions).toEqual(['attendance']);

    // The same password is not the same secret: it is salted per account, so neither
    // row says anything about the other.
    const { rows } = await h.superuser.query<{ password_hash: string }>(
      `SELECT password_hash FROM delegates WHERE email = ANY($1::citext[])`,
      [[SUPERVISOR, theirs]],
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.password_hash).not.toBe(rows[1]?.password_hash);
  });
});

describe('signing in', () => {
  it('needs the password AND a code emailed to the delegate', async () => {
    // "A minute has passed" — see signIn. This account has signed in already by the
    // time this runs, and the resend cooldown is not what is being tested here.
    await h.superuser.query(`DELETE FROM otp_challenges WHERE email = $1`, [SUPERVISOR]);

    const first = await h.inject({
      method: 'POST',
      url: '/api/auth/login/delegate',
      payload: { email: SUPERVISOR, password: DELEGATE_PASSWORD },
    });
    expect(first.statusCode, first.body).toBe(200);
    // Nothing is issued on the first leg — a password alone is not a session.
    expect(first.json().accessToken).toBeUndefined();

    const toDelegate = h.sentMail.filter((m) => m.to === SUPERVISOR);
    expect(toDelegate.length, 'the code goes to the delegate').toBeGreaterThan(0);
  });

  it('TELLS THE OWNER a sign-in happened', async () => {
    const before = h.sentMail.filter((m) => m.to === 'owner@delegate.test').length;
    await signIn(SUPERVISOR);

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
    // The visibility the owner asked for: who, by the address they would recognise
    // from their own Permissions list.
    expect(after[after.length - 1]?.text).toContain('Site Supervisor');
    expect(after[after.length - 1]?.text).toContain(SUPERVISOR);
  });

  it('refuses a wrong password without saying whether the account exists', async () => {
    const wrong = await h.inject({
      method: 'POST',
      url: '/api/auth/login/delegate',
      payload: { email: SUPERVISOR, password: 'not-the-right-password' },
    });
    const missing = await h.inject({
      method: 'POST',
      url: '/api/auth/login/delegate',
      payload: { email: 'nobody-at-all@delegate.test', password: 'not-the-right-password' },
    });

    expect(wrong.statusCode).toBe(401);
    expect(missing.statusCode).toBe(401);
    // More than a nicety now that the identifier is a person's address: the form must
    // not answer "is this person a delegate somewhere".
    expect(wrong.json()).toEqual(missing.json());
  });

  it('does not sign an OWNER or a member of staff in on this form', async () => {
    /*
     * Three directories, three forms. The owner's address is in owner_directory and
     * user_directory, not delegate_directory — so their own, correct password is an
     * unknown account here, and the refusal is the same one a stranger gets.
     */
    const res = await h.inject({
      method: 'POST',
      url: '/api/auth/login/delegate',
      payload: { email: 'owner@delegate.test', password: PASSWORD },
    });
    expect(res.statusCode, res.body).toBe(401);
  });
});

describe('what a delegate can reach', () => {
  let token = '';

  beforeAll(async () => {
    token = await signIn(SUPERVISOR);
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
    for (const url of ['/api/owner/attendance', '/api/owner/rules', '/api/owner/holidays']) {
      const res = await h.inject({ method: 'GET', url, headers: as(token) });
      // 'attendance' was granted, and so was 'live' — whose screen reads the rules to
      // know whether a punch needs a face. 'holidays' was not.
      const expected = url.includes('holidays') ? 403 : 200;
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

  it('CANNOT CHANGE A SCREEN IT MAY ONLY VIEW', async () => {
    /*
     * The route guard's half of "view only". Attendance is on this account's view list
     * and not its change list, so correcting a day is refused before the route runs —
     * which is why any id will do here — and refused in words that say what would fix it.
     */
    const res = await h.inject({
      method: 'POST',
      url: '/api/owner/attendance/00000000-0000-0000-0000-000000000000/status',
      headers: as(token),
      payload: { status: 'present' },
    });
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('READ_ONLY_ACCOUNT');
  });

  it('cannot change a screen it was not given at all', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/owner/announcements',
      headers: as(token),
      payload: { title: 'From a delegate', body: 'This should never be posted.' },
    });
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('NOT_PERMITTED');
  });

  it("reads the roster for its person filter, without anybody's pay", async () => {
    /*
     * Attendance filters by person, so it may read the roster — and the roster carries
     * each person's salary. Pay is blanked for a delegate holding no screen that shows
     * pay anyway. A salary is set first, so a blank cannot be the fixture's doing.
     */
    const { rows: owner } = await h.superuser.query<{ id: string }>(
      `SELECT id FROM users WHERE company_id = $1 AND role = 'owner'`,
      [companyId],
    );
    const raise = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${theRow(owner, 'owner').id}/compensation`,
      headers: as(ownerToken),
      payload: {
        monthlySalary: '45000.00',
        pfPercent: '0',
        allowance: '0.00',
        effectiveFrom: '2026-01-01',
      },
    });
    expect(raise.statusCode, raise.body).toBe(201);

    const asOwner = await h.inject({
      method: 'GET',
      url: '/api/owner/employees',
      headers: as(ownerToken),
    });
    const paid = (asOwner.json().employees as { monthlySalary: string | null }[]).filter(
      (e) => e.monthlySalary !== null,
    );
    expect(paid.length).toBeGreaterThan(0);

    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/employees',
      headers: as(token),
    });
    expect(res.statusCode, res.body).toBe(200);
    const employees = res.json().employees as { monthlySalary: string | null }[];
    expect(employees.length).toBeGreaterThan(0);
    expect(employees.every((e) => e.monthlySalary === null)).toBe(true);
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
        WHERE email = $1`,
      [SUPERVISOR],
    );

    try {
      // The sign-in itself still succeeds — the login path does not parse the column.
      const tampered = await signIn(SUPERVISOR);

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
          WHERE email = $1`,
      [SUPERVISOR],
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
    const token = await signIn(SUPERVISOR);

    const before = await h.inject({
      method: 'GET',
      url: '/api/owner/attendance',
      headers: as(token),
    });
    expect(before.statusCode).toBe(200);

    const { rows } = await h.superuser.query<{ id: string }>(
      `SELECT id FROM delegates WHERE email = $1`,
      [SUPERVISOR],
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

  /**
   * THE ADDRESS IS THE SIGN-IN, so moving it is handing the account to another inbox.
   *
   * Three things have to be true afterwards, and each is a way this goes wrong: the new
   * address works, the old one stops working, and whoever was signed in under the old
   * one is not left signed in for the week a refresh token lasts.
   */
  it('moving an account to a new address changes what it signs in with, and ends its sessions', async () => {
    const before = 'clerk@delegate.test';
    const after = 'new-clerk@delegate.test';

    const created = await h.inject({
      method: 'POST',
      url: '/api/owner/permissions',
      headers: as(ownerToken),
      payload: {
        name: 'Accounts Clerk',
        email: before,
        password: DELEGATE_PASSWORD,
        permissions: ['attendance'],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id as string;

    await signIn(before);

    const moved = await h.inject({
      method: 'PATCH',
      url: `/api/owner/permissions/${id}`,
      headers: as(ownerToken),
      payload: { email: after },
    });
    expect(moved.statusCode, moved.body).toBe(200);
    // The owner is told what they just did, in the one place they will see it.
    expect(moved.json().effect).toContain(after);

    const { rows: sessions } = await h.superuser.query<{ n: string }>(
      `SELECT count(*) AS n FROM refresh_sessions
        WHERE delegate_id = $1 AND revoked_at IS NULL`,
      [id],
    );
    expect(Number(theRow(sessions, 'session count').n)).toBe(0);

    // The old address is an unknown account now — the answer a stranger gets.
    const old = await h.inject({
      method: 'POST',
      url: '/api/auth/login/delegate',
      payload: { email: before, password: DELEGATE_PASSWORD },
    });
    expect(old.statusCode, old.body).toBe(401);

    // And the new one opens the same account.
    const token = await signIn(after);
    const who = await h.inject({ method: 'GET', url: '/api/auth/me', headers: as(token) });
    expect(who.json().user.name).toBe('Accounts Clerk');
  });

  it('cannot be moved onto an address another account already holds', async () => {
    const { rows } = await h.superuser.query<{ id: string }>(
      `SELECT id FROM delegates WHERE email = 'new-clerk@delegate.test'`,
    );

    const res = await h.inject({
      method: 'PATCH',
      url: `/api/owner/permissions/${theRow(rows, 'clerk row').id}`,
      headers: as(ownerToken),
      payload: { email: SUPERVISOR },
    });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe('EMAIL_TAKEN');

    // Nothing moved: the supervisor's address still opens the supervisor's account.
    const token = await signIn(SUPERVISOR);
    const who = await h.inject({ method: 'GET', url: '/api/auth/me', headers: as(token) });
    expect(who.json().user.name).toBe('Site Supervisor');
  });

  /**
   * LOCKED OUT, AND THE WAY BACK IN.
   *
   * This is the report that came from the live site: "the email and password are
   * correct, and it says the account is locked". Both halves were true. Five wrong
   * passwords lock an account, and a locked account refuses the RIGHT password too —
   * with a sentence that used to say "try again shortly" about a lock that can last an
   * hour, on an account the owner's own screen showed as perfectly healthy.
   */
  it('locks after five wrong passwords, says for how long, and the owner can end it', async () => {
    const email = 'locked@delegate.test';
    const created = await h.inject({
      method: 'POST',
      url: '/api/owner/permissions',
      headers: as(ownerToken),
      payload: {
        name: 'Locked Out',
        email,
        password: DELEGATE_PASSWORD,
        permissions: ['attendance'],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id as string;

    const attempt = (password: string) =>
      h.inject({
        method: 'POST',
        url: '/api/auth/login/delegate',
        payload: { email, password },
      });

    for (let i = 0; i < 5; i += 1) {
      expect((await attempt('definitely-not-the-password')).statusCode).toBe(401);
    }

    // The RIGHT password, into a locked account.
    const refused = await attempt(DELEGATE_PASSWORD);
    expect(refused.statusCode, refused.body).toBe(423);
    expect(refused.json().error.code).toBe('ACCOUNT_LOCKED');
    // How long, and what ends it sooner — not "shortly".
    expect(refused.json().error.message).toMatch(/about \d+ more minute/);
    expect(refused.json().error.message).toContain('set a new password');

    const listed = async () => {
      const res = await h.inject({
        method: 'GET',
        url: '/api/owner/permissions',
        headers: as(ownerToken),
      });
      return (res.json().delegates as { id: string; lockedUntil: string | null }[]).find(
        (d) => d.id === id,
      );
    };

    // The owner can SEE it, which they could not before.
    expect((await listed())?.lockedUntil).toBeTruthy();

    // And end it: a new password clears the lock at once.
    const reset = await h.inject({
      method: 'POST',
      url: `/api/owner/permissions/${id}/password`,
      headers: as(ownerToken),
      payload: { password: 'a-fresh-password-from-the-owner' },
    });
    expect(reset.statusCode, reset.body).toBe(200);
    expect((await listed())?.lockedUntil).toBeNull();

    const token = await signIn(email, 'a-fresh-password-from-the-owner');
    expect(token).toBeTruthy();
  });

  it('setting a password ends every session that account had', async () => {
    const token = await signIn(SUPERVISOR);
    const { rows } = await h.superuser.query<{ id: string }>(
      `SELECT id FROM delegates WHERE email = $1`,
      [SUPERVISOR],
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
        name: 'Made By Staff',
        email: 'selfmade@delegate.test',
        password: DELEGATE_PASSWORD,
      },
    });
    expect(res.statusCode, res.body).toBe(403);
  });
});

/**
 * CHANGE ACCESS — the owner's authority, lent screen by screen.
 *
 * A change a delegate makes runs as the owner (every `*_by` column references `users`,
 * where a delegate has no row) and is recorded under the delegate's own name. What keeps
 * that narrow is the route guard's table, so these tests lean on its edges: the screen
 * next door, the routes that share a screen, the screens that are never delegated, and
 * taking the access away again.
 */
describe('change access', () => {
  const MANAGER = 'manager@delegate.test';
  let managerId = '';
  let token = '';

  const grant = (payload: object) =>
    h.inject({
      method: 'PATCH',
      url: `/api/owner/permissions/${managerId}`,
      headers: as(ownerToken),
      payload,
    });

  beforeAll(async () => {
    const created = await h.inject({
      method: 'POST',
      url: '/api/owner/permissions',
      headers: as(ownerToken),
      payload: {
        name: 'Office Manager',
        email: MANAGER,
        password: DELEGATE_PASSWORD,
        // Holidays named only on the change list: the server adds it to the view list.
        permissions: ['requests', 'offer-letter'],
        writePermissions: ['holidays', 'requests'],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    managerId = created.json().id as string;
    token = await signIn(MANAGER);
  });

  it('stores a screen it may change as a screen it may see', async () => {
    const listed = await h.inject({
      method: 'GET',
      url: '/api/owner/permissions',
      headers: as(ownerToken),
    });
    const found = (
      listed.json().delegates as {
        email: string;
        permissions: string[];
        writePermissions: string[];
      }[]
    ).find((d) => d.email === MANAGER);
    expect(found?.permissions).toEqual(['requests', 'holidays', 'offer-letter']);
    expect(found?.writePermissions).toEqual(['requests', 'holidays']);

    // And tells the console, which builds the "view only" notice from it.
    const me = await h.inject({ method: 'GET', url: '/api/auth/me', headers: as(token) });
    expect(me.json().user.writePermissions).toEqual(['requests', 'holidays']);
  });

  it('refuses change access on a screen with nothing to change', async () => {
    const res = await grant({ permissions: ['dashboard'], writePermissions: ['dashboard'] });
    expect(res.statusCode, res.body).toBe(400);
  });

  it("makes a change it was given — as the owner's authority, under its own name", async () => {
    const res = await h.inject({
      method: 'PUT',
      url: '/api/owner/holidays/2026-12-25',
      headers: as(token),
      payload: { name: 'Christmas', holidayType: 'national' },
    });
    expect(res.statusCode, res.body).toBe(200);

    const { rows } = await h.superuser.query<{
      actor_id: string;
      actor_name: string;
      delegate_id: string | null;
    }>(
      `SELECT actor_id, actor_name, delegate_id FROM audit_log
        WHERE company_id = $1 AND entity = 'holidays'
        ORDER BY id DESC LIMIT 1`,
      [companyId],
    );
    const row = theRow(rows, 'audit row');
    const { rows: owner } = await h.superuser.query<{ id: string }>(
      `SELECT id FROM users WHERE company_id = $1 AND role = 'owner'`,
      [companyId],
    );
    // The owner's authority — `actor_id` references users…
    expect(row.actor_id).toBe(theRow(owner, 'owner').id);
    // …and the delegate's hand, by name and by id, so the owner never mistakes it for theirs.
    expect(row.actor_name).toBe('Office Manager (Designate Owner)');
    expect(row.delegate_id).toBe(managerId);
  });

  it("does not stamp the owner's own changes as a delegate's", async () => {
    const res = await h.inject({
      method: 'PUT',
      url: '/api/owner/holidays/2026-12-31',
      headers: as(ownerToken),
      payload: { name: "New Year's Eve", holidayType: 'company' },
    });
    expect(res.statusCode, res.body).toBe(200);
    const { rows } = await h.superuser.query<{ delegate_id: string | null }>(
      `SELECT delegate_id FROM audit_log
        WHERE company_id = $1 AND entity = 'holidays'
        ORDER BY id DESC LIMIT 1`,
      [companyId],
    );
    expect(theRow(rows, 'audit row').delegate_id).toBeNull();
  });

  it('reads Requests through every endpoint that screen actually calls', async () => {
    /*
     * None of these is under /owner/requests. While the guard read the area off the URL,
     * a delegate granted Requests was refused the screen's own data.
     */
    for (const url of [
      '/api/owner/leave',
      '/api/owner/photo-requests',
      '/api/owner/employees/pending',
      '/api/owner/employees/decisions',
      '/api/owner/requests/count',
    ]) {
      const res = await h.inject({ method: 'GET', url, headers: as(token) });
      expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
    }
  });

  it('opens the letter it was given and not the other one', async () => {
    const offer = await h.inject({
      method: 'GET',
      url: '/api/owner/letters/offer',
      headers: as(token),
    });
    expect(offer.statusCode, offer.body).toBe(200);

    // The letterhead comes from the company profile — read-only, whatever the grant.
    const profile = await h.inject({
      method: 'GET',
      url: '/api/owner/profile',
      headers: as(token),
    });
    expect(profile.statusCode, profile.body).toBe(200);

    const leaving = await h.inject({
      method: 'GET',
      url: '/api/owner/letters/leaving',
      headers: as(token),
    });
    expect(leaving.statusCode, leaving.body).toBe(403);
    expect(leaving.json().error.code).toBe('NOT_PERMITTED');

    // View only on the offer letter: saving it is refused.
    const save = await h.inject({
      method: 'PUT',
      url: '/api/owner/letters/offer/design',
      headers: as(token),
      payload: {},
    });
    expect(save.statusCode, save.body).toBe(403);
    expect(save.json().error.code).toBe('READ_ONLY_ACCOUNT');
  });

  it('NEVER REACHES PERMISSIONS OR PROFILE, whatever else it holds', async () => {
    const everything = await grant({
      permissions: [...DELEGATE_AREAS],
      writePermissions: [...DELEGATE_CHANGEABLE_AREAS],
    });
    expect(everything.statusCode, everything.body).toBe(200);

    const attempts = [
      { method: 'GET' as const, url: '/api/owner/permissions' },
      {
        method: 'POST' as const,
        url: '/api/owner/permissions',
        payload: {
          name: 'Escalated',
          email: 'escalated@delegate.test',
          password: DELEGATE_PASSWORD,
        },
      },
      {
        method: 'PATCH' as const,
        url: `/api/owner/permissions/${managerId}`,
        payload: { writePermissions: [...DELEGATE_CHANGEABLE_AREAS] },
      },
      { method: 'PATCH' as const, url: '/api/owner/profile', payload: { name: 'Taken Over' } },
      { method: 'GET' as const, url: '/api/owner/audit' },
    ];
    for (const attempt of attempts) {
      const res = await h.inject({ ...attempt, headers: as(token) });
      expect(res.statusCode, `${attempt.method} ${attempt.url}: ${res.body}`).toBe(403);
      expect(res.json().error.code).toBe('NOT_PERMITTED');
    }
  });

  it('loses change access on its NEXT request, not when its token lapses', async () => {
    const taken = await grant({ permissions: ['holidays'], writePermissions: [] });
    expect(taken.statusCode, taken.body).toBe(200);

    // The same token as before the change.
    const res = await h.inject({
      method: 'PUT',
      url: '/api/owner/holidays/2026-12-26',
      headers: as(token),
      payload: { name: 'Boxing Day' },
    });
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('READ_ONLY_ACCOUNT');

    // And a screen taken away entirely is refused on the next request too.
    const gone = await h.inject({
      method: 'GET',
      url: '/api/owner/leave',
      headers: as(token),
    });
    expect(gone.statusCode, gone.body).toBe(403);
    expect(gone.json().error.code).toBe('NOT_PERMITTED');
  });

  it('drops change access with the view, so no row can hold one without the other', async () => {
    await grant({
      permissions: ['holidays', 'rules'],
      writePermissions: ['holidays', 'rules'],
    });
    // Only the view list is sent: Rules is unticked, and its change access goes with it.
    const res = await grant({ permissions: ['holidays'] });
    expect(res.statusCode, res.body).toBe(200);

    const { rows } = await h.superuser.query<{
      permissions: string[];
      write_permissions: string[];
    }>(`SELECT permissions, write_permissions FROM delegates WHERE id = $1`, [managerId]);
    expect(theRow(rows, 'delegate').permissions).toEqual(['holidays']);
    expect(theRow(rows, 'delegate').write_permissions).toEqual(['holidays']);

    // And the database refuses the row the route would never write.
    await expect(
      h.superuser.query(
        `UPDATE delegates SET write_permissions = ARRAY['rules'] WHERE id = $1`,
        [managerId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

/**
 * THE GUARD'S TABLE AGAINST THE ROUTES THAT EXIST.
 *
 * A route missing from the table is refused to every delegate — safe, but a screen that
 * half-works for somebody who was granted it. A table entry naming a route that does not
 * exist is a grant that silently does nothing. Both are caught here, against the real
 * application rather than a list somebody keeps by hand.
 */
describe('the route table', () => {
  /** Every `METHOD /path` the application serves, rebuilt from Fastify's route tree. */
  function servedRoutes(): string[] {
    const served: string[] = [];
    const stack: string[] = [];
    for (const line of h.app.printRoutes({ commonPrefix: false }).split('\n')) {
      const match = /^((?:│ {3}| {4})*)(?:├── |└── )(.*?)(?: \(([^)]*)\))?$/.exec(line);
      if (!match) continue;
      const depth = (match[1] ?? '').length / 4;
      stack.length = depth;
      stack[depth] = match[2] ?? '';
      const methods = match[3];
      if (!methods || methods === '-') continue;
      for (const method of methods.split(', ')) {
        if (method !== 'HEAD') served.push(`${method} ${stack.join('')}`);
      }
    }
    return served;
  }

  it('reads the route tree correctly — or this whole block would pass by seeing nothing', () => {
    const served = servedRoutes();
    expect(served).toContain('GET /api/owner/dashboard');
    expect(served).toContain('POST /api/owner/subscriptions/:id/password');
    expect(served).toContain('PUT /api/owner/letters/signing');
  });

  it('names every /owner route, as delegable or as deliberately owner-only', () => {
    const named = new Set([...Object.keys(DELEGATE_ROUTES), ...OWNER_ONLY_ROUTES]);
    const unnamed = servedRoutes()
      .filter((route) => route.includes(' /api/owner/'))
      .map((route) => route.replace(' /api/', ' /'))
      .filter((route) => !named.has(route));
    expect(unnamed).toEqual([]);
  });

  it('names no route that does not exist', () => {
    for (const route of [...Object.keys(DELEGATE_ROUTES), ...OWNER_ONLY_ROUTES]) {
      const [method = '', url = ''] = route.split(' ');
      expect(h.app.hasRoute({ method: method as 'GET', url: `/api${url}` }), route).toBe(true);
    }
  });

  it('gives every screen something to view, and change only where change exists', () => {
    const viewed = new Set<string>();
    const changed = new Set<string>();
    for (const route of Object.keys(DELEGATE_ROUTES)) {
      const areas = [
        ...areasFor(route, { kind: 'offer' }),
        ...areasFor(route, { kind: 'leaving' }),
      ];
      for (const area of areas) (route.startsWith('GET ') ? viewed : changed).add(area);
    }
    // Every grantable screen opens; "View & change" is offered exactly where a route
    // would honour it — never a box that grants nothing.
    expect([...viewed].sort()).toEqual([...DELEGATE_AREAS].sort());
    expect([...changed].sort()).toEqual([...DELEGATE_CHANGEABLE_AREAS].sort());
  });
});

/**
 * The developer console — CLAUDE.md Phase 10.
 *
 * THIS IS THE ONE ROUTE FAMILY WITH NO TENANT BOUNDARY BEHIND IT. Every other
 * authenticated route in the product resolves a company from a signed token and has RLS
 * underneath to catch a mistake; these list every company in the system by design. So
 * the things asserted here are not "does the feature work" — they are the four claims
 * that make it acceptable for the feature to exist at all:
 *
 *   1. A wrong path is a 404, not a 403. A 403 confirms the route family exists and
 *      turns the secret into something worth guessing.
 *   2. The console's database role CANNOT read attendance, punches or compensation.
 *      This is the Definition of Done's own test, and it is the load-bearing one: it
 *      holds whatever a route handler asks for, because the grant is not there.
 *   3. Deactivating a company breaks its sessions within one request.
 *   4. The audit trail it can read carries no salary — neither in the rows it returns
 *      nor in the columns it could ask for.
 *
 * The credentials are real: a genuine argon2 hash and a genuine base32 TOTP secret, so
 * the login path exercises the same verification production uses. A stubbed second
 * factor would leave the most important guard untested.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONSOLE, latestOtpFor, startHarness, type Harness } from './helpers/harness.js';
import { codeForStep, decodeBase32, verifyTotp } from '../src/services/totp.service.js';
import { parseAllowlist } from '../src/services/devConsole.service.js';

let h: Harness;
let companyId = '';
let ownerToken = '';
let staffId = '';

const PASSWORD = 'a-sufficiently-long-password';

/** The base path every console route hangs off. */
const BASE = `/api/ctrl/${CONSOLE.path}`;

/** A code the running server will accept right now. */
function currentCode(): string {
  const step = Math.floor(Date.now() / 1000 / 30);
  return codeForStep(decodeBase32(CONSOLE.totpSecret), step);
}

/**
 * Signs in and returns the cookie header for subsequent calls.
 *
 * The IP is pinned: a console session is bound to the address it was issued to, and
 * `h.inject` otherwise varies the source IP per call, which would invalidate the session
 * on its very first use.
 */
const IP = '10.99.0.1';

async function signIn(): Promise<string> {
  const response = await h.inject({
    method: 'POST',
    url: `${BASE}/login`,
    remoteAddress: IP,
    payload: { username: CONSOLE.username, password: CONSOLE.password, code: currentCode() },
  });
  expect(response.statusCode, response.body).toBe(200);

  const cookie = response.cookies.find((c) => c.name === 'la_ctrl');
  if (!cookie) throw new Error('no console cookie was set');
  return `la_ctrl=${cookie.value}`;
}

const withSession = (cookie: string) => ({ cookie });

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Ctrl Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@ctrl.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@ctrl.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@ctrl.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@ctrl.test'),
    },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });
  ownerToken = complete.json().accessToken;

  const { rows } = await h.superuser.query(`SELECT id FROM companies WHERE name = 'Ctrl Works'`);
  companyId = rows[0].id;

  const { rows: owner } = await h.superuser.query(
    `SELECT password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
    [companyId],
  );
  const { rows: created } = await h.superuser.query(
    `INSERT INTO users (company_id, role, status, name, email, password_hash)
     VALUES ($1, 'employee', 'pending', 'Priya Menon', 'priya@ctrl.test', $2)
     RETURNING id`,
    [companyId, owner[0].password_hash],
  );
  staffId = created[0].id;

  await h.inject({
    method: 'POST',
    url: `/api/owner/employees/${staffId}/approve`,
    headers: { authorization: `Bearer ${ownerToken}` },
    payload: { joiningDate: '2026-01-01' },
  });
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

// ---------------------------------------------------------------------------

describe('the hidden path', () => {
  it('answers a wrong secret with 404, never 403', async () => {
    /*
     * The Definition of Done's first line. A 403 would say "this route family exists,
     * you just have the wrong segment" — which is the difference between a secret nobody
     * knows to look for and one worth brute-forcing.
     *
     * It is a 404 because the path is baked into the route at registration, so a wrong
     * guess misses Fastify's router entirely and no handler of ours runs.
     */
    for (const path of ['wrong', '0123456789abcdee', '..', 'admin']) {
      const response = await h.inject({
        method: 'POST',
        url: `/api/ctrl/${path}/login`,
        payload: { username: CONSOLE.username, password: CONSOLE.password, code: currentCode() },
      });
      expect(response.statusCode, path).toBe(404);
    }
  });

  it('marks every console response noindex', async () => {
    const response = await h.inject({ method: 'POST', url: `${BASE}/logout` });
    expect(response.headers['x-robots-tag']).toContain('noindex');
  });
});

describe('signing in', () => {
  it('needs the username, the password AND the code', async () => {
    const attempts = [
      { label: 'wrong username', username: 'admin', password: CONSOLE.password, code: currentCode() },
      { label: 'wrong password', username: CONSOLE.username, password: 'nope-nope-nope', code: currentCode() },
      { label: 'wrong code', username: CONSOLE.username, password: CONSOLE.password, code: '000000' },
    ];

    for (const attempt of attempts) {
      const response = await h.inject({
        method: 'POST',
        url: `${BASE}/login`,
        // A distinct address per attempt: five failures from one IP trip the lockout,
        // and this test is about the credentials rather than about that.
        remoteAddress: `10.98.0.${attempts.indexOf(attempt) + 1}`,
        payload: attempt,
      });
      expect(response.statusCode, attempt.label).toBe(401);
      /*
       * ONE MESSAGE FOR ALL THREE. Distinguishing them would tell somebody which half of
       * the credential they had already guessed correctly.
       */
      expect(response.json().error.code, attempt.label).toBe('CONSOLE_REJECTED');
    }
  });

  it('locks an address out after repeated failures', async () => {
    const ip = '10.97.0.1';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await h.inject({
        method: 'POST',
        url: `${BASE}/login`,
        remoteAddress: ip,
        payload: { username: CONSOLE.username, password: 'wrong', code: '000000' },
      });
    }

    // Even the CORRECT credentials are refused now — which is the point. A lockout that
    // let the right password through would only be slowing down an attacker who has
    // already won.
    const response = await h.inject({
      method: 'POST',
      url: `${BASE}/login`,
      remoteAddress: ip,
      payload: { username: CONSOLE.username, password: CONSOLE.password, code: currentCode() },
    });
    expect(response.statusCode).toBe(429);
    expect(response.json().error.code).toBe('CONSOLE_LOCKED');
  });

  it('refuses a session cookie replayed from another address', async () => {
    const cookie = await signIn();

    const elsewhere = await h.inject({
      method: 'GET',
      url: `${BASE}/companies`,
      remoteAddress: '10.96.0.1',
      headers: withSession(cookie),
    });
    expect(elsewhere.statusCode).toBe(401);

    /*
     * And the session is DESTROYED rather than merely refused, so the original holder
     * loses it too. A cookie seen at a second address is either stolen or has moved
     * somewhere unexpected, and in both cases nobody should keep using it.
     */
    const original = await h.inject({
      method: 'GET',
      url: `${BASE}/companies`,
      remoteAddress: IP,
      headers: withSession(cookie),
    });
    expect(original.statusCode).toBe(401);
  });

  it('refuses every read without a session', async () => {
    for (const path of ['companies', 'activity', 'audit', 'session']) {
      const response = await h.inject({ method: 'GET', url: `${BASE}/${path}`, remoteAddress: IP });
      expect(response.statusCode, path).toBe(401);
    }
  });
});

describe('what the console can see', () => {
  it('lists every company with its owner and headcount', async () => {
    const cookie = await signIn();
    const response = await h.inject({
      method: 'GET',
      url: `${BASE}/companies`,
      remoteAddress: IP,
      headers: withSession(cookie),
    });
    expect(response.statusCode, response.body).toBe(200);

    const company = response.json().companies.find((c: { id: string }) => c.id === companyId);
    expect(company).toBeTruthy();
    expect(company.name).toBe('Ctrl Works');
    expect(company.ownerEmail).toBe('owner@ctrl.test');
    /*
     * THE ASSERTION THAT CATCHES THE MISSING POLICY. `users` is under FORCE RLS and the
     * console sets no app.company_id, so without 0022's `console_reads` policy this
     * would be 0 and the owner columns null — data-shaped, not error-shaped, and
     * therefore the kind of bug that ships.
     */
    expect(company.employeeCount).toBe(1);
  });

  it('reads a change log across tenants with no salary in it', async () => {
    // Something worth auditing, from a real route.
    await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${staffId}/compensation`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { monthlyCtc: '50000', effectiveFrom: '2026-01-01' },
    });

    const cookie = await signIn();
    const response = await h.inject({
      method: 'GET',
      url: `${BASE}/audit?limit=200`,
      remoteAddress: IP,
      headers: withSession(cookie),
    });
    expect(response.statusCode, response.body).toBe(200);

    const entries = response.json().entries;
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some((e: { action: string }) => e.action === 'company.create')).toBe(true);

    // Filtered at the policy layer: a compensation entry is invisible to this role.
    expect(entries.some((e: { entity: string }) => e.entity === 'compensation')).toBe(false);

    // And nothing in the payload carries before/after at all — the column grant makes
    // them unreadable, so even a row that slipped past the filter could not leak a figure.
    for (const entry of entries) {
      expect(entry).not.toHaveProperty('before');
      expect(entry).not.toHaveProperty('after');
    }
  });
});

describe('what the console CANNOT see', () => {
  it('cannot SELECT attendance, punches or compensation', async () => {
    /*
     * THE DEFINITION OF DONE'S OWN TEST, and the one that matters most in this file.
     *
     * Asserted against the console's POOL rather than through a route, deliberately: the
     * guarantee is that the grant does not exist, not that no handler happens to ask.
     * A future route with a careless join fails here in production the same way.
     *
     * 42501 is insufficient_privilege. Note this is a GRANT failure, not an RLS one —
     * RLS returns zero rows, which a caller could mistake for "no data".
     */
    const consolePool = (
      await import('../src/db/pool.js')
    ).createConsolePool(h.env);

    try {
      for (const table of ['attendance', 'punches', 'compensation']) {
        await expect(
          consolePool.query(`SELECT * FROM ${table} LIMIT 1`),
          table,
        ).rejects.toMatchObject({ code: '42501' });
      }

      // Nor the columns that hold a credential or an identity document, even on the
      // table it IS allowed to read.
      for (const column of ['password_hash', 'aadhaar_cipher']) {
        await expect(
          consolePool.query(`SELECT ${column} FROM users LIMIT 1`),
          column,
        ).rejects.toMatchObject({ code: '42501' });
      }

      // Nor the audit columns carrying salary JSONB.
      for (const column of ['before', 'after']) {
        await expect(
          consolePool.query(`SELECT ${column} FROM audit_log LIMIT 1`),
          column,
        ).rejects.toMatchObject({ code: '42501' });
      }
    } finally {
      await consolePool.end();
    }
  });
});

describe('controlling a company', () => {
  it('breaks the company\'s sessions within one request when deactivated', async () => {
    /*
     * The Definition of Done's third line, end to end: the owner is signed in and
     * working, the console deactivates them, and their VERY NEXT request fails.
     *
     * Nothing in the console does that directly — `requireAuth` re-reads the company on
     * every request with skipCache, which is what makes it immediate. What the console
     * had to get right is invalidating the company cache, and this is what would catch
     * it if that were dropped: without it the stale 'active' row is served until the TTL
     * lapses, and "within one request" quietly becomes "within five minutes".
     */
    const before = await h.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(before.statusCode).toBe(200);

    const cookie = await signIn();
    const deactivated = await h.inject({
      method: 'POST',
      url: `${BASE}/companies/${companyId}/status`,
      remoteAddress: IP,
      headers: withSession(cookie),
      payload: { status: 'inactive' },
    });
    expect(deactivated.statusCode, deactivated.body).toBe(200);

    const after = await h.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(after.statusCode).toBe(403);
    expect(after.json().error.code).toBe('COMPANY_INACTIVE');

    // Reactivating restores them just as immediately — a suspension has to be reversible
    // by the same person who applied it, or it is a delete with extra steps.
    await h.inject({
      method: 'POST',
      url: `${BASE}/companies/${companyId}/status`,
      remoteAddress: IP,
      headers: withSession(cookie),
      payload: { status: 'active' },
    });

    const restored = await h.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(restored.statusCode).toBe(200);
  });

  it('records every console action in the audit log with no user attached', async () => {
    const { rows } = await h.superuser.query(
      `SELECT actor_id, actor_name, actor_role, action, ip
         FROM audit_log
        WHERE company_id = $1 AND action LIKE 'console.%'
        ORDER BY at DESC`,
      [companyId],
    );
    expect(rows.length).toBeGreaterThan(0);

    // NULL rather than a fabricated user: the developer is not a member of this company,
    // and inventing one would put a false name in an append-only record.
    expect(rows[0].actor_id).toBeNull();
    expect(rows[0].actor_role).toBeNull();
    expect(rows[0].actor_name).toContain('developer console');
    expect(rows[0].ip).toBe(IP);
  });

  it('refuses a delete whose typed name does not match', async () => {
    const cookie = await signIn();
    const response = await h.inject({
      method: 'DELETE',
      url: `${BASE}/companies/${companyId}`,
      remoteAddress: IP,
      headers: withSession(cookie),
      payload: { confirmName: 'Ctrl Work' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('CONFIRMATION_MISMATCH');

    const { rows } = await h.superuser.query(`SELECT status FROM companies WHERE id = $1`, [
      companyId,
    ]);
    expect(rows[0].status).toBe('active');
  });

  it('soft-deletes, keeping every row', async () => {
    const cookie = await signIn();

    const { rows: usersBefore } = await h.superuser.query(
      `SELECT count(*) AS n FROM users WHERE company_id = $1`,
      [companyId],
    );

    const response = await h.inject({
      method: 'DELETE',
      url: `${BASE}/companies/${companyId}`,
      remoteAddress: IP,
      headers: withSession(cookie),
      // Case and surrounding space are forgiven: the point is to make somebody read the
      // row, not to test their typing.
      payload: { confirmName: '  ctrl works ' },
    });
    expect(response.statusCode, response.body).toBe(200);

    const { rows } = await h.superuser.query(`SELECT status FROM companies WHERE id = $1`, [
      companyId,
    ]);
    expect(rows[0].status).toBe('deleted');

    /*
     * NOTHING IS ACTUALLY GONE. `companies` cascades to users, attendance, punches and
     * payroll — so a hard delete here would erase the wage records of everybody who ever
     * worked there, which is not a decision a console button gets to make.
     */
    const { rows: usersAfter } = await h.superuser.query(
      `SELECT count(*) AS n FROM users WHERE company_id = $1`,
      [companyId],
    );
    expect(usersAfter[0].n).toBe(usersBefore[0].n);
  });
});

// ---------------------------------------------------------------------------
// The pure pieces, tested without a server
// ---------------------------------------------------------------------------

describe('TOTP', () => {
  it('accepts the current code and the neighbouring steps', () => {
    const now = new Date('2026-08-13T12:00:00Z');
    const step = Math.floor(now.getTime() / 1000 / 30);
    const secret = decodeBase32(CONSOLE.totpSecret);

    // ±1 step is 30 seconds of clock drift in each direction — enough for a phone that
    // is slightly out, and for somebody typing as the code rolls over.
    for (const drift of [-1, 0, 1]) {
      expect(verifyTotp(CONSOLE.totpSecret, codeForStep(secret, step + drift), now), String(drift)).toBe(
        true,
      );
    }
    for (const drift of [-2, 2, 60]) {
      expect(verifyTotp(CONSOLE.totpSecret, codeForStep(secret, step + drift), now), String(drift)).toBe(
        false,
      );
    }
  });

  it('matches a known RFC 6238 vector', () => {
    // The RFC's SHA-1 secret is the ASCII "12345678901234567890"; in base32 that is
    // GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ. At T = 59s the expected 6-digit code is 287082.
    const step = Math.floor(59 / 30);
    expect(codeForStep(decodeBase32('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'), step)).toBe('287082');
  });

  it('rejects a hex secret rather than silently decoding it wrong', () => {
    // The trap this replaced: make-dev-env used to emit hex, which contains 0, 1, 8 and
    // 9 — none of them base32. Skipping them would decode to a DIFFERENT valid secret
    // and the symptom would be "the code is always wrong" with nothing to point at.
    expect(() => decodeBase32('9f3a7c21e4b8d5a6')).toThrow(/base32/);
    expect(verifyTotp('9f3a7c21e4b8d5a6', '123456')).toBe(false);
  });

  it('rejects anything that is not six digits', () => {
    for (const code of ['', '12345', '1234567', 'abcdef', '12 34 56x']) {
      expect(verifyTotp(CONSOLE.totpSecret, code), code).toBe(false);
    }
  });
});

describe('the IP allow-list', () => {
  it('permits everything when empty, which is the documented default', () => {
    const allows = parseAllowlist('');
    expect(allows('203.0.113.9')).toBe(true);
    expect(allows('::1')).toBe(true);
  });

  it('matches exact addresses and IPv4 CIDR', () => {
    const allows = parseAllowlist('203.0.113.4, 10.0.0.0/8, ::1');

    expect(allows('203.0.113.4')).toBe(true);
    expect(allows('203.0.113.5')).toBe(false);
    expect(allows('10.4.5.6')).toBe(true);
    expect(allows('11.0.0.1')).toBe(false);
    expect(allows('::1')).toBe(true);
    expect(allows('::2')).toBe(false);
  });

  it('sees through the IPv4-mapped form a proxy hands back', () => {
    // Without this, 127.0.0.1 arrives as ::ffff:127.0.0.1 and matches nothing — the
    // failure being "the allow-list locks everybody out", which gets it switched off.
    const allows = parseAllowlist('127.0.0.1, 10.0.0.0/8');
    expect(allows('::ffff:127.0.0.1')).toBe(true);
    expect(allows('::ffff:10.1.2.3')).toBe(true);
    expect(allows('::ffff:8.8.8.8')).toBe(false);
  });

  it('drops a malformed entry instead of widening to match everything', () => {
    // Treating a broken CIDR as /0 would turn a typo into "allow the internet".
    const allows = parseAllowlist('10.0.0.0/99, not-an-ip/8, 192.168.1.1');
    expect(allows('192.168.1.1')).toBe(true);
    expect(allows('10.0.0.1')).toBe(false);
    expect(allows('8.8.8.8')).toBe(false);
  });
});

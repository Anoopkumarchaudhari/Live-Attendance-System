/**
 * THE FRAUD THIS FILE EXISTS FOR — migration 0032.
 *
 * Anoop checks in and signs out. On the same phone he signs in as Priya and checks her
 * in, then as Kiran and checks him in. In 'location' mode every one of those punches is
 * genuine as far as the server can tell — a real session, a real fix inside the fence, a
 * real clock — so the only thing they have in common is the handset.
 *
 * What is asserted here is deliberately as much about what the system does NOT do as
 * about what it does:
 *
 *   it does not REFUSE   two people sharing a phone look identical, so the punch records
 *   it does not ACCUSE   the employees named see nothing; the owner is told and decides
 *   it does not NAG      one notification per phone per day, re-raised only when
 *                        somebody new joins it
 *   it does not BREAK    a failure inside the check can never cost anybody a punch
 *
 * Every punch below goes through the real route and the real drain, in the company's
 * default mode. Nothing here switches the face check on: this is the protection for the
 * companies that never do.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONSOLE, latestOtpFor, startHarness, type Harness } from './helpers/harness.js';
import { drainOnce } from '../src/offline/syncWorker.js';
import { codeForStep, decodeBase32 } from '../src/services/totp.service.js';
import { createConsolePool } from '../src/db/pool.js';

let h: Harness;
let companyId = '';
let companyCode = '';
let ownerId = '';
let ownerToken = '';

const PASSWORD = 'a-sufficiently-long-password';

interface Person {
  id: string;
  token: string;
  name: string;
  email: string;
}
const anoop: Person = { id: '', token: '', name: 'Anoop Kumar', email: 'anoop@onephone.test' };
const priya: Person = { id: '', token: '', name: 'Priya Menon', email: 'priya@onephone.test' };
const kiran: Person = { id: '', token: '', name: 'Kiran Rao', email: 'kiran@onephone.test' };
/** The control: somebody who only ever uses her own phone. */
const meera: Person = { id: '', token: '', name: 'Meera Nair', email: 'meera@onephone.test' };

/** The shared handset's cookie value, captured from the first punch made on it. */
let phoneA = '';

const as = (token: string) => ({ authorization: `Bearer ${token}` });

/**
 * A punch, optionally carrying a device cookie — which is the entire difference between
 * "the same phone" and "another phone" as far as the server is concerned.
 */
const punch = (token: string, direction: 'in' | 'out', device?: string) =>
  h.inject({
    method: 'POST',
    url: `/api/attendance/check-${direction}`,
    headers: as(token),
    ...(device ? { cookies: { la_device: device } } : {}),
    payload: {
      // 'location' mode, as onboarding leaves a company: no face, no photograph.
      photoKey: null,
      coords: { lat: 15.4909, lng: 73.8278, accuracy: 8 },
      clientEventId: crypto.randomUUID(),
      punchedAt: new Date().toISOString(),
      // Always sent, so the file does not pass before the half-day cutoff and fail after
      // it. The route discards a reason for a lateness that did not happen.
      lateReason: 'Fixture punch, whatever the clock says when this suite runs.',
    },
  });

const signIn = (person: Person, device?: string) =>
  h.inject({
    method: 'POST',
    url: '/api/auth/login/employee',
    ...(device ? { cookies: { la_device: device } } : {}),
    payload: { email: person.email, password: PASSWORD, companyCode },
  });

/**
 * Makes sure every queued punch is in PostgreSQL before an assertion reads it.
 *
 * The route's own flush is fire-and-forget, so a punch may or may not have landed by the
 * time `inject` resolves. Draining is idempotent against that flush — whichever of the
 * two applies the row second finds it already there — and it returns only once the row
 * is committed.
 */
const settle = () => drainOnce({ db: h.outbox, pool: h.pool });

/** Read as the superuser, so RLS cannot hide a row the test is asserting is absent. */
async function flaggedUserIds(): Promise<string[]> {
  const { rows } = await h.superuser.query<{ user_id: string }>(
    `SELECT user_id FROM suspicious_punches WHERE company_id = $1 ORDER BY punched_at`,
    [companyId],
  );
  return rows.map((row) => row.user_id);
}

interface StoredRow {
  id: string;
  user_id: string;
  kind: string;
  title: string;
  body: string;
  url: string;
  read_at: Date | null;
  data: {
    workDate: string;
    device: string;
    people: { userId: string; name: string; punches?: { type: string; at: string }[] }[];
  };
}

async function stored(kind: string): Promise<StoredRow[]> {
  const { rows } = await h.superuser.query<StoredRow>(
    `SELECT id, user_id, kind, title, body, url, read_at, data
       FROM notifications WHERE company_id = $1 AND kind = $2 ORDER BY created_at`,
    [companyId, kind],
  );
  return rows;
}

const bell = async (token: string): Promise<number> =>
  (await h.inject({ method: 'GET', url: '/api/me/notices', headers: as(token) })).json().unread;

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'One Phone Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@onephone.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@onephone.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@onephone.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@onephone.test'),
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
    `SELECT id FROM companies WHERE name = 'One Phone Works'`,
  );
  companyId = rows[0].id;

  const { rows: owner } = await h.superuser.query(
    `SELECT id, password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
    [companyId],
  );
  ownerId = owner[0].id;

  // The fence has to accept the coordinates the punches use. The MODE is left exactly
  // as onboarding set it — 'location' — because that is the mode this feature is for.
  await h.superuser.query(
    `UPDATE attendance_rules
        SET geofence_lat = 15.4909, geofence_lng = 73.8278, geofence_radius_m = 500,
            geofence_strict = false
      WHERE company_id = $1`,
    [companyId],
  );

  for (const person of [anoop, priya, kiran, meera]) {
    const { rows: created } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash)
       VALUES ($1, 'employee', 'pending', $2, $3, $4) RETURNING id`,
      [companyId, person.name, person.email, owner[0].password_hash],
    );
    person.id = created[0].id;

    const approved = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${person.id}/approve`,
      headers: as(ownerToken),
      payload: { joiningDate: '2026-01-01' },
    });
    expect(approved.statusCode, approved.body).toBe(200);

    // No device cookie, so each of these four sign-ins is its own "phone".
    const login = await signIn(person);
    expect(login.statusCode, login.body).toBe(200);
    person.token = login.json().accessToken;
  }
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

// ---------------------------------------------------------------------------

describe('the premise', () => {
  it('the company is in location mode, where the session is the whole identity', async () => {
    const { rows } = await h.superuser.query<{ require_face_punch: boolean }>(
      `SELECT require_face_punch FROM attendance_rules WHERE company_id = $1`,
      [companyId],
    );
    // If this ever becomes true the face check is what refuses the punches below, and
    // every assertion about flagging passes or fails for a reason this file is not about.
    expect(rows[0]?.require_face_punch).toBe(false);
  });
});

describe('which phone a punch came from', () => {
  it('gives a browser with no identity one, and writes it on the punch', async () => {
    const res = await punch(anoop.token, 'in');
    expect(res.statusCode, res.body).toBe(201);

    const cookie = res.cookies.find((c) => c.name === 'la_device');
    expect(cookie, 'the punch response must set the device cookie').toBeDefined();
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.path).toBe('/api');
    phoneA = cookie?.value ?? '';

    await settle();
    const { rows } = await h.superuser.query<{ device_hash: string | null }>(
      `SELECT device_hash FROM punches WHERE user_id = $1`,
      [anoop.id],
    );
    expect(rows).toHaveLength(1);
    // The column has existed since 0001 and was NULL on every row ever written.
    expect(rows[0]?.device_hash).toMatch(/^[0-9a-f]{32}$/);
    // A hash, not the cookie: nothing in the database can be matched to a cookie jar.
    expect(phoneA).not.toContain(rows[0]?.device_hash ?? 'x');
  });

  it('says nothing about one account on one phone', async () => {
    expect(await flaggedUserIds()).toEqual([]);
    expect(await stored('shared_device_punch')).toEqual([]);
    expect(await bell(ownerToken)).toBe(0);
  });
});

describe('THE FRAUD: a second account on the same phone', () => {
  it('still records the punch — it flags, it does not refuse', async () => {
    const res = await punch(priya.token, 'in', phoneA);
    expect(res.statusCode, res.body).toBe(201);
    // Already known, so the busiest response in the app carries no Set-Cookie.
    expect(res.cookies.some((c) => c.name === 'la_device')).toBe(false);

    await settle();
    const { rows } = await h.superuser.query(
      `SELECT 1 FROM punches WHERE user_id = $1`,
      [priya.id],
    );
    expect(rows).toHaveLength(1);
  });

  it('flags BOTH punches, not only the one that tipped it over', async () => {
    // Anoop's check-in was unremarkable when it was written and is half of the question
    // now. Flagging only Priya's would point at one of two people for something that
    // takes both.
    expect((await flaggedUserIds()).sort()).toEqual([anoop.id, priya.id].sort());
  });

  it('stores ONE notification, for the owner, naming both', async () => {
    const rows = await stored('shared_device_punch');
    expect(rows).toHaveLength(1);

    const alert = rows[0];
    expect(alert?.user_id).toBe(ownerId);
    expect(alert?.title).toBe('One phone recorded attendance for 2 people');
    expect(alert?.body).toContain('Anoop Kumar and Priya Menon');
    // Where tapping the push lands: the owner's Notifications screen.
    expect(alert?.url).toBe('/owner/announcements');
    expect(alert?.read_at).toBeNull();
    expect(alert?.data.people.map((p) => p.name)).toEqual(['Anoop Kumar', 'Priya Menon']);
    // A short tag for the phone, never the stored hash.
    expect(alert?.data.device).toMatch(/^[0-9a-f]{6}$/);
  });

  it("shows it on the owner's bell and in their list", async () => {
    expect(await bell(ownerToken)).toBe(1);

    const list = await h.inject({
      method: 'GET',
      url: '/api/me/notifications',
      headers: as(ownerToken),
    });
    expect(list.statusCode, list.body).toBe(200);
    const body = list.json();
    // Punch times are drawn in the COMPANY's zone, so it travels with the rows.
    expect(body.timezone).toBe('Asia/Kolkata');
    expect(body.notifications).toHaveLength(1);
    expect(body.notifications[0].readAt).toBeNull();
    expect(body.notifications[0].data.people[0].punches).toEqual([
      { type: 'in', at: expect.any(String) },
    ]);
  });

  it('does not show it to the employees it names', async () => {
    // A flag is a question the owner has not asked yet. A screen that told somebody
    // "you are under suspicion" first would be the app making the accusation itself.
    for (const person of [anoop, priya]) {
      const list = await h.inject({
        method: 'GET',
        url: '/api/me/notifications',
        headers: as(person.token),
      });
      expect(list.statusCode, list.body).toBe(200);
      expect(list.json().notifications).toEqual([]);
      expect(await bell(person.token)).toBe(0);
    }
  });

  it('cannot be marked read — or probed for — by anybody but its recipient', async () => {
    const id = (await stored('shared_device_punch'))[0]?.id;
    const res = await h.inject({
      method: 'POST',
      url: `/api/me/notifications/${id}/read`,
      headers: as(anoop.token),
    });
    // 404, the same answer an id that does not exist gets.
    expect(res.statusCode, res.body).toBe(404);
    expect((await stored('shared_device_punch'))[0]?.read_at).toBeNull();

    const malformed = await h.inject({
      method: 'POST',
      url: '/api/me/notifications/not-a-uuid/read',
      headers: as(ownerToken),
    });
    expect(malformed.statusCode, malformed.body).toBe(404);
  });
});

describe('one notification per phone per day', () => {
  it('drops off the bell when the owner marks it read', async () => {
    const id = (await stored('shared_device_punch'))[0]?.id;
    const res = await h.inject({
      method: 'POST',
      url: `/api/me/notifications/${id}/read`,
      headers: as(ownerToken),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await bell(ownerToken)).toBe(0);

    // Reading the alert does not clear the flags behind it. One is "the owner was
    // told"; the other is "these punches were questionable".
    expect(await flaggedUserIds()).toHaveLength(2);
  });

  it('a THIRD account rewrites the same row and marks it unread again', async () => {
    const res = await punch(kiran.token, 'in', phoneA);
    expect(res.statusCode, res.body).toBe(201);
    await settle();

    const rows = await stored('shared_device_punch');
    // Not a second row saying "3 people" beside the one saying "2 people".
    expect(rows).toHaveLength(1);
    expect(rows[0]?.title).toBe('One phone recorded attendance for 3 people');
    expect(rows[0]?.data.people.map((p) => p.name)).toEqual([
      'Anoop Kumar',
      'Priya Menon',
      'Kiran Rao',
    ]);
    expect(rows[0]?.read_at).toBeNull();
    expect(await bell(ownerToken)).toBe(1);
  });

  it('a later punch by somebody ALREADY named is flagged without re-raising it', async () => {
    const marked = await h.inject({
      method: 'POST',
      url: '/api/me/notifications/read',
      headers: as(ownerToken),
    });
    expect(marked.statusCode, marked.body).toBe(200);
    expect(marked.json().marked).toBe(1);

    const res = await punch(anoop.token, 'out', phoneA);
    expect(res.statusCode, res.body).toBe(201);
    await settle();

    // The check-out is flagged like every other punch from that phone today...
    expect(await flaggedUserIds()).toHaveLength(4);

    const alert = (await stored('shared_device_punch'))[0];
    // ...and the detail is brought up to date...
    expect(alert?.data.people.find((p) => p.userId === anoop.id)?.punches).toHaveLength(2);
    // ...but an owner who has read "3 people" does not have it bounce back unread
    // every time one of those three goes home.
    expect(alert?.read_at).not.toBeNull();
    expect(await bell(ownerToken)).toBe(0);
  });
});

describe('what is NOT flagged', () => {
  it('somebody on their own phone', async () => {
    const res = await punch(meera.token, 'in');
    expect(res.statusCode, res.body).toBe(201);
    await settle();

    expect(await flaggedUserIds()).not.toContain(meera.id);
    expect(await stored('shared_device_punch')).toHaveLength(1);
  });

  it('a forged device cookie is neither trusted nor refused', async () => {
    // Naming the shared phone without its signature must not attach Meera to it, and
    // must not cost her the punch either.
    const forged = `${phoneA.split('.')[0]}.${'A'.repeat(43)}`;
    const res = await punch(meera.token, 'out', forged);
    expect(res.statusCode, res.body).toBe(201);
    // She is handed a real identity, so her next request is recognisable.
    const fresh = res.cookies.find((c) => c.name === 'la_device');
    expect(fresh?.value).toBeDefined();
    expect(fresh?.value).not.toBe(phoneA);

    await settle();
    expect(await flaggedUserIds()).not.toContain(meera.id);
  });
});

describe('the sign-in half: the same pattern, before any punch exists', () => {
  let phoneB = '';
  /** Anoop's session on that phone, so signing out really revokes it. */
  let refreshB = '';

  it('keeps the refresh token as the first cookie and adds the device after it', async () => {
    const login = await signIn(anoop);
    expect(login.statusCode, login.body).toBe(200);
    anoop.token = login.json().accessToken;

    expect(login.cookies[0]?.name).toBe('la_refresh');
    refreshB = login.cookies[0]?.value ?? '';
    const device = login.cookies.find((c) => c.name === 'la_device');
    expect(device?.httpOnly).toBe(true);
    phoneB = device?.value ?? '';
    expect(phoneB).not.toBe('');
  });

  it('says nothing about the first account on a phone', async () => {
    expect(await stored('shared_device_login')).toEqual([]);
  });

  it('SIGNING OUT DOES NOT CLEAR THE DEVICE — the fraud is a sequence of sign-outs', async () => {
    const out = await h.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { la_refresh: refreshB, la_device: phoneB },
    });
    expect(out.statusCode, out.body).toBe(200);
    // The session cookies go; the device cookie is not mentioned at all, so the browser
    // keeps it.
    expect(out.cookies.some((c) => c.name === 'la_device')).toBe(false);
  });

  it('tells the owner when a second staff account signs in on that phone', async () => {
    const login = await signIn(priya, phoneB);
    // The sign-in itself succeeds: two colleagues sharing a handset look exactly the same.
    expect(login.statusCode, login.body).toBe(200);
    priya.token = login.json().accessToken;

    const rows = await stored('shared_device_login');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.user_id).toBe(ownerId);
    expect(rows[0]?.title).toBe('One phone signed in to 2 accounts');
    expect(rows[0]?.data.people.map((p) => p.name).sort()).toEqual([
      'Anoop Kumar',
      'Priya Menon',
    ]);
    expect(rows[0]?.read_at).toBeNull();
  });

  it('records the phone against both sessions', async () => {
    const { rows } = await h.superuser.query<{ device_hash: string | null }>(
      `SELECT DISTINCT ON (user_id) device_hash
         FROM refresh_sessions
        WHERE user_id = ANY($1::uuid[])
        ORDER BY user_id, issued_at DESC`,
      [[anoop.id, priya.id]],
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.device_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(rows[0]?.device_hash).toBe(rows[1]?.device_hash);
  });

  it('does not re-raise it when the two hand the phone back and forth', async () => {
    await h.inject({ method: 'POST', url: '/api/me/notifications/read', headers: as(ownerToken) });

    const login = await signIn(anoop, phoneB);
    expect(login.statusCode, login.body).toBe(200);
    anoop.token = login.json().accessToken;

    const rows = await stored('shared_device_login');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.read_at).not.toBeNull();
  });
});

describe('the developer console report', () => {
  const BASE = `/api/ctrl/${CONSOLE.path}`;
  /** Pinned: a console session is bound to the address it was issued to. */
  const IP = '10.99.0.7';
  let cookie = '';

  beforeAll(async () => {
    const step = Math.floor(Date.now() / 1000 / 30);
    const response = await h.inject({
      method: 'POST',
      url: `${BASE}/login`,
      remoteAddress: IP,
      payload: {
        username: CONSOLE.username,
        password: CONSOLE.password,
        code: codeForStep(decodeBase32(CONSOLE.totpSecret), step),
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    const session = response.cookies.find((c) => c.name === 'la_ctrl');
    cookie = `la_ctrl=${session?.value ?? ''}`;
  });

  it('is behind the console sign-in like everything else there', async () => {
    for (const url of [`${BASE}/suspicious`, `${BASE}/suspicious/${companyId}`]) {
      const res = await h.inject({ method: 'GET', url, remoteAddress: IP });
      expect(res.statusCode, url).toBe(401);
    }
  });

  it('lists the company with how many punches were flagged', async () => {
    const res = await h.inject({
      method: 'GET',
      url: `${BASE}/suspicious`,
      remoteAddress: IP,
      headers: { cookie },
    });
    expect(res.statusCode, res.body).toBe(200);

    const body = res.json();
    expect(body.days).toBe(30);
    const company = body.companies.find((c: { id: string }) => c.id === companyId);
    expect(company).toMatchObject({
      name: 'One Phone Works',
      // Anoop in and out, Priya in, Kiran in — all from one handset.
      suspiciousPunches: 4,
      employees: 3,
      devices: 1,
    });
    expect(body.total).toBe(4);
  });

  it('names the employees, and who each shared a phone with', async () => {
    const res = await h.inject({
      method: 'GET',
      url: `${BASE}/suspicious/${companyId}`,
      remoteAddress: IP,
      headers: { cookie },
    });
    expect(res.statusCode, res.body).toBe(200);

    const body = res.json();
    expect(body.company.name).toBe('One Phone Works');
    expect(body.total).toBe(4);
    expect(body.employees).toHaveLength(3);

    // Most flagged first: Anoop has two punches from the phone, the others one each.
    expect(body.employees[0]).toMatchObject({
      name: 'Anoop Kumar',
      email: anoop.email,
      suspiciousPunches: 2,
      days: 1,
      devices: 1,
      sharedWith: ['Kiran Rao', 'Priya Menon'],
    });
    // Meera only ever used her own phone, and is not on this report at all.
    expect(body.employees.map((e: { name: string }) => e.name)).not.toContain('Meera Nair');

    expect(body.incidents).toHaveLength(1);
    expect(body.incidents[0].people).toHaveLength(3);
    expect(body.incidents[0].device).toMatch(/^[0-9a-f]{6}$/);
  });

  it('answers a company it has never heard of with 404, not a blank report', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
      const res = await h.inject({
        method: 'GET',
        url: `${BASE}/suspicious/${id}`,
        remoteAddress: IP,
        headers: { cookie },
      });
      expect(res.statusCode, id).toBe(404);
    }
  });

  it('CANNOT read when in the day a flagged punch happened, or the alert itself', async () => {
    /*
     * Asserted against the console's own role rather than through a route, for the
     * reason devConsole.test.ts gives: the guarantee is that the grant does not exist,
     * not that no handler happens to ask.
     */
    const consolePool = createConsolePool(h.env);
    try {
      // What it IS allowed: who, and which day.
      const allowed = await consolePool.query(
        `SELECT user_id, work_date FROM suspicious_punches WHERE company_id = $1`,
        [companyId],
      );
      expect(allowed.rows).toHaveLength(4);

      // The time, the foreign key into the punch log, and the lazy way round both.
      for (const column of ['punched_at', 'punch_id', '*']) {
        await expect(
          consolePool.query(`SELECT ${column} FROM suspicious_punches LIMIT 1`),
          column,
        ).rejects.toMatchObject({ code: '42501' });
      }

      // And the stored notification, which names employees in its `data`.
      await expect(
        consolePool.query(`SELECT id FROM notifications LIMIT 1`),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await consolePool.end();
    }
  });
});

describe('the check can never cost anybody a punch', () => {
  it('records the punch even when the flag table is unusable', async () => {
    /*
     * The failure being modelled is a bug or a half-applied migration inside the check.
     * Everything in applyPunchRecord shares one transaction, and the drain marks a
     * non-transient failure as a broken row it will never retry — so without the
     * savepoint this punch would be permanently lost to a fraud check.
     */
    await h.superuser.query(`ALTER TABLE suspicious_punches RENAME TO suspicious_punches_broken`);

    try {
      const res = await punch(kiran.token, 'out', phoneA);
      expect(res.statusCode, res.body).toBe(201);

      const drained = await settle();
      expect(drained.failed).toBe(0);

      const { rows } = await h.superuser.query(
        `SELECT punch_type FROM punches WHERE user_id = $1 ORDER BY punched_at`,
        [kiran.id],
      );
      expect(rows.map((r) => r.punch_type)).toEqual(['in', 'out']);

      const failed = h.outbox
        .prepare(`SELECT count(*) AS n FROM outbox WHERE status = 'failed'`)
        .get() as { n: number };
      expect(failed.n).toBe(0);
    } finally {
      await h.superuser.query(`ALTER TABLE suspicious_punches_broken RENAME TO suspicious_punches`);
    }
  });
});

describe('one card about one phone, not two', () => {
  /*
   * The complaint this exists for, exactly as it was made: an owner looked at the alerts
   * and saw "one phone signed in to 2 accounts" and, under it, "one phone recorded
   * attendance for 2 people" — the same two names, the same phone, the same minute.
   * The sign-in is the early warning for the punch; once the punch alert says everything
   * it did, it is withdrawn.
   *
   * Two people nobody above has used, on a phone nobody above has used, so nothing here
   * moves a count an earlier block asserted on.
   */
  const dev: Person = { id: '', token: '', name: 'Dev Shah', email: 'dev@onephone.test' };
  const lata: Person = { id: '', token: '', name: 'Lata Iyer', email: 'lata@onephone.test' };
  let phoneC = '';

  const naming = async (kind: string, name: string) =>
    (await stored(kind)).filter((row) => row.data.people.some((p) => p.name === name));

  beforeAll(async () => {
    const { rows: owner } = await h.superuser.query<{ password_hash: string }>(
      `SELECT password_hash FROM users WHERE id = $1`,
      [ownerId],
    );
    for (const person of [dev, lata]) {
      const { rows: created } = await h.superuser.query(
        `INSERT INTO users (company_id, role, status, name, email, password_hash)
         VALUES ($1, 'employee', 'pending', $2, $3, $4) RETURNING id`,
        [companyId, person.name, person.email, owner[0]?.password_hash],
      );
      person.id = created[0].id;
      const approved = await h.inject({
        method: 'POST',
        url: `/api/owner/employees/${person.id}/approve`,
        headers: as(ownerToken),
        payload: { joiningDate: '2026-01-01' },
      });
      expect(approved.statusCode, approved.body).toBe(200);
    }

    // Dev signs in on a phone with no identity yet, and is handed one...
    const first = await signIn(dev);
    expect(first.statusCode, first.body).toBe(200);
    dev.token = first.json().accessToken;
    phoneC = first.cookies.find((c) => c.name === 'la_device')?.value ?? '';
    expect(phoneC).not.toBe('');

    // ...and Lata signs in on that same phone straight after.
    const second = await signIn(lata, phoneC);
    expect(second.statusCode, second.body).toBe(200);
    lata.token = second.json().accessToken;
  });

  it('starts with the sign-in alert — the earliest the pattern is visible', async () => {
    const rows = await naming('shared_device_login', 'Dev Shah');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data.people.map((p) => p.name).sort()).toEqual(['Dev Shah', 'Lata Iyer']);
  });

  it('keeps it while only ONE of them has punched: it still knows something', async () => {
    const res = await punch(dev.token, 'in', phoneC);
    expect(res.statusCode, res.body).toBe(201);
    await settle();

    // One account on one phone is nothing to report, so there is no punch alert yet...
    expect(await naming('shared_device_punch', 'Dev Shah')).toEqual([]);
    // ...and the sign-in alert is the only place the owner is told about Lata.
    expect(await naming('shared_device_login', 'Dev Shah')).toHaveLength(1);
  });

  it('withdraws it once the punch alert names everybody it did', async () => {
    const res = await punch(lata.token, 'in', phoneC);
    expect(res.statusCode, res.body).toBe(201);
    await settle();

    const punched = await naming('shared_device_punch', 'Dev Shah');
    expect(punched).toHaveLength(1);
    expect(punched[0]?.data.people.map((p) => p.name)).toEqual(['Dev Shah', 'Lata Iyer']);

    // The same two names on the same phone are now ONE card, not two.
    expect(await naming('shared_device_login', 'Dev Shah')).toEqual([]);
  });

  it("leaves another phone's sign-in alert alone", async () => {
    // Anoop and Priya signed in on phone B and never punched from it. Nothing has
    // overtaken that alert, so it stands.
    expect(await naming('shared_device_login', 'Anoop Kumar')).toHaveLength(1);
  });

  it('does not raise it again when the same two sign in to check out', async () => {
    // The evening: one signs in after the other on the shared phone, as they did in the
    // morning. The owner already has this, with the times, on the punch alert.
    const login = await signIn(dev, phoneC);
    expect(login.statusCode, login.body).toBe(200);

    expect(await naming('shared_device_login', 'Dev Shah')).toEqual([]);
    expect(await naming('shared_device_punch', 'Dev Shah')).toHaveLength(1);
  });
});

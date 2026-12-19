/**
 * Subscriptions (0036) — the services a company pays for, the login for each, and when
 * each runs out.
 *
 * What is pinned here:
 *
 *   - the saved PASSWORD is encrypted at rest, absent from every list and every history
 *     entry, and readable only one at a time, by the owner, with the read recorded
 *   - an edit KEEPS the password unless it is asked to remove or replace it
 *   - a RENEWAL moves the expiry forward and is kept as history; the same renewal sent
 *     twice is recorded once
 *   - none of it is visible to another company, to staff, or to a delegate — however
 *     much that delegate was granted
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runSubscriptionReminders } from '../src/jobs/subscriptionReminders.job.js';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;

const PASSWORD = 'a-sufficiently-long-password';

interface Owner {
  companyId: string;
  ownerId: string;
  token: string;
}

let alpha: Owner;
let beta: Owner;
/** The company's own today, as the list reports it — every expiry below counts from it. */
let today: string;

async function signUpOwner(companyName: string, email: string): Promise<Owner> {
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
    `SELECT c.id AS company_id, u.id AS user_id
       FROM companies c JOIN users u ON u.company_id = c.id
      WHERE c.name = $1 AND u.role = 'owner'`,
    [companyName],
  );
  return {
    companyId: rows[0].company_id as string,
    ownerId: rows[0].user_id as string,
    token: complete.json().accessToken as string,
  };
}

const as = (owner: Owner | string) => ({
  authorization: `Bearer ${typeof owner === 'string' ? owner : owner.token}`,
});

/** A calendar day `days` from `from`, by the date's digits — never through local time. */
function addDays(from: string, days: number): string {
  const date = new Date(`${from}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

interface Listed {
  id: string;
  name: string;
  provider: string | null;
  loginUrl: string | null;
  username: string | null;
  hasPassword: boolean;
  price: string | null;
  currency: string;
  billingCycle: string;
  purchaseDate: string | null;
  expiryDate: string | null;
  daysLeft: number | null;
  autoRenew: boolean;
  notes: string | null;
  lastRenewedOn: string | null;
  renewalCount: number;
  updatedAt: string | null;
}

const list = async (owner: Owner) => {
  const res = await h.inject({
    method: 'GET',
    url: '/api/owner/subscriptions',
    headers: as(owner),
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { today: string; subscriptions: Listed[] };
};

const create = (owner: Owner, payload: Record<string, unknown>) =>
  h.inject({ method: 'POST', url: '/api/owner/subscriptions', headers: as(owner), payload });

const created = async (owner: Owner, payload: Record<string, unknown>): Promise<Listed> => {
  const res = await create(owner, payload);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().subscription as Listed;
};

const edit = (owner: Owner, id: string, payload: Record<string, unknown>) =>
  h.inject({
    method: 'PUT',
    url: `/api/owner/subscriptions/${id}`,
    headers: as(owner),
    payload,
  });

const reveal = (owner: Owner | string, id: string) =>
  h.inject({
    method: 'POST',
    url: `/api/owner/subscriptions/${id}/password`,
    headers: as(owner),
  });

const renew = (owner: Owner, id: string, payload: Record<string, unknown>) =>
  h.inject({
    method: 'POST',
    url: `/api/owner/subscriptions/${id}/renew`,
    headers: as(owner),
    payload,
  });

const renewals = (owner: Owner, id: string) =>
  h.inject({
    method: 'GET',
    url: `/api/owner/subscriptions/${id}/renewals`,
    headers: as(owner),
  });

const audit = async (owner: Owner, action: string) => {
  const res = await h.inject({
    method: 'GET',
    url: `/api/owner/audit?action=${action}`,
    headers: as(owner),
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().entries as {
    entityId: string | null;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  }[];
};

/** Everything a full form sends, for a subscription that is in force. */
const full = (overrides: Record<string, unknown> = {}) => ({
  name: 'Google Workspace',
  provider: 'Google',
  loginUrl: 'admin.google.com',
  username: 'admin@letterworks.in',
  password: 'S3cret pass phrase ',
  price: '1,499.50',
  currency: 'inr',
  billingCycle: 'yearly',
  purchaseDate: addDays(today, -300),
  expiryDate: addDays(today, 65),
  autoRenew: false,
  notes: 'Recovery code 7731-0042',
  ...overrides,
});

beforeAll(async () => {
  h = await startHarness();
  alpha = await signUpOwner('Subscription Works', 'owner@subscriptions.test');
  beta = await signUpOwner('Other Subscriptions', 'owner@other-subscriptions.test');
  today = (await list(alpha)).today;
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

describe('adding a subscription', () => {
  it('saves every field, and tidies what people actually type', async () => {
    const sub = await created(alpha, full());

    expect(sub).toMatchObject({
      name: 'Google Workspace',
      provider: 'Google',
      // A bare address gets its scheme, so the console can render it as a link.
      loginUrl: 'https://admin.google.com/',
      username: 'admin@letterworks.in',
      hasPassword: true,
      // "1,499.50" is how the amount is written here; it is stored as the number.
      price: '1499.50',
      currency: 'INR',
      billingCycle: 'yearly',
      expiryDate: addDays(today, 65),
      daysLeft: 65,
      renewalCount: 0,
      lastRenewedOn: null,
      updatedAt: null,
    });
    // The list says THAT there is a password, never what it is.
    expect(sub).not.toHaveProperty('password');
  });

  it('needs nothing but a name, and stores the blanks as nothing', async () => {
    const sub = await created(alpha, {
      name: 'Antivirus',
      provider: '',
      loginUrl: '',
      username: '  ',
      price: '',
      purchaseDate: '',
      expiryDate: null,
      notes: '',
    });
    expect(sub).toMatchObject({
      provider: null,
      loginUrl: null,
      username: null,
      hasPassword: false,
      price: null,
      currency: 'INR',
      billingCycle: 'yearly',
      purchaseDate: null,
      expiryDate: null,
      daysLeft: null,
      notes: null,
    });
  });

  it('refuses a link that is not a web address — it is rendered as one', async () => {
    for (const loginUrl of ['javascript:alert(1)', 'data:text/html,hi', 'ftp://files.test']) {
      const res = await create(alpha, full({ name: `Bad link ${loginUrl}`, loginUrl }));
      expect(res.statusCode, `${loginUrl}: ${res.body}`).toBe(400);
    }
    // A port is not a scheme.
    const ported = await created(
      alpha,
      full({ name: 'Router', loginUrl: 'router.local:8443/admin' }),
    );
    expect(ported.loginUrl).toBe('https://router.local:8443/admin');
  });

  it('refuses a blank name, a negative price and an expiry before the purchase', async () => {
    const cases = [
      full({ name: '   ' }),
      full({ price: '-10' }),
      full({ purchaseDate: addDays(today, 10), expiryDate: addDays(today, 5) }),
      full({ billingCycle: 'weekly' }),
      // Retired in 0037 — "every 3 months" says it now.
      full({ billingCycle: 'quarterly' }),
      full({ billingCycle: 'monthly', billingInterval: 0 }),
      full({ billingCycle: 'monthly', billingInterval: 100 }),
      full({ billingCycle: 'yearly', billingInterval: 1.5 }),
      full({ billingCycle: 'yearly', billingInterval: '' }),
      full({ currency: 'RUPEES' }),
    ];
    for (const payload of cases) {
      const res = await create(alpha, payload);
      expect(res.statusCode, res.body).toBe(400);
    }
  });

  it('bills every N months or every N years, and counts nothing for the termless', async () => {
    const twoMonthly = await created(
      alpha,
      full({ name: 'Every two months', billingCycle: 'monthly', billingInterval: '2' }),
    );
    expect(twoMonthly).toMatchObject({ billingCycle: 'monthly', billingInterval: 2 });

    const threeYearly = await created(
      alpha,
      full({ name: 'Three-year domain', billingCycle: 'yearly', billingInterval: 3 }),
    );
    expect(threeYearly).toMatchObject({ billingCycle: 'yearly', billingInterval: 3 });

    // A count left over from the box is not kept for a cycle that has no term.
    const outright = await created(
      alpha,
      full({ name: 'Bought outright', billingCycle: 'one_time', billingInterval: 5 }),
    );
    expect(outright).toMatchObject({ billingCycle: 'one_time', billingInterval: 1 });

    const metered = await created(alpha, {
      name: 'Cloud usage',
      billingCycle: 'pay_per_use',
      billingInterval: 7,
      price: '2000',
    });
    expect(metered).toMatchObject({
      billingCycle: 'pay_per_use',
      billingInterval: 1,
      expiryDate: null,
      daysLeft: null,
    });

    // An edit can change the count, and switching away from a term resets it.
    const edited = await edit(alpha, threeYearly.id, {
      ...full({ name: 'Three-year domain', billingCycle: 'yearly', billingInterval: 2 }),
      password: undefined,
    });
    expect(edited.json().subscription.billingInterval).toBe(2);
    const switched = await edit(alpha, threeYearly.id, {
      ...full({ name: 'Three-year domain', billingCycle: 'pay_per_use', billingInterval: 2 }),
      password: undefined,
    });
    expect(switched.json().subscription).toMatchObject({
      billingCycle: 'pay_per_use',
      billingInterval: 1,
    });
  });

  it('lists the soonest to run out first, and the ones that never do last', async () => {
    const expired = await created(
      alpha,
      full({ name: 'Lapsed domain', expiryDate: addDays(today, -3), purchaseDate: null }),
    );
    const soon = await created(
      alpha,
      full({ name: 'Due hosting', expiryDate: addDays(today, 2), purchaseDate: null }),
    );

    const { subscriptions } = await list(alpha);
    const order = subscriptions.map((s) => s.id);

    expect(order.indexOf(expired.id)).toBeLessThan(order.indexOf(soon.id));
    expect(subscriptions.find((s) => s.id === expired.id)?.daysLeft).toBe(-3);
    // Every subscription with no expiry comes after every one that has one.
    const firstUndated = subscriptions.findIndex((s) => s.expiryDate === null);
    expect(subscriptions.slice(firstUndated).every((s) => s.expiryDate === null)).toBe(true);
  });
});

describe('the saved password', () => {
  it('is encrypted in the database, not stored as typed', async () => {
    const sub = await created(
      alpha,
      full({ name: 'Encrypted check', password: 'plain-text-canary' }),
    );
    const { rows } = await h.superuser.query(
      `SELECT password_enc FROM subscriptions WHERE id = $1`,
      [sub.id],
    );
    const stored = rows[0].password_enc as Buffer;
    expect(stored.length).toBeGreaterThan(28); // IV + tag + ciphertext
    expect(stored.toString('utf8')).not.toContain('plain-text-canary');
  });

  it('is given back to the owner on request, and the request is recorded', async () => {
    const sub = await created(alpha, full({ name: 'Reveal me' }));

    const res = await reveal(alpha, sub.id);
    expect(res.statusCode, res.body).toBe(200);
    // Exactly as typed, trailing space included — it was not trimmed.
    expect(res.json().password).toBe('S3cret pass phrase ');
    expect(res.headers['cache-control']).toBe('no-store');

    const views = await audit(alpha, 'subscription.password.view');
    expect(views.some((e) => e.entityId === sub.id)).toBe(true);
  });

  it('is null for a subscription that has none', async () => {
    const sub = await created(alpha, { name: 'No login here' });
    const res = await reveal(alpha, sub.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().password).toBeNull();
  });

  it('never appears in the list or in the change history', async () => {
    await created(alpha, full({ name: 'Canary', password: 'never-in-a-list-9931' }));

    const listed = await h.inject({
      method: 'GET',
      url: '/api/owner/subscriptions',
      headers: as(alpha),
    });
    expect(listed.body).not.toContain('never-in-a-list-9931');

    const history = await h.inject({
      method: 'GET',
      url: '/api/owner/audit?limit=200',
      headers: as(alpha),
    });
    expect(history.body).not.toContain('never-in-a-list-9931');
    expect(history.body).not.toContain('S3cret pass phrase');
    // Nor the username, nor the notes — where people write recovery codes.
    expect(history.body).not.toContain('admin@letterworks.in');
    expect(history.body).not.toContain('7731-0042');
  });

  it('is kept by an edit that does not mention it, and removed or replaced on request', async () => {
    const sub = await created(alpha, full({ name: 'Edit target' }));
    const { password: _omit, ...withoutPassword } = full({
      name: 'Edit target',
      provider: 'Google India',
    });

    // Absent: kept.
    const kept = await edit(alpha, sub.id, withoutPassword);
    expect(kept.statusCode, kept.body).toBe(200);
    expect(kept.json().subscription.provider).toBe('Google India');
    expect(kept.json().subscription.hasPassword).toBe(true);
    expect(kept.json().subscription.updatedAt).not.toBeNull();
    expect((await reveal(alpha, sub.id)).json().password).toBe('S3cret pass phrase ');

    // A new one: replaced.
    await edit(alpha, sub.id, { ...withoutPassword, password: 'brand-new-password' });
    expect((await reveal(alpha, sub.id)).json().password).toBe('brand-new-password');

    // Null: removed.
    const removed = await edit(alpha, sub.id, { ...withoutPassword, password: null });
    expect(removed.json().subscription.hasPassword).toBe(false);
    expect((await reveal(alpha, sub.id)).json().password).toBeNull();

    const updates = (await audit(alpha, 'subscription.update')).filter(
      (e) => e.entityId === sub.id,
    );
    expect(updates.map((e) => e.after?.password)).toEqual(
      expect.arrayContaining(['replaced', 'removed']),
    );
  });
});

describe('renewing', () => {
  it('moves the expiry forward, updates the price and keeps the history', async () => {
    const sub = await created(alpha, full({ name: 'Domain', expiryDate: addDays(today, 10) }));
    const newExpiry = addDays(today, 375);

    const res = await renew(alpha, sub.id, {
      renewedOn: today,
      newExpiry,
      price: '899',
      notes: 'Paid by company card',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().subscription).toMatchObject({
      expiryDate: newExpiry,
      daysLeft: 375,
      price: '899.00',
      lastRenewedOn: today,
      renewalCount: 1,
    });

    const history = await renewals(alpha, sub.id);
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json().renewals).toEqual([
      expect.objectContaining({
        renewedOn: today,
        previousExpiry: addDays(today, 10),
        newExpiry,
        price: '899.00',
        currency: 'INR',
        notes: 'Paid by company card',
        renewedBy: 'Ravi Sharma',
      }),
    ]);
  });

  it('leaves the price alone when the renewal does not give one', async () => {
    const sub = await created(alpha, full({ name: 'Keep price', price: '500' }));
    const res = await renew(alpha, sub.id, {
      renewedOn: today,
      newExpiry: addDays(today, 400),
      price: '',
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().subscription.price).toBe('500.00');
  });

  it('records the same renewal once, however many times it is sent', async () => {
    const sub = await created(
      alpha,
      full({ name: 'Double click', expiryDate: addDays(today, 5) }),
    );
    const payload = { renewedOn: today, newExpiry: addDays(today, 370) };

    // At once, the way a double click sends them: the row lock queues the second.
    const [first, second] = await Promise.all([
      renew(alpha, sub.id, payload),
      renew(alpha, sub.id, payload),
    ]);
    const codes = [first.statusCode, second.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    const refused = first.statusCode === 409 ? first : second;
    expect(refused.json().error.code).toBe('RENEWAL_NOT_FORWARD');

    expect((await renewals(alpha, sub.id)).json().renewals).toHaveLength(1);
  });

  it('refuses a new expiry that is not after the renewal day', async () => {
    const sub = await created(alpha, full({ name: 'Backwards' }));
    const res = await renew(alpha, sub.id, { renewedOn: today, newExpiry: today });
    expect(res.statusCode, res.body).toBe(400);
  });

  it('refuses a new expiry before the purchase, when there was no expiry to compare', async () => {
    const sub = await created(
      alpha,
      full({ name: 'Undated', expiryDate: null, purchaseDate: addDays(today, 30) }),
    );
    const res = await renew(alpha, sub.id, {
      renewedOn: today,
      newExpiry: addDays(today, 10),
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.code).toBe('RENEWAL_BEFORE_PURCHASE');
  });
});

describe('deleting', () => {
  it('removes the subscription and its renewals, and the history says which it was', async () => {
    const sub = await created(alpha, full({ name: 'Going away' }));
    await renew(alpha, sub.id, { renewedOn: today, newExpiry: addDays(today, 500) });

    const res = await h.inject({
      method: 'DELETE',
      url: `/api/owner/subscriptions/${sub.id}`,
      headers: as(alpha),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await list(alpha)).subscriptions.map((s) => s.id)).not.toContain(sub.id);

    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM subscription_renewals WHERE subscription_id = $1`,
      [sub.id],
    );
    expect(rows[0].n).toBe(0);

    const entries = await audit(alpha, 'subscription.delete');
    expect(entries[0]?.before).toEqual({ name: 'Going away' });

    // Twice is a 404, not a second success.
    const again = await h.inject({
      method: 'DELETE',
      url: `/api/owner/subscriptions/${sub.id}`,
      headers: as(alpha),
    });
    expect(again.statusCode).toBe(404);
  });
});

describe('being told one is about to run out', () => {
  const alertsFor = async (name: string) => {
    const { rows } = await h.superuser.query<{
      user_id: string;
      read_at: Date | null;
      data: { stage: string };
    }>(
      `SELECT user_id, read_at, data FROM notifications
        WHERE kind = 'subscription_expiry' AND title LIKE $1 || ' %'`,
      [name],
    );
    return rows;
  };

  it('tells the owner once per stage, and stops when it is renewed', async () => {
    const domain = await created(alpha, {
      name: 'Alert domain',
      expiryDate: addDays(today, 20),
    });

    await runSubscriptionReminders(h.pool, new Date());
    const [first, ...more] = await alertsFor('Alert domain');
    expect(more).toHaveLength(0);
    expect(first).toMatchObject({ user_id: alpha.ownerId, read_at: null, data: { stage: 'month' } });

    // Read, and the same stage the next time: it stays read.
    await h.superuser.query(`UPDATE notifications SET read_at = now() WHERE title LIKE 'Alert domain %'`);
    await runSubscriptionReminders(h.pool, new Date());
    expect((await alertsFor('Alert domain'))[0]?.read_at).not.toBeNull();

    // A fortnight later it is inside the week: the same row, unread again.
    await runSubscriptionReminders(h.pool, new Date(Date.now() + 14 * 24 * 60 * 60 * 1000));
    const closer = await alertsFor('Alert domain');
    expect(closer).toHaveLength(1);
    expect(closer[0]).toMatchObject({ read_at: null, data: { stage: 'week' } });

    // Paid for: off the bell there and then, not tomorrow morning.
    const paid = await renew(alpha, domain.id, {
      renewedOn: today,
      newExpiry: addDays(today, 385),
    });
    expect(paid.statusCode, paid.body).toBeLessThan(300);
    expect(await alertsFor('Alert domain')).toHaveLength(0);
  });

  it('lists it on the dashboard, with the date marked on the calendar', async () => {
    const soon = addDays(today, 3);
    await created(alpha, { name: 'Dashboard domain', expiryDate: soon });
    const res = await h.inject({
      method: 'GET',
      url: `/api/owner/dashboard?from=${today}&to=${soon}`,
      headers: as(alpha),
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as {
      areas: string[] | null;
      attention: { subscriptions: { expired: number; dueSoon: number } };
      renewals: { date: string; name: string }[];
    };
    expect(body.areas).toBeNull();
    expect(body.attention.subscriptions.dueSoon).toBeGreaterThan(0);
    expect(body.renewals).toContainEqual(
      expect.objectContaining({ date: soon, name: 'Dashboard domain' }),
    );
  });
});

describe('who can see them', () => {
  it('never shows one company the subscriptions of another', async () => {
    const mine = await created(alpha, full({ name: 'Alpha only' }));

    expect((await list(beta)).subscriptions).toEqual([]);
    expect((await reveal(beta, mine.id)).statusCode).toBe(404);
    expect((await renewals(beta, mine.id)).statusCode).toBe(404);
    expect((await edit(beta, mine.id, full({ name: 'Taken over' }))).statusCode).toBe(404);
    expect(
      (await renew(beta, mine.id, { renewedOn: today, newExpiry: addDays(today, 900) }))
        .statusCode,
    ).toBe(404);
    const del = await h.inject({
      method: 'DELETE',
      url: `/api/owner/subscriptions/${mine.id}`,
      headers: as(beta),
    });
    expect(del.statusCode).toBe(404);

    // Untouched, for the company it belongs to.
    const still = (await list(alpha)).subscriptions.find((s) => s.id === mine.id);
    expect(still?.name).toBe('Alpha only');
  });

  /**
   * The policy, asked directly — these rows are logins to the company's accounts. Staff
   * and other companies see none. A delegate's viewer role reads them since 0038 (the
   * route guard decides which delegate) and changes none.
   */
  it('shows both tables to the owner and a delegate, and to no other role', async () => {
    const visibleTo = async (companyId: string, role: string, table: string) => {
      const client = await h.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `SELECT set_config('app.company_id', $1, true),
                  set_config('app.user_id', $2, true),
                  set_config('app.role', $3, true)`,
          [companyId, alpha.ownerId, role],
        );
        const { rows } = await client.query(`SELECT count(*)::int AS n FROM ${table}`);
        return rows[0].n as number;
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
      }
    };

    // Reading is all the viewer role gets: its DELETE matches nothing (rolled back anyway).
    {
      const client = await h.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `SELECT set_config('app.company_id', $1, true),
                  set_config('app.user_id', $2, true),
                  set_config('app.role', 'viewer', true)`,
          [alpha.companyId, alpha.ownerId],
        );
        expect((await client.query(`DELETE FROM subscriptions`)).rowCount).toBe(0);
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
      }
    }

    for (const table of ['subscriptions', 'subscription_renewals']) {
      expect(await visibleTo(alpha.companyId, 'owner', table)).toBeGreaterThan(0);
      expect(await visibleTo(alpha.companyId, 'viewer', table)).toBe(
        await visibleTo(alpha.companyId, 'owner', table),
      );
      expect(await visibleTo(alpha.companyId, 'employee', table)).toBe(0);
      expect(await visibleTo(beta.companyId, 'owner', table)).toBe(0);
    }
  });

  it('reaches a delegate only as far as the owner granted — view, then change', async () => {
    const DELEGATE_PASSWORD = 'delegate-password-long-enough';

    /** Creates a delegate on alpha with the given access, signs them in, returns the token. */
    const delegate = async (
      email: string,
      permissions: string[],
      writePermissions: string[] = [],
    ): Promise<string> => {
      const grant = await h.inject({
        method: 'POST',
        url: '/api/owner/permissions',
        headers: as(alpha),
        payload: {
          name: email,
          email,
          password: DELEGATE_PASSWORD,
          permissions,
          writePermissions,
        },
      });
      expect(grant.statusCode, grant.body).toBe(201);

      const first = await h.inject({
        method: 'POST',
        url: '/api/auth/login/delegate',
        payload: { email, password: DELEGATE_PASSWORD },
      });
      expect(first.statusCode, first.body).toBe(200);
      const second = await h.inject({
        method: 'POST',
        url: '/api/auth/login/delegate/verify',
        payload: { email, code: latestOtpFor(h, email), mfaToken: first.json().mfaToken },
      });
      expect(second.statusCode, second.body).toBe(200);
      return second.json().accessToken as string;
    };

    const someone = (await list(alpha)).subscriptions[0];
    if (!someone) throw new Error('the fixture has no subscription');

    // Every other screen, at full change access — and still not this one.
    const elsewhere = await delegate(
      'everything-else@subscriptions.test',
      ['dashboard', 'employees', 'attendance', 'live', 'salary', 'requests', 'holidays'],
      ['employees', 'attendance', 'requests', 'holidays'],
    );
    const refused = await h.inject({
      method: 'GET',
      url: '/api/owner/subscriptions',
      headers: as(elsewhere),
    });
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json().error.code).toBe('NOT_PERMITTED');
    expect((await reveal(elsewhere, someone.id)).statusCode).toBe(403);

    /*
     * VIEW opens the list — the database lets the viewer role read it since 0038 — but
     * not a saved password. Revealing one is a POST, so it needs change access: "may look
     * at what we pay for" is not "may log in to it".
     */
    const viewer = await delegate('views@subscriptions.test', ['subscriptions']);
    const read = await h.inject({
      method: 'GET',
      url: '/api/owner/subscriptions',
      headers: as(viewer),
    });
    expect(read.statusCode, read.body).toBe(200);
    expect(
      (read.json().subscriptions as { id: string }[]).some((sub) => sub.id === someone.id),
    ).toBe(true);
    const peek = await reveal(viewer, someone.id);
    expect(peek.statusCode, peek.body).toBe(403);
    expect(peek.json().error.code).toBe('READ_ONLY_ACCOUNT');

    // VIEW & CHANGE reveals it, and the reveal is recorded under the delegate's name.
    const manager = await delegate(
      'manages@subscriptions.test',
      ['subscriptions'],
      ['subscriptions'],
    );
    const shown = await reveal(manager, someone.id);
    expect(shown.statusCode, shown.body).toBe(200);

    const { rows: trail } = await h.superuser.query<{
      actor_id: string;
      actor_name: string;
      delegate_id: string | null;
    }>(
      `SELECT a.actor_id, a.actor_name, a.delegate_id
         FROM audit_log a
        WHERE a.company_id = $1 AND a.action = 'subscription.password.view'
          AND a.delegate_id = (SELECT id FROM delegates WHERE email = $2)`,
      [alpha.companyId, 'manages@subscriptions.test'],
    );
    expect(trail).toHaveLength(1);
    // The owner's authority (every *_by references users), the delegate's hand.
    expect(trail[0]?.actor_id).toBe(alpha.ownerId);
    expect(trail[0]?.actor_name).toBe('manages@subscriptions.test (Designate Owner)');
  });

  it('refuses a request with no session', async () => {
    expect(
      (await h.inject({ method: 'GET', url: '/api/owner/subscriptions' })).statusCode,
    ).toBe(401);
  });
});

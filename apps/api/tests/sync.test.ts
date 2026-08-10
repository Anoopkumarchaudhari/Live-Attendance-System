/**
 * Phase 4 Definition of Done.
 *
 *   - Stop the Postgres container, punch 10 times, all return 201, all in the outbox
 *   - Restart it -> all 10 land within one sync interval, EXACTLY ONCE
 *   - Replaying the same client_event_id creates no duplicate
 *   - GET /api/sync/status reports outbox depth and last success
 *
 * The container is genuinely stopped rather than stubbed. Pool connect timeouts,
 * half-open sockets and ECONNREFUSED are the failure modes that matter here, and a
 * thrown fake error does not reproduce any of them.
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainOnce } from '../src/offline/syncWorker.js';
import { deriveFromPunches } from '../src/offline/intents.js';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;
let token = '';
let companyId = '';
let userId = '';

const PASSWORD = 'a-sufficiently-long-password';

beforeAll(async () => {
  h = await startHarness();

  // A company with an approved owner, who is also an employee and can punch.
  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Sync Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@sync.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@sync.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@sync.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@sync.test'),
    },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });
  token = complete.json().accessToken;

  const { rows } = await h.superuser.query(
    `SELECT c.id AS company_id, u.id AS user_id
       FROM companies c JOIN users u ON u.company_id = c.id
      WHERE c.name = 'Sync Works' AND u.role = 'owner'`,
  );
  companyId = rows[0].company_id;
  userId = rows[0].user_id;

  /*
   * FACE ATTENDANCE OFF for this fixture.
   *
   * 0013 made it the default, so a company provisioned through real onboarding now
   * requires a photo before anybody can punch. This file is about offline durability —
   * that a punch survives PostgreSQL being stopped and drains correctly afterwards —
   * and a face check is not part of that question. Leaving it on would fail every
   * punch here with FACE_ENROLMENT_REQUIRED and prove nothing about syncing.
   */
  await h.superuser.query(
    `UPDATE attendance_rules SET require_face_punch = false WHERE company_id = $1`,
    [companyId],
  );
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

function punchBody(overrides: Record<string, unknown> = {}) {
  return {
    photoKey: null,
    coords: { lat: 15.5, lng: 73.8, accuracy: 12 },
    clientEventId: randomUUID(),
    punchedAt: new Date().toISOString(),
    /*
     * These punches are stamped with the clock the suite happens to run on, and a
     * check-in after the half-day cutoff needs a reason. Sending one unconditionally is
     * what the app does too, and it is discarded when the punch turns out to be
     * punctual — so this file no longer passes before 09:15 and fails after it.
     */
    lateReason: 'Fixture punch, whatever the clock says when this suite runs.',
    ...overrides,
  };
}

async function punch(type: 'in' | 'out', body = punchBody()) {
  return h.inject({
    method: 'POST',
    url: `/api/attendance/check-${type}`,
    headers: { authorization: `Bearer ${token}` },
    payload: body,
  });
}

// ---------------------------------------------------------------------------

describe('deriveFromPunches is a pure function of the punch set', () => {
  // §4.4: derivation converges regardless of arrival order, which is what makes
  // out-of-order drains safe.
  const base = '2026-07-29T';

  it('pairs ins with outs and sums only completed intervals', () => {
    const derived = deriveFromPunches([
      { punch_type: 'in', punched_at: `${base}09:00:00Z` },
      { punch_type: 'out', punched_at: `${base}13:00:00Z` },
      { punch_type: 'in', punched_at: `${base}14:00:00Z` },
      { punch_type: 'out', punched_at: `${base}18:00:00Z` },
    ]);
    expect(derived.workedMinutes).toBe(480);
    expect(derived.firstIn).toBe(`${base}09:00:00.000Z`);
    expect(derived.lastOut).toBe(`${base}18:00:00.000Z`);
    expect(derived.liveStatus).toBe('checked_out');
  });

  it('produces the same result whatever order the punches arrive in', () => {
    const punches = [
      { punch_type: 'in' as const, punched_at: `${base}09:00:00Z` },
      { punch_type: 'out' as const, punched_at: `${base}13:00:00Z` },
      { punch_type: 'in' as const, punched_at: `${base}14:00:00Z` },
    ];
    const forwards = deriveFromPunches(punches);
    const backwards = deriveFromPunches([...punches].reverse());
    expect(backwards).toEqual(forwards);
    // Trailing unpaired 'in' means still on the clock.
    expect(forwards.liveStatus).toBe('live');
    expect(forwards.workedMinutes).toBe(240);
  });

  it('ignores a stray out rather than counting negative time', () => {
    const derived = deriveFromPunches([
      { punch_type: 'out', punched_at: `${base}09:00:00Z` },
      { punch_type: 'in', punched_at: `${base}10:00:00Z` },
      { punch_type: 'out', punched_at: `${base}12:00:00Z` },
    ]);
    expect(derived.workedMinutes).toBe(120);
  });
});

describe('punches are durable before the response returns', () => {
  it('reaches PostgreSQL directly while the database is up', async () => {
    const res = await punch('in');
    expect(res.statusCode, res.body).toBe(201);

    // The fire-and-forget flush is not awaited by the handler, so give it a beat.
    await new Promise((r) => setTimeout(r, 300));

    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM punches WHERE user_id = $1`,
      [userId],
    );
    expect(rows[0].n).toBe(1);
  });

  it('refuses a punch whose device clock is a week out', async () => {
    const res = await punch(
      'in',
      punchBody({ punchedAt: new Date(Date.now() + 7 * 86_400_000).toISOString() }),
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('CLOCK_SKEW');
  });
});

describe('THE DoD: ten punches with PostgreSQL stopped', () => {
  const eventIds: string[] = [];

  it('accepts all ten with 201 while the database is down', async () => {
    await h.stopDatabase();

    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) {
      const id = randomUUID();
      eventIds.push(id);
      const res = await punch(i % 2 === 0 ? 'in' : 'out', punchBody({ clientEventId: id }));
      statuses.push(res.statusCode);
      if (res.statusCode !== 201) {
        throw new Error(`punch ${i} returned ${res.statusCode}: ${res.body}`);
      }
      expect(res.json().queued).toBe(true);
    }

    expect(statuses).toEqual(Array(10).fill(201));
  }, 120_000);

  it('has all ten sitting in the outbox as pending', async () => {
    const pending = h.outbox
      .prepare(`SELECT client_event_id FROM outbox WHERE status = 'pending'`)
      .all() as { client_event_id: string }[];

    const queued = new Set(pending.map((r) => r.client_event_id));
    for (const id of eventIds) expect(queued.has(id)).toBe(true);
  });

  it('reports the backlog through /api/sync/status', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/sync/status',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().outboxDepth).toBeGreaterThanOrEqual(10);
    expect(res.json().state).toBe('pending');
  });

  it('drains all ten exactly once when the database comes back', async () => {
    await h.startDatabase();

    // Clear the exponential backoff the failed flushes accumulated — the same thing
    // the "Retry now" button does.
    h.outbox.prepare(`UPDATE outbox SET next_attempt_at = 0 WHERE status = 'pending'`).run();

    const result = await drainOnce({ db: h.outbox, pool: h.pool });
    expect(result.failed).toBe(0);

    const remaining = h.outbox
      .prepare(`SELECT count(*) AS n FROM outbox WHERE status = 'pending'`)
      .get() as { n: number };
    expect(remaining.n).toBe(0);

    // EXACTLY ONCE: one punch row per client_event_id, no duplicates.
    const { rows } = await h.superuser.query(
      `SELECT client_event_id, count(*)::int AS n
         FROM punches WHERE client_event_id = ANY($1) GROUP BY client_event_id`,
      [eventIds],
    );
    expect(rows).toHaveLength(10);
    expect(rows.every((r) => r.n === 1)).toBe(true);
  }, 180_000);

  it('reports synced afterwards, with a last-success timestamp', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/sync/status',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.json().outboxDepth).toBe(0);
    expect(res.json().state).toBe('synced');
    expect(res.json().lastSuccessAt).toBeTruthy();
  });

  it('derives the attendance row from the whole punch set, not the last one', async () => {
    const { rows } = await h.superuser.query(
      `SELECT first_in, last_out, live_status,
              (SELECT count(*)::int FROM punches p WHERE p.attendance_id = a.id) AS punches
         FROM attendance a WHERE a.user_id = $1`,
      [userId],
    );
    expect(rows).toHaveLength(1);
    // One from the online test plus the ten queued ones.
    expect(rows[0].punches).toBe(11);
    expect(rows[0].first_in).toBeTruthy();
  });
});

describe('idempotency', () => {
  it('does not double-punch when the same clientEventId is replayed', async () => {
    const id = randomUUID();
    const body = punchBody({ clientEventId: id });

    const first = await punch('in', body);
    const second = await punch('in', body);

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.json().duplicate).toBe(true);

    await new Promise((r) => setTimeout(r, 300));
    await drainOnce({ db: h.outbox, pool: h.pool });

    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM punches WHERE client_event_id = $1`,
      [id],
    );
    expect(rows[0].n).toBe(1);
  });

  it('treats a 23505 during drain as success, not failure', async () => {
    // Simulates the crash window: the row reached PostgreSQL but the outbox was
    // never marked synced. On replay the unique index rejects it, and that must
    // resolve to 'synced' — the punch is there — rather than retrying forever.
    const id = randomUUID();
    await punch('in', punchBody({ clientEventId: id }));
    await new Promise((r) => setTimeout(r, 300));
    await drainOnce({ db: h.outbox, pool: h.pool });

    h.outbox
      .prepare(`UPDATE outbox SET status = 'pending', next_attempt_at = 0 WHERE client_event_id = ?`)
      .run(id);

    const result = await drainOnce({ db: h.outbox, pool: h.pool });
    expect(result.failed).toBe(0);

    const row = h.outbox
      .prepare(`SELECT status FROM outbox WHERE client_event_id = ?`)
      .get(id) as { status: string };
    expect(row.status).toBe('synced');

    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM punches WHERE client_event_id = $1`,
      [id],
    );
    expect(rows[0].n).toBe(1);
  });
});

describe('the drain worker', () => {
  it('marks an unknown intent failed rather than retrying it forever', async () => {
    // A permanent failure must not block the company's backlog. The per-row fallback
    // is what isolates it.
    h.outbox
      .prepare(
        `INSERT INTO outbox
           (company_id, user_id, role, intent, payload, client_event_id,
            status, next_attempt_at, created_at)
         VALUES (?, ?, 'owner', 'intent.that.does.not.exist', '{}', ?, 'pending', 0, ?)`,
      )
      .run(companyId, userId, randomUUID(), Date.now());

    // A good row behind the bad one, to prove the backlog still moves.
    const goodId = randomUUID();
    await punch('out', punchBody({ clientEventId: goodId }));

    const result = await drainOnce({ db: h.outbox, pool: h.pool });
    expect(result.failed).toBe(1);

    const stuck = h.outbox
      .prepare(`SELECT count(*) AS n FROM outbox WHERE status = 'pending'`)
      .get() as { n: number };
    expect(stuck.n).toBe(0);

    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM punches WHERE client_event_id = $1`,
      [goodId],
    );
    expect(rows[0].n).toBe(1);
  });

  it('surfaces a permanently failed row as an error state, not a backlog', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/sync/status',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.json().failed).toBeGreaterThan(0);
    expect(res.json().state).toBe('error');
  });

  it('replays inside the right tenant context', async () => {
    // The outbox carries company_id precisely because a replay without it would set
    // no app.company_id, match zero rows under RLS, and lose the punch silently.
    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM punches p
         JOIN users u ON u.id = p.user_id
        WHERE p.company_id <> u.company_id`,
    );
    expect(rows[0].n).toBe(0);
  });
});

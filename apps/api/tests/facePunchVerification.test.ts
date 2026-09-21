/**
 * THE ATTACK THIS FILE EXISTS FOR.
 *
 * Anoop gives Priya his password. Priya signs in as Anoop on her own phone and taps
 * check in. Everything else about that punch is genuine — a real session, a real
 * device, a real location, a real clock — so nothing except the face can tell the
 * difference between Anoop arriving and Priya pretending he did.
 *
 * Before this, two separate things let it through:
 *
 *   1. `require_face_punch` defaulted to false, so most companies had no check at all.
 *   2. Even with it on, the server searched the whole roster and recorded attendance
 *      for whoever won — so Priya's face marked PRIYA present from Anoop's account,
 *      and Anoop's day stayed empty. It never asked whether the face was the account
 *      holder's.
 *
 * So the cases below are deliberately about the ways a check can be present and still
 * not be a control: skippable by sending less, satisfied by the wrong person, or
 * decided by the client.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';
import { drainOnce } from '../src/offline/syncWorker.js';
import { VERIFY_THRESHOLD } from '../src/services/face.service.js';

let h: Harness;
let companyId = '';
/** `require_face_punch` as onboarding left it, before this file turns the rule on. */
let defaultRequiresFace: boolean | null = null;
let companyCode = '';
let ownerToken = '';

const PASSWORD = 'a-sufficiently-long-password';
const anoop = { id: '', token: '' };
const priya = { id: '', token: '' };

/**
 * Two descriptors that are definitively different people, and one that is definitively
 * the same person as the first.
 *
 * Built rather than sampled: the arithmetic under test is cosine similarity, so what
 * matters is that one pair scores above VERIFY_THRESHOLD and the other well below it.
 * Orthogonal halves give a similarity of 0 between people, which is unambiguous.
 */
const LENGTH = 128;

function faceOf(person: 'anoop' | 'priya'): number[] {
  // Anoop's energy is entirely in the first half of the vector, Priya's in the second.
  const offset = person === 'anoop' ? 0 : LENGTH / 2;
  return Array.from({ length: LENGTH }, (_, i) =>
    i >= offset && i < offset + LENGTH / 2 ? 1 : 0,
  );
}

/**
 * The same face again, as a camera would see it on a LATER frame: close, not identical.
 *
 * `nth` picks which frame. Two captures of one motionless person never produce the same
 * bytes — lighting, pose and sensor noise all move the embedding — and that is exactly
 * what the replay check relies on, so the fixtures have to model it rather than handing
 * back one canned vector. Every variant still scores far above VERIFY_THRESHOLD against
 * the enrolled template, because it is the same person.
 */
function faceOfAgain(person: 'anoop' | 'priya', nth = 1): number[] {
  return faceOf(person).map((v, i) => v + (i % 7) * 0.01 * nth);
}

/**
 * A well-formed punch photo key for this company.
 *
 * The route checks the SHAPE and the tenant prefix, not that an object exists — the
 * presigned URL is what limits what a client can write, this is what limits what it can
 * claim. So a synthesised key exercises the real path without a bucket.
 */
const photoKeyFor = (companyIdValue: string) =>
  `punches/${companyIdValue}/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.jpg`;

const punch = (
  token: string,
  direction: 'in' | 'out',
  face?: { descriptor: number[]; similarity?: number; liveness?: number; antispoof?: number },
  options: { photoKey?: string | null } = {},
) =>
  h.inject({
    method: 'POST',
    url: `/api/attendance/check-${direction}`,
    headers: { authorization: `Bearer ${token}` },
    payload: {
      /*
       * A photo BY DEFAULT, because that is what the app does — the scanner captures
       * one on every punch it commits. The tests that care about its absence pass
       * `photoKey: null` explicitly, so a check-in with no evidence is now something a
       * test has to ask for rather than the shape every other case quietly inherits.
       */
      photoKey: options.photoKey === undefined ? photoKeyFor(companyId) : options.photoKey,
      coords: { lat: 15.4909, lng: 73.8278, accuracy: 8 },
      clientEventId: crypto.randomUUID(),
      punchedAt: new Date().toISOString(),
      /*
       * ALWAYS SENT, because these punches happen at whatever time the suite runs and
       * a check-in after the company's half-day cutoff is refused without one. The app
       * behaves identically: it asks, then sends what it was given.
       *
       * It costs nothing on a punch that turns out to be punctual — the route discards
       * a reason for a lateness that did not happen — so this makes the file
       * time-of-day independent rather than passing before lunch and failing after it.
       */
      lateReason: 'Fixture punch, whatever the clock says when this suite runs.',
      ...(face
        ? {
            face: {
              descriptor: face.descriptor,
              // The client's OWN claim, deliberately set to a perfect score even when
              // the face is wrong — see the test that relies on it.
              similarity: face.similarity ?? 1,
              liveness: face.liveness ?? 1,
              antispoof: face.antispoof ?? 1,
            },
          }
        : {}),
    },
  });

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Face Guard Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@faceguard.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@faceguard.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@faceguard.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@faceguard.test'),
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
    `SELECT id FROM companies WHERE name = 'Face Guard Works'`,
  );
  companyId = rows[0].id;

  const { rows: owner } = await h.superuser.query(
    `SELECT password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
    [companyId],
  );

  // Read BEFORE the update below overwrites it: this company came through the real
  // onboarding endpoint, so what it holds at this instant is the default under test.
  const { rows: asCreated } = await h.superuser.query<{ require_face_punch: boolean }>(
    `SELECT require_face_punch FROM attendance_rules WHERE company_id = $1`,
    [companyId],
  );
  defaultRequiresFace = asCreated[0]?.require_face_punch ?? null;

  // The geofence has to accept the coordinates the punches use, or every case here
  // fails on location before it ever reaches the face.
  //
  // 'face' mode is SWITCHED ON HERE, as an owner would on the Rules page. Since 0028 a
  // new company starts in 'location' mode, and every case below is about what the face
  // check does once it is on — left at the default, none of them would reach it.
  await h.superuser.query(
    `UPDATE attendance_rules
        SET geofence_lat = 15.4909, geofence_lng = 73.8278, geofence_radius_m = 500,
            geofence_strict = false, require_face_punch = true
      WHERE company_id = $1`,
    [companyId],
  );

  for (const [key, person] of [
    ['anoop', anoop],
    ['priya', priya],
  ] as const) {
    const { rows: created } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash)
       VALUES ($1, 'employee', 'pending', $2, $3, $4) RETURNING id`,
      [companyId, key === 'anoop' ? 'Anoop Kumar' : 'Priya Menon', `${key}@faceguard.test`, owner[0].password_hash],
    );
    person.id = created[0].id;

    const approved = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${person.id}/approve`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { joiningDate: '2026-01-01' },
    });
    expect(approved.statusCode, approved.body).toBe(200);

    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email: `${key}@faceguard.test`, password: PASSWORD, companyCode },
    });
    expect(login.statusCode, login.body).toBe(200);
    person.token = login.json().accessToken;
  }

  // Both enrol their own face, through the real endpoint.
  for (const [key, person] of [
    ['anoop', anoop],
    ['priya', priya],
  ] as const) {
    const res = await h.inject({
      method: 'POST',
      url: '/api/me/face/enrol',
      headers: { authorization: `Bearer ${person.token}` },
      payload: { descriptor: faceOf(key), consent: true },
    });
    expect(res.statusCode, res.body).toBe(200);
  }
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

// ---------------------------------------------------------------------------

describe('the premise', () => {
  it('the two fixture faces really are different people', () => {
    // If this ever stops holding, every refusal below passes for the wrong reason.
    const dot = faceOf('anoop').reduce((sum, v, i) => sum + v * (faceOf('priya')[i] ?? 0), 0);
    expect(dot).toBe(0);
    expect(VERIFY_THRESHOLD).toBeGreaterThan(0.5);
  });
});

describe("THE ATTACK: Priya punches using Anoop's account", () => {
  it("REFUSES when Priya's face is sent to Anoop's session", async () => {
    const res = await punch(anoop.token, 'in', { descriptor: faceOf('priya') });

    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.code).toBe('FACE_MISMATCH');
    expect(res.json().error.message).toContain('Face does not match');
  });

  it('records NOTHING when it refuses', async () => {
    // The refusal has to be a refusal. A 422 returned after the row was written would
    // be a message, not a control.
    const { rows } = await h.superuser.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM punches WHERE user_id = $1`,
      [anoop.id],
    );
    expect(rows[0]?.n).toBe(0);
  });

  it("does NOT mark PRIYA present either — the old behaviour", async () => {
    /*
     * This is the case the previous implementation got wrong in a way nobody would
     * have noticed. It searched the whole roster and recorded attendance for whoever
     * the face matched, so Priya's face on Anoop's session marked PRIYA present.
     * Her day filled in from somebody else's phone, and Anoop's stayed empty.
     */
    const { rows } = await h.superuser.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM punches WHERE user_id = $1`,
      [priya.id],
    );
    expect(rows[0]?.n).toBe(0);
  });

  it('CANNOT be defeated by sending no face at all', async () => {
    // The obvious bypass: if a missing face meant "no check applies", every attacker
    // would simply omit the field. Enrolment is what makes the check mandatory.
    const res = await punch(anoop.token, 'in');

    expect(res.statusCode, res.body).toBe(428);
    expect(res.json().error.code).toBe('FACE_CHECK_REQUIRED');
  });

  it("CANNOT be defeated by the client claiming a perfect score", async () => {
    /*
     * The device reports `similarity: 1` here while sending Priya's embedding. Under
     * the old design that number was the answer; now it is only a claim, and the
     * server measures for itself. A tampered client that lies about the score gets
     * exactly as far as an honest one.
     */
    const res = await punch(anoop.token, 'in', {
      descriptor: faceOf('priya'),
      similarity: 1,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('FACE_MISMATCH');
  });
});

describe('the honest path still works', () => {
  it('accepts Anoop punching with his own face', async () => {
    const res = await punch(anoop.token, 'in', { descriptor: faceOfAgain('anoop') });

    // 201: the punch is durable in the SQLite outbox by the time this returns, which
    // is what invariant 3 promises. It reaches PostgreSQL on the next drain.
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().accepted).toBe(true);
    // The name comes back so the screen can show whose day was marked.
    expect(res.json().identified?.name).toBe('Anoop Kumar');
    // Server-measured, not the 1 the client claimed.
    expect(res.json().identified?.similarity).toBeGreaterThanOrEqual(VERIFY_THRESHOLD);

    await drainOnce({ db: h.outbox, pool: h.pool });
  });

  it('records it against ANOOP, with the SERVER’s own measurement', async () => {
    const { rows } = await h.superuser.query<{
      user_id: string;
      face_verified: boolean | null;
      face_similarity: string | null;
    }>(
      `SELECT user_id, face_verified, face_similarity FROM punches WHERE user_id = $1`,
      [anoop.id],
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]?.user_id).toBe(anoop.id);
    // TRUE, not null: the server compared rather than taking the client's word.
    expect(rows[0]?.face_verified).toBe(true);
    expect(Number(rows[0]?.face_similarity)).toBeGreaterThanOrEqual(VERIFY_THRESHOLD);
  });

  it('lets Priya punch on her own account, unaffected', async () => {
    const res = await punch(priya.token, 'in', { descriptor: faceOfAgain('priya') });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().identified?.name).toBe('Priya Menon');
  });
});

/**
 * WHAT A MATCHING FACE STILL DOES NOT PROVE.
 *
 * Matching the template proves the embedding came from Anoop's face. It does not prove
 * it came from Anoop's face JUST NOW — the same bytes, captured once and re-sent every
 * morning, match exactly as well. That is the cheapest remaining way to punch as
 * somebody else, and unlike the attack above it needs no resemblance to the victim at
 * all, only one recording of a scan that worked.
 *
 * These run after the honest path on purpose: the scan it committed is the one being
 * replayed here, which is the real shape of the attack rather than a fixture of it.
 */
describe('a matching face is not enough on its own', () => {
  it('REFUSES a scan that has already been used for a punch', async () => {
    // Byte-for-byte the descriptor the honest path just committed. A camera cannot
    // produce the same embedding twice, so this can only be a recording of that one.
    const res = await punch(anoop.token, 'out', { descriptor: faceOfAgain('anoop') });

    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.code).toBe('FACE_REPLAY');
  });

  it('catches the replay BEFORE the punch has drained to PostgreSQL', async () => {
    /*
     * The window this closes. A punch is durable in the SQLite outbox before the
     * response returns and reaches PostgreSQL only when the drain runs, so a check that
     * consulted PostgreSQL alone would wave through a replay fired seconds later — and
     * would see nothing at all during an outage, which is when replaying is most
     * attractive. Nothing is drained between these two calls.
     */
    const captured = faceOfAgain('anoop', 5);

    const accepted = await punch(anoop.token, 'out', { descriptor: captured });
    expect(accepted.statusCode, accepted.body).toBe(201);
    // Still queued — this is the state the old check could not see through.
    expect(accepted.json().queued).toBe(true);

    const replay = await punch(anoop.token, 'out', { descriptor: captured });
    expect(replay.statusCode, replay.body).toBe(422);
    expect(replay.json().error.code).toBe('FACE_REPLAY');

    await drainOnce({ db: h.outbox, pool: h.pool });
  });

  it('REFUSES a check-in that carries no photograph', async () => {
    /*
     * The face comparison happens against data nobody can look at — an owner reading
     * `face_verified = true` is trusting the arithmetic. The photo is the part a human
     * can check, so omitting it is the cheapest way to leave a punch with nothing
     * anybody could ever review.
     */
    const res = await punch(
      anoop.token,
      'in',
      { descriptor: faceOfAgain('anoop', 6) },
      { photoKey: null },
    );

    expect(res.statusCode, res.body).toBe(428);
    expect(res.json().error.code).toBe('PUNCH_PHOTO_REQUIRED');
  });

  it('REFUSES a scan the device itself scored as not live', async () => {
    /*
     * Liveness is measured in the browser, so this cannot detect a lie — the server
     * never sees the video. What it closes is the gap between the two sides: the
     * scanner refuses to submit a frame below its own threshold, so a punch claiming
     * 0.1 did not come from this app at all, and recording it as though the check had
     * passed is the one outcome that is definitely wrong.
     */
    const res = await punch(anoop.token, 'in', {
      descriptor: faceOfAgain('anoop', 7),
      liveness: 0.1,
      antispoof: 0.1,
    });

    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.code).toBe('FACE_NOT_LIVE');
  });
});

describe('the rule, once an owner has turned it on', () => {
  it('a company created today starts in location mode', () => {
    // 0013 made 'face' the default; 0028 made it 'location' again, as a product
    // decision rather than an oversight — see that migration for what it concedes.
    // Asserted so the default cannot drift either way without somebody deciding it.
    // Captured in beforeAll, before this file switched the rule on for its own cases.
    expect(defaultRequiresFace).toBe(false);
  });

  it('sends somebody with no photo to set one, rather than recording the punch', async () => {
    const { rows: created } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash,
                          employee_code, joining_date)
       VALUES ($1, 'employee', 'approved', 'No Photo', 'nophoto@faceguard.test', 'x',
               'EMP7001', '2026-01-01')
       RETURNING id`,
      [companyId],
    );
    const userId = created[0].id as string;

    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/check-in',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        photoKey: null,
        coords: { lat: 15.4909, lng: 73.8278, accuracy: 8 },
        clientEventId: crypto.randomUUID(),
        punchedAt: new Date().toISOString(),
        // This punch is stamped with the clock the suite runs on, and the late-reason
        // gate is checked before the face one — so without this the assertion below
        // would be about the time of day rather than about enrolment.
        lateReason: 'Fixture punch, whatever the clock says when this suite runs.',
      },
    });

    // The OWNER has no face enrolled either, and the rule applies to them too — a
    // rule an owner exempts themselves from is one nobody else will trust.
    expect(res.statusCode, res.body).toBe(428);
    expect(res.json().error.code).toBe('FACE_ENROLMENT_REQUIRED');

    const { rows: punches } = await h.superuser.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM punches WHERE user_id = $1`,
      [userId],
    );
    expect(punches[0]?.n).toBe(0);
  });
});

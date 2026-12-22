/**
 * Office Wi-Fi (0046).
 *
 * A trusted office access point answers the fence; a NAME proves nothing; an access point
 * is trusted once the owner adds it or three different people have been seen on it from
 * inside the area, and one person's hotspot never gets there. Check-out can be let off the
 * fence. The pure matcher and the address schema are tested first, without a database.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Bssid, PunchRequest } from '@liveattendance/shared';
import { judgeWifi } from '../src/services/officeWifi.service.js';
import { drainOnce } from '../src/offline/syncWorker.js';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

describe('judging the Wi-Fi a punch came with', () => {
  const office = {
    networks: [
      { id: 'n1', ssid: 'Office-2F', label: '2nd floor' },
      { id: 'n2', ssid: 'Warehouse', label: null },
    ],
    trusted: [
      { networkId: 'n1', bssid: 'a4:2b:b0:11:22:33' },
      { networkId: 'n2', bssid: 'a4:2b:b0:44:55:66' },
    ],
  };

  it('trusts a known access point under its own name, by the owner’s label', () => {
    expect(judgeWifi(office, { ssid: 'Office-2F', bssid: 'a4:2b:b0:11:22:33' })).toEqual({
      kind: 'trusted',
      networkId: 'n1',
      name: '2nd floor',
    });
    expect(judgeWifi(office, { ssid: 'Warehouse', bssid: 'a4:2b:b0:44:55:66' })).toMatchObject({
      kind: 'trusted',
      name: 'Warehouse',
    });
  });

  it('does not trust the name alone: a hotspot can be called anything', () => {
    expect(judgeWifi(office, { ssid: 'Office-2F', bssid: 'de:ad:be:ef:00:01' })).toEqual({
      kind: 'named',
      networkId: 'n1',
    });
  });

  it('does not trust a known router under another name', () => {
    expect(judgeWifi(office, { ssid: 'Warehouse', bssid: 'a4:2b:b0:11:22:33' }).kind).toBe('named');
    expect(judgeWifi(office, { ssid: 'Home', bssid: 'a4:2b:b0:11:22:33' }).kind).toBe('unknown');
  });

  it('is case sensitive about names, as Wi-Fi is', () => {
    expect(judgeWifi(office, { ssid: 'office-2f', bssid: 'a4:2b:b0:11:22:33' }).kind).toBe('unknown');
  });
});

describe('an access point address', () => {
  it('is stored one way, whichever way it was written', () => {
    expect(Bssid.parse('A4-2B-B0-11-22-33')).toBe('a4:2b:b0:11:22:33');
    expect(Bssid.parse(' a4:2b:b0:11:22:33 ')).toBe('a4:2b:b0:11:22:33');
  });

  it('refuses what Android reports when it will not say', () => {
    expect(Bssid.safeParse('02:00:00:00:00:00').success).toBe(false);
    expect(Bssid.safeParse('00:00:00:00:00:00').success).toBe(false);
    expect(Bssid.safeParse('a4:2b:b0:11:22').success).toBe(false);
  });

  it('rides on a punch as optional evidence', () => {
    const base = {
      photoKey: null,
      coords: { lat: 1, lng: 2, accuracy: 10 },
      clientEventId: crypto.randomUUID(),
      punchedAt: new Date().toISOString(),
    };
    expect(PunchRequest.safeParse(base).success).toBe(true);
    const withWifi = PunchRequest.parse({ ...base, wifi: { ssid: 'Office', bssid: 'A4:2B:B0:11:22:33' } });
    expect(withWifi.wifi).toEqual({ ssid: 'Office', bssid: 'a4:2b:b0:11:22:33' });
    expect(PunchRequest.safeParse({ ...base, wifi: { ssid: 'x'.repeat(33), bssid: 'a4:2b:b0:11:22:33' } }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------

let h: Harness;
let companyId = '';
let companyCode = '';
let ownerToken = '';
const PASSWORD = 'a-sufficiently-long-password';
const people: Record<'asha' | 'bala' | 'chitra' | 'dev', { id: string; token: string }> = {
  asha: { id: '', token: '' },
  bala: { id: '', token: '' },
  chitra: { id: '', token: '' },
  dev: { id: '', token: '' },
};

const INSIDE = { lat: 15.4909, lng: 73.8278, accuracy: 8 };
const FAR_AWAY = { lat: 15.5909, lng: 73.8278, accuracy: 8 };
const ROUTER = 'a4:2b:b0:11:22:33';
const HOTSPOT = 'de:ad:be:ef:00:01';

const asOwner = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
  h.inject({
    method,
    url: `/api${url}`,
    headers: { authorization: `Bearer ${ownerToken}` },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

const punch = (
  who: { token: string },
  direction: 'in' | 'out',
  coords: typeof INSIDE,
  wifi?: { ssid: string; bssid: string },
) =>
  h.inject({
    method: 'POST',
    url: `/api/attendance/check-${direction}`,
    headers: { authorization: `Bearer ${who.token}` },
    payload: {
      photoKey: null,
      coords,
      clientEventId: crypto.randomUUID(),
      punchedAt: new Date().toISOString(),
      // Discarded when they are on time; required after the half-day cutoff.
      lateReason: 'bus was late',
      ...(wifi ? { wifi } : {}),
    },
  });

/** The sighting is recorded after the response, not awaited: wait for it. */
async function sightingsFor(bssid: string, atLeast: number): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const { rows } = await h.superuser.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM office_wifi_sightings WHERE company_id = $1 AND bssid = $2`,
      [companyId, bssid],
    );
    const n = rows[0]?.n ?? 0;
    if (n >= atLeast) return n;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const { rows } = await h.superuser.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM office_wifi_sightings WHERE company_id = $1 AND bssid = $2`,
    [companyId, bssid],
  );
  return rows[0]?.n ?? 0;
}

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Wifi Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@wifiworks.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@wifiworks.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: { email: 'owner@wifiworks.test', purpose: 'signup', code: latestOtpFor(h, 'owner@wifiworks.test') },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });
  ownerToken = complete.json().accessToken;
  companyCode = complete.json().companyCode;

  const { rows } = await h.superuser.query(`SELECT id FROM companies WHERE name = 'Wifi Works'`);
  companyId = rows[0].id;
  const { rows: owner } = await h.superuser.query(
    `SELECT password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
    [companyId],
  );

  // A strict 500 m fence: FAR_AWAY (about 11 km north) is a refusal by GPS.
  await h.superuser.query(
    `UPDATE attendance_rules
        SET geofence_lat = 15.4909, geofence_lng = 73.8278, geofence_radius_m = 500,
            geofence_strict = true
      WHERE company_id = $1`,
    [companyId],
  );

  for (const name of Object.keys(people) as (keyof typeof people)[]) {
    const email = `${name}@wifiworks.test`;
    const { rows: created } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash)
       VALUES ($1, 'employee', 'pending', $2, $3, $4) RETURNING id`,
      [companyId, name, email, owner[0].password_hash],
    );
    people[name].id = created[0].id;
    const approved = await asOwner('POST', `/owner/employees/${created[0].id}/approve`, {
      joiningDate: '2026-01-01',
    });
    expect(approved.statusCode, approved.body).toBe(200);
    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email, password: PASSWORD, companyCode },
    });
    expect(login.statusCode, login.body).toBe(200);
    people[name].token = login.json().accessToken;
  }
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

describe('the owner’s list', () => {
  it('starts off, with check-out inside the area as before', async () => {
    const res = await asOwner('GET', '/owner/office-wifi');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      wifiPunch: false,
      checkoutLocation: true,
      hasArea: true,
      trustAfterPeople: 3,
      networks: [],
    });
  });

  it('is the owner’s alone', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/office-wifi',
      headers: { authorization: `Bearer ${people.asha.token}` },
    });
    expect(res.statusCode).toBe(403);
  });

  it('adds a name once', async () => {
    const added = await asOwner('POST', '/owner/office-wifi/networks', { ssid: 'Office-2F', label: '2nd floor' });
    expect(added.statusCode, added.body).toBe(201);
    const again = await asOwner('POST', '/owner/office-wifi/networks', { ssid: 'Office-2F' });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('WIFI_ALREADY_ADDED');
  });

  it('tells the app the names to look for only once it is on', async () => {
    const before = await h.inject({
      method: 'GET',
      url: '/api/me/rules',
      headers: { authorization: `Bearer ${people.asha.token}` },
    });
    expect(before.json()).toMatchObject({ wifiPunch: false, officeWifiNames: [] });

    const on = await asOwner('PUT', '/owner/office-wifi/settings', { wifiPunch: true });
    expect(on.statusCode, on.body).toBe(200);

    const after = await h.inject({
      method: 'GET',
      url: '/api/me/rules',
      headers: { authorization: `Bearer ${people.asha.token}` },
    });
    expect(after.json()).toMatchObject({ wifiPunch: true, officeWifiNames: ['Office-2F'], checkoutLocation: true });
    // The addresses are what the server trusts, and never leave it on /me.
    expect(after.body).not.toContain('bssid');
  });
});

describe('a punch on office Wi-Fi', () => {
  it('is judged by GPS while the router is not trusted: the name proves nothing', async () => {
    const res = await punch(people.asha, 'in', FAR_AWAY, { ssid: 'Office-2F', bssid: ROUTER });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.code).toBe('OUTSIDE_GEOFENCE');
  });

  it('learns the router from three different people inside the area', async () => {
    for (const who of [people.asha, people.bala]) {
      const res = await punch(who, 'in', INSIDE, { ssid: 'Office-2F', bssid: ROUTER });
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json().wifi).toBeNull();
    }
    expect(await sightingsFor(ROUTER, 2)).toBe(2);
    let list = await asOwner('GET', '/owner/office-wifi');
    expect(list.json().networks[0].accessPoints[0]).toMatchObject({ bssid: ROUTER, people: 2, trusted: false });

    const third = await punch(people.chitra, 'in', INSIDE, { ssid: 'Office-2F', bssid: ROUTER });
    expect(third.statusCode, third.body).toBe(201);
    expect(await sightingsFor(ROUTER, 3)).toBe(3);
    list = await asOwner('GET', '/owner/office-wifi');
    expect(list.json().networks[0].accessPoints[0]).toMatchObject({ addedBy: 'learned', people: 3, trusted: true });
  });

  it('counts a person once, however often they punch', async () => {
    await punch(people.asha, 'in', INSIDE, { ssid: 'Office-2F', bssid: ROUTER });
    expect(await sightingsFor(ROUTER, 3)).toBe(3);
  });

  it('then answers the fence: far away by GPS, recorded as a Wi-Fi punch', async () => {
    // The cache is dropped just after the sighting commits. A short wait covers it;
    // only a few tries, because punches are limited to ten a minute per person.
    let res = await punch(people.dev, 'in', FAR_AWAY, { ssid: 'Office-2F', bssid: ROUTER });
    for (let i = 0; i < 2 && res.statusCode !== 201; i++) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      res = await punch(people.dev, 'in', FAR_AWAY, { ssid: 'Office-2F', bssid: ROUTER });
    }
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ wifi: { network: '2nd floor' }, geofence: { flagged: false } });

    await drainOnce({ db: h.outbox, pool: h.pool });
    const { rows } = await h.superuser.query<{ source: string; lat: string }>(
      `SELECT source, lat::text FROM punches WHERE user_id = $1 ORDER BY punched_at DESC LIMIT 1`,
      [people.dev.id],
    );
    expect(rows[0]?.source).toBe('wifi');
    // The position is still on the record beside it.
    expect(Number(rows[0]?.lat)).toBeCloseTo(FAR_AWAY.lat, 3);
  });

  it('never trusts one person’s hotspot named like the office', async () => {
    const inside = await punch(people.dev, 'in', INSIDE, { ssid: 'Office-2F', bssid: HOTSPOT });
    expect(inside.statusCode, inside.body).toBe(201);
    expect(await sightingsFor(HOTSPOT, 1)).toBe(1);
    const home = await punch(people.dev, 'in', FAR_AWAY, { ssid: 'Office-2F', bssid: HOTSPOT });
    expect(home.statusCode).toBe(422);
  });

  it('is ignored when the owner turns office Wi-Fi off', async () => {
    await asOwner('PUT', '/owner/office-wifi/settings', { wifiPunch: false });
    const res = await punch(people.dev, 'in', FAR_AWAY, { ssid: 'Office-2F', bssid: ROUTER });
    expect(res.statusCode).toBe(422);
    await asOwner('PUT', '/owner/office-wifi/settings', { wifiPunch: true });
  });
});

describe('check-out without the area', () => {
  it('is refused outside the area while the rule is on', async () => {
    const res = await punch(people.bala, 'out', FAR_AWAY);
    expect(res.statusCode).toBe(422);
  });

  it('is accepted anywhere once the owner turns it off, and check-in is still fenced', async () => {
    const off = await asOwner('PUT', '/owner/office-wifi/settings', { checkoutLocation: false });
    expect(off.statusCode, off.body).toBe(200);
    const out = await punch(people.bala, 'out', FAR_AWAY);
    expect(out.statusCode, out.body).toBe(201);
    const checkIn = await punch(people.bala, 'in', FAR_AWAY);
    expect(checkIn.statusCode).toBe(422);
  });
});

describe('removing', () => {
  it('forgets an access point, so it has to be learned again', async () => {
    const res = await asOwner('DELETE', `/owner/office-wifi/networks/${(await asOwner('GET', '/owner/office-wifi')).json().networks[0].id}/access-points/${ROUTER}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(await sightingsFor(ROUTER, 0)).toBe(0);
    const far = await punch(people.dev, 'in', FAR_AWAY, { ssid: 'Office-2F', bssid: ROUTER });
    expect(far.statusCode).toBe(422);
  });

  it('trusts an access point the owner adds by hand at once', async () => {
    const id = (await asOwner('GET', '/owner/office-wifi')).json().networks[0].id;
    const added = await asOwner('POST', `/owner/office-wifi/networks/${id}/access-points`, { bssid: 'A4-2B-B0-11-22-33' });
    expect(added.statusCode, added.body).toBe(201);
    const far = await punch(people.dev, 'in', FAR_AWAY, { ssid: 'Office-2F', bssid: ROUTER });
    expect(far.statusCode, far.body).toBe(201);
  });
});

describe('the database, not only the routes', () => {
  it('lets a person record a sighting of themselves only', async () => {
    const networkId = (await asOwner('GET', '/owner/office-wifi')).json().networks[0].id as string;
    const attempt = h.app.withTenant(
      { companyId, userId: people.dev.id, role: 'employee', today: '2026-01-05' },
      (client) =>
        client.query(
          `INSERT INTO office_wifi_sightings (network_id, company_id, bssid, user_id)
           VALUES ($1, $2, 'de:ad:be:ef:00:02', $3)`,
          [networkId, companyId, people.asha.id],
        ),
    );
    await expect(attempt).rejects.toMatchObject({ code: '42501' });
  });

  it('keeps the names and hand-added routers the owner’s', async () => {
    const attempt = h.app.withTenant(
      { companyId, userId: people.dev.id, role: 'employee', today: '2026-01-05' },
      (client) =>
        client.query(`INSERT INTO office_networks (company_id, ssid) VALUES ($1, 'My hotspot')`, [companyId]),
    );
    await expect(attempt).rejects.toMatchObject({ code: '42501' });
  });
});

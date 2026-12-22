/**
 * The Vision app's "Update now" — migration 0045, apps/mobile/DEVELOPMENT.md phase 2.
 *
 * The cases that matter are the ones that could lock a workforce out: a minimum no build
 * meets, a withdrawn build that was the only one meeting it, and a release whose checksum
 * doesn't match its file. Everything else is bookkeeping.
 *
 * The .apk is served by a real HTTP server in this process, so publishing goes through
 * the same streaming download and hashing it does in production.
 */

import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONSOLE, startHarness, type Harness } from './helpers/harness.js';
import { codeForStep, decodeBase32 } from '../src/services/totp.service.js';

let h: Harness;
let files: Server;
let fileBase = '';
let cookie = '';

const BASE = `/api/ctrl/${CONSOLE.path}`;
const IP = '10.99.0.45';

/** Starts like a zip, as an .apk does. */
const APK = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(70_000, 7)]);

beforeAll(async () => {
  h = await startHarness();

  files = createServer((req, res) => {
    if (req.url === '/vision-1.0.1.apk' || req.url === '/vision-1.0.2.apk') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive' });
      res.end(APK);
    } else if (req.url === '/download-page') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>Download Vision</html>');
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => files.listen(0, '127.0.0.1', resolve));
  fileBase = `http://127.0.0.1:${(files.address() as AddressInfo).port}`;

  const step = Math.floor(Date.now() / 1000 / 30);
  const login = await h.inject({
    method: 'POST',
    url: `${BASE}/login`,
    remoteAddress: IP,
    payload: {
      username: CONSOLE.username,
      password: CONSOLE.password,
      code: codeForStep(decodeBase32(CONSOLE.totpSecret), step),
    },
  });
  expect(login.statusCode, login.body).toBe(200);
  const session = login.cookies.find((c) => c.name === 'la_ctrl');
  if (!session) throw new Error('no console cookie was set');
  cookie = `la_ctrl=${session.value}`;
}, 300_000);

afterAll(async () => {
  await new Promise<void>((resolve) => (files ? files.close(() => resolve()) : resolve()));
  await h?.stop();
});

const consoleCall = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  h.inject({
    method,
    url: `${BASE}${url}`,
    remoteAddress: IP,
    headers: { cookie },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });

const versionCheck = () => h.inject({ method: 'GET', url: '/api/app/version?platform=android' });

describe('before anything is published', () => {
  it('offers nothing and requires nothing', async () => {
    const res = await versionCheck();
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ platform: 'android', latest: null, minimumVersionCode: 0 });
  });

  it('refuses a minimum when there is no build to update to', async () => {
    const res = await consoleCall('PUT', '/app-platforms/android/minimum', { minimumVersionCode: 2 });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('MINIMUM_ABOVE_LATEST');
  });
});

describe('publishing', () => {
  it('refuses an address that is not the .apk itself', async () => {
    const res = await consoleCall('POST', '/app-releases', {
      platform: 'android',
      versionCode: 2,
      versionName: '1.0.1',
      url: `${fileBase}/download-page`,
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('RELEASE_NOT_AN_APK');
  });

  it('computes the checksums from the file, and offers it', async () => {
    const res = await consoleCall('POST', '/app-releases', {
      platform: 'android',
      versionCode: 2,
      versionName: '1.0.1',
      url: `${fileBase}/vision-1.0.1.apk`,
      notes: 'Faster check-in.',
    });
    expect(res.statusCode, res.body).toBe(201);
    const { release } = res.json();
    expect(release.md5).toBe(createHash('md5').update(APK).digest('hex'));
    expect(release.sha256).toBe(createHash('sha256').update(APK).digest('hex'));
    expect(release.sizeBytes).toBe(APK.length);

    const check = (await versionCheck()).json();
    expect(check.latest).toMatchObject({ versionCode: 2, versionName: '1.0.1', notes: 'Faster check-in.' });
  });

  it('refuses a build number that is not higher than every one before it', async () => {
    const res = await consoleCall('POST', '/app-releases', {
      platform: 'android',
      versionCode: 2,
      versionName: '1.0.2',
      url: `${fileBase}/vision-1.0.2.apk`,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('RELEASE_VERSION_NOT_HIGHER');
  });
});

describe('the minimum', () => {
  it('reaches the app on every response, not only on the version check', async () => {
    const set = await consoleCall('PUT', '/app-platforms/android/minimum', { minimumVersionCode: 2 });
    expect(set.statusCode, set.body).toBe(200);

    // Any request from the app, even one that fails, carries it.
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/rules',
      headers: {
        'x-vision-client': 'native',
        'x-vision-platform': 'android',
        'x-vision-app-version': '1',
      },
    });
    expect(res.statusCode).toBe(401);
    expect(res.headers['x-vision-min-version']).toBe('2');
  });

  it('is not sent to the website', async () => {
    const res = await h.inject({ method: 'GET', url: '/api/me/rules' });
    expect(res.headers['x-vision-min-version']).toBeUndefined();
  });

  it('refuses to withdraw the only build that meets it', async () => {
    const summary = (await consoleCall('GET', '/app-releases')).json();
    const android = summary.platforms.find((p: { platform: string }) => p.platform === 'android');
    const only = android.releases.find((r: { versionCode: number }) => r.versionCode === 2);

    const res = await consoleCall('POST', `/app-releases/${only.id}/withdraw`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('WITHDRAW_BREAKS_MINIMUM');
  });
});

describe('withdrawing', () => {
  it('stops offering a pulled build and never reuses its number', async () => {
    const published = await consoleCall('POST', '/app-releases', {
      platform: 'android',
      versionCode: 3,
      versionName: '1.0.2',
      url: `${fileBase}/vision-1.0.2.apk`,
    });
    expect(published.statusCode, published.body).toBe(201);
    const { release } = published.json();

    const pulled = await consoleCall('POST', `/app-releases/${release.id}/withdraw`);
    expect(pulled.statusCode, pulled.body).toBe(200);
    expect((await versionCheck()).json().latest.versionCode).toBe(2);

    const reuse = await consoleCall('POST', '/app-releases', {
      platform: 'android',
      versionCode: 3,
      versionName: '1.0.2',
      url: `${fileBase}/vision-1.0.2.apk`,
    });
    expect(reuse.statusCode).toBe(409);
  });
});

describe('the console is the only way in', () => {
  it('refuses publishing without a console session', async () => {
    const res = await h.inject({
      method: 'POST',
      url: `${BASE}/app-releases`,
      remoteAddress: IP,
      payload: { platform: 'android', versionCode: 9, versionName: '9.0.0', url: `${fileBase}/vision-1.0.2.apk` },
    });
    expect(res.statusCode).toBe(401);
  });

  // Against the pool, as devConsole.test does for job_runs: with no row security on a
  // platform table, the grant is the whole boundary.
  it('keeps the read-only console role from writing a release', async () => {
    const consolePool = (await import('../src/db/pool.js')).createConsolePool(h.env);
    try {
      await expect(
        consolePool.query(
          `INSERT INTO app_releases (platform, version_code, version_name, url) VALUES ('ios', 5, '5.0.0', 'https://apps.apple.com/x')`,
        ),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await consolePool.end();
    }
  });
});

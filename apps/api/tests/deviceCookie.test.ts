/**
 * The device cookie — services/device.service.ts.
 *
 * Everything the shared-device alert of 0032 knows about a phone comes from this one
 * value, so the properties below are the feature's foundations rather than details:
 * the same browser must always resolve to the same stored hash, a value we did not sign
 * must resolve to nothing, and none of it may depend on a database.
 *
 * NO HARNESS, deliberately. This is arithmetic over a request's cookies, and a test that
 * needed PostgreSQL to check it would be telling a lie about what the punch path needs —
 * the cookie is read for a punch headed to the outbox during an outage.
 */

import { describe, expect, it } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  DEVICE_COOKIE_NAME,
  createDevices,
  deviceCookieOptions,
  deviceHash,
  deviceLabel,
} from '../src/services/device.service.js';
import { NATIVE_DEVICE_HEADER } from '@liveattendance/shared';

const SECRET = 's'.repeat(64);

/** Only `.cookies` and the app's device header are read, so only they are modelled. */
function requestWith(cookie?: string, header?: string): FastifyRequest {
  return {
    cookies: cookie ? { [DEVICE_COOKIE_NAME]: cookie } : {},
    headers: header ? { [NATIVE_DEVICE_HEADER]: header } : {},
  } as unknown as FastifyRequest;
}

/** Records what would have been sent as Set-Cookie. */
function recordingReply() {
  const set: { name: string; value: string; options: Record<string, unknown> }[] = [];
  const reply = {
    setCookie(name: string, value: string, options: Record<string, unknown>) {
      set.push({ name, value, options });
      return reply;
    },
  } as unknown as FastifyReply;
  return { reply, set };
}

describe('a browser with no identity', () => {
  it('is given one, httpOnly and scoped to the API', () => {
    const devices = createDevices(SECRET, true);
    const { reply, set } = recordingReply();

    const hash = devices.identify(requestWith(), reply);

    expect(hash).toMatch(/^[0-9a-f]{32}$/);
    expect(set).toHaveLength(1);
    expect(set[0]?.name).toBe(DEVICE_COOKIE_NAME);
    expect(set[0]?.options).toMatchObject({
      // Script must not be able to read it or replace it: that is the difference
      // between this and the client-chosen `deviceHash` the schema always accepted.
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      // Wider than '/api/auth', because it has to arrive with a punch too.
      path: '/api',
    });
  });

  it('gets a different identity from the next browser', () => {
    const devices = createDevices(SECRET, false);
    const first = devices.identify(requestWith(), recordingReply().reply);
    const second = devices.identify(requestWith(), recordingReply().reply);
    expect(first).not.toBe(second);
  });

  it('is kept for as long as a browser will keep a cookie', () => {
    // Chrome caps Max-Age at 400 days; asking for more is silently shortened.
    expect(deviceCookieOptions(true).maxAge).toBe(400 * 24 * 60 * 60);
    expect(deviceCookieOptions(false).secure).toBe(false);
  });
});

describe('a browser that already has one', () => {
  it('resolves to the same stored hash every time', () => {
    const devices = createDevices(SECRET, true);
    const { reply, set } = recordingReply();
    const hash = devices.identify(requestWith(), reply);
    const cookie = set[0]?.value ?? '';

    // Across "sign-outs": nothing about the session is consulted, only the cookie.
    for (let i = 0; i < 3; i++) {
      expect(devices.identify(requestWith(cookie), recordingReply().reply)).toBe(hash);
    }
  });

  it('is not sent the cookie again on a punch', () => {
    const devices = createDevices(SECRET, true);
    const first = recordingReply();
    devices.identify(requestWith(), first.reply);

    const again = recordingReply();
    devices.identify(requestWith(first.set[0]?.value), again.reply);
    // The punch response is the busiest in the app; it carries Set-Cookie exactly once
    // per browser, on the occasion the identity is minted.
    expect(again.set).toHaveLength(0);
  });

  it('has its expiry slid forward by remember(), with the value unchanged', () => {
    const devices = createDevices(SECRET, true);
    const first = recordingReply();
    devices.identify(requestWith(), first.reply);
    const cookie = first.set[0]?.value ?? '';

    const identity = devices.resolve(requestWith(cookie));
    expect(identity.known).toBe(true);

    const renewed = recordingReply();
    devices.remember(renewed.reply, identity);
    expect(renewed.set).toHaveLength(1);
    expect(renewed.set[0]?.value).toBe(cookie);
  });

  it('survives a restart: the same secret reads a cookie an earlier process issued', () => {
    const before = createDevices(SECRET, true);
    const issued = recordingReply();
    const hash = before.identify(requestWith(), issued.reply);

    const after = createDevices(SECRET, true);
    expect(after.resolve(requestWith(issued.set[0]?.value)).hash).toBe(hash);
  });
});

describe('a value we did not sign', () => {
  const devices = createDevices(SECRET, true);
  const issued = recordingReply();
  const genuineHash = devices.identify(requestWith(), issued.reply);
  const genuine = issued.set[0]?.value ?? '';
  const [id = '', mac = ''] = genuine.split('.');

  /*
   * Each of these is treated EXACTLY like no cookie at all — a fresh identity, no error.
   * Refusing the request instead would hand the people least able to recover from it a
   * failure they can neither see nor fix, over a cookie they have never heard of.
   */
  const forgeries: [string, string][] = [
    ['an identifier with the wrong signature', `${id}.${'A'.repeat(mac.length)}`],
    ['a different identifier under a real signature', `${'B'.repeat(id.length)}.${mac}`],
    ['no signature at all', id],
    ['an extra segment', `${genuine}.extra`],
    ['an identifier of the wrong shape', `short.${mac}`],
    ['plain garbage', 'not-a-device-cookie'],
  ];

  it.each(forgeries)('%s gets a new identity rather than the forged one', (_label, value) => {
    const { reply, set } = recordingReply();
    const identity = devices.resolve(requestWith(value));

    expect(identity.known).toBe(false);
    expect(identity.hash).not.toBe(genuineHash);
    expect(devices.identify(requestWith(value), reply)).not.toBe(genuineHash);
    // And the browser is handed a real one, so its NEXT request is recognisable.
    expect(set).toHaveLength(1);
  });

  it('a cookie signed under a different secret is not accepted', () => {
    const other = createDevices('t'.repeat(64), true);
    expect(other.resolve(requestWith(genuine)).known).toBe(false);
  });
});

describe('what is stored', () => {
  it('is a hash of the identifier, not the identifier', () => {
    const devices = createDevices(SECRET, true);
    const { reply, set } = recordingReply();
    const hash = devices.identify(requestWith(), reply);
    const id = (set[0]?.value ?? '').split('.')[0] ?? '';

    // Reading the database must not yield anything that could be matched to a cookie jar.
    expect(hash).not.toContain(id);
    expect(hash).toBe(deviceHash(id));
  });

  it('is shown to a person as six characters', () => {
    expect(deviceLabel('3fa9c1d2e4b5a6978877665544332211')).toBe('3fa9c1');
  });
});

describe('the Vision app, which sends the value as a header', () => {
  it('resolves to the same phone as the cookie it carries', () => {
    const devices = createDevices(SECRET, true);
    const minted = devices.resolve(requestWith());

    const viaHeader = devices.resolve(requestWith(undefined, minted.cookie));
    expect(viaHeader.known).toBe(true);
    expect(viaHeader.hash).toBe(minted.hash);
  });

  it('is no more choosable than the cookie: an unsigned value is no identity', () => {
    const devices = createDevices(SECRET, true);
    const forged = devices.resolve(requestWith(undefined, 'AAAAAAAAAAAAAAAAAAAAAA.forged'));
    expect(forged.known).toBe(false);
  });

  it('loses to the cookie when both arrive', () => {
    const devices = createDevices(SECRET, true);
    const fromCookie = devices.resolve(requestWith());
    const fromHeader = devices.resolve(requestWith());

    const both = devices.resolve(requestWith(fromCookie.cookie, fromHeader.cookie));
    expect(both.hash).toBe(fromCookie.hash);
  });
});

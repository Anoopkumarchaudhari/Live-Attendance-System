import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { NATIVE_DEVICE_HEADER } from '@liveattendance/shared';

/**
 * Which browser a request came from — see migration 0032.
 *
 * WHAT THIS IS FOR. One person signing in as three colleagues on one phone and checking
 * each of them in. Every one of those punches has a genuine session, a genuine fix and a
 * genuine clock, so the only thing they share is the handset — and until now nothing
 * recorded the handset. This gives every browser an identifier of its own, and the punch
 * and sign-in paths write it down.
 *
 * WHY A SERVER-ISSUED COOKIE, and not the three other ways of doing it:
 *
 *   NOT THE IP. A factory has its whole workforce behind one NAT (see PUNCH_LIMIT in
 *   attendance.routes.ts). Keyed on the address, every honest employee at the site is
 *   "sharing a device" with every other one.
 *
 *   NOT A BROWSER FINGERPRINT. Canvas, fonts and screen size identify a MODEL, not a
 *   phone, and a workforce buys the same two or three cheap handsets. Twenty identical
 *   Redmis would be one device, and the alert would name twenty innocent people.
 *
 *   NOT A VALUE THE CLIENT MAKES UP. `PunchRequest.deviceHash` has been in the schema
 *   since Phase 1 and a client-chosen value is exactly as trustworthy as the client: the
 *   person this is meant to catch can change it between sign-ins with one line in the
 *   console.
 *
 * So the server mints a random identifier, signs it, and hands it back httpOnly. Script
 * cannot read it or alter it, and — the property the whole feature rests on — SIGNING
 * OUT DOES NOT CLEAR IT. The fraud is a sequence of sign-outs.
 *
 * WHAT IT DOES NOT PROVE, said here so nobody builds on more than is there. Clearing the
 * browser's data, a private window or a second browser each produce a fresh identifier,
 * so a determined person can look like several phones. And it says which phone, never
 * whose hand: somebody holding a colleague's own handset is invisible to it. Only the
 * face check answers that question. This raises the cost of the casual version, which is
 * the version that actually happens.
 */

/** Not a credential — possessing it grants nothing. It only says "the same browser". */
export const DEVICE_COOKIE_NAME = 'la_device';

/**
 * As long as a browser will keep a cookie. Chrome caps Max-Age at 400 days and silently
 * shortens anything longer, so this asks for exactly that; `remember` below slides it
 * forward on every sign-in, which in practice makes it permanent for a phone in use.
 */
const DEVICE_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

export function deviceCookieOptions(isProduction: boolean) {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'strict' as const,
    /*
     * '/api', wider than the refresh cookie's '/api/auth', because it has to arrive with
     * a punch as well as a sign-in. The reason that cookie is kept narrow — a token that
     * is never sent cannot be stolen from a request with no business carrying it — does
     * not apply to a value that authorises nothing.
     */
    path: '/api',
    maxAge: DEVICE_COOKIE_MAX_AGE_SECONDS,
  };
}

/** 16 random bytes as base64url: 22 characters, no padding. */
const ID_SHAPE = /^[A-Za-z0-9_-]{22}$/;

/** One browser, as the server knows it for the length of a request. */
export interface DeviceIdentity {
  /** The stored form — what is written to a `device_hash` column. */
  hash: string;
  /** The signed cookie value that names it. */
  cookie: string;
  /** False when the request arrived with no valid cookie and this was minted for it. */
  known: boolean;
}

export interface Devices {
  /**
   * Which browser a request came from, minting an identity when it has none.
   *
   * TOUCHES NOTHING — not the response, not the database. Split from `remember` so a
   * caller can learn the device first, do its work, and decide afterwards where in its
   * own Set-Cookie headers the device cookie belongs.
   */
  resolve(req: FastifyRequest): DeviceIdentity;
  /**
   * Hands an identity (back) to the browser.
   *
   * For one that was already known this re-issues the same value, which slides its
   * expiry forward. That is what the sign-in wants — a phone that is signed into at all
   * keeps its identity indefinitely — and it happens a handful of times a year per phone.
   */
  remember(reply: FastifyReply, identity: DeviceIdentity): void;
  /**
   * `resolve`, then `remember` ONLY IF the identity is new. The punch path's one call:
   * it returns the stored form and adds a Set-Cookie header to the busiest response in
   * the app only on the single occasion a browser has no identity yet.
   */
  identify(req: FastifyRequest, reply: FastifyReply): string;
}

/**
 * @param secret JWT_SECRET. The signing key is DERIVED from it under a label, so a
 *   device cookie can never be replayed as a token or the reverse, and the env file does
 *   not grow a key that authorises nothing.
 */
export function createDevices(secret: string, isProduction: boolean): Devices {
  const key = createHmac('sha256', secret).update('la_device:v1').digest();
  const options = deviceCookieOptions(isProduction);

  const sign = (id: string): string =>
    createHmac('sha256', key).update(id).digest('base64url');

  /**
   * The identifier inside a cookie value, or null if we did not issue it.
   *
   * A forged or edited value is not an error and is not reported as one: it is treated
   * exactly like no cookie at all, and the request is given a fresh identifier. Refusing
   * a punch over a damaged cookie would hand the people least able to recover from it a
   * failure they cannot see or fix.
   */
  function verify(value: string | undefined): string | null {
    if (!value) return null;
    const [id, mac, ...rest] = value.split('.');
    if (!id || !mac || rest.length > 0 || !ID_SHAPE.test(id)) return null;

    const expected = Buffer.from(sign(id));
    const given = Buffer.from(mac);
    // timingSafeEqual throws on a length mismatch, so that is checked first.
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    return id;
  }

  function resolve(req: FastifyRequest): DeviceIdentity {
    /*
     * THE COOKIE, OR THE VISION APP'S HEADER CARRYING THE SAME SIGNED VALUE.
     *
     * The app keeps the value this service minted in the phone's secure storage and
     * sends it back as a header, because a native cookie jar is not something a phone
     * can be relied on to keep. It goes through `verify` exactly as the cookie does, so
     * the header is no more choosable than the cookie: a value we did not sign is
     * treated as no identity at all. The cookie wins when both arrive.
     */
    const header = req.headers[NATIVE_DEVICE_HEADER];
    const raw = req.cookies[DEVICE_COOKIE_NAME] ?? (typeof header === 'string' ? header : undefined);
    const existing = verify(raw);
    if (existing && raw) return { hash: deviceHash(existing), cookie: raw, known: true };

    const id = randomBytes(16).toString('base64url');
    return { hash: deviceHash(id), cookie: `${id}.${sign(id)}`, known: false };
  }

  function remember(reply: FastifyReply, identity: DeviceIdentity): void {
    void reply.setCookie(DEVICE_COOKIE_NAME, identity.cookie, options);
  }

  return {
    resolve,
    remember,
    identify(req, reply) {
      const identity = resolve(req);
      if (!identity.known) remember(reply, identity);
      return identity.hash;
    },
  };
}

/**
 * What is written to `punches.device_hash` and `refresh_sessions.device_hash`.
 *
 * A HASH, not the identifier, so that reading the database does not yield values that
 * could be matched against a cookie jar. 128 bits of it: the only question ever asked is
 * "the same phone?", and half a SHA-256 answers that as well as the whole one for half
 * the bytes on the busiest table in the schema.
 */
export function deviceHash(id: string): string {
  return createHash('sha256').update(id).digest('hex').slice(0, 32);
}

/**
 * The few characters of a device hash shown to a person.
 *
 * Enough to tell two phones in one company apart on a screen ("phone 3fa9c1"), and no
 * more — nobody reads thirty-two hex characters, and nothing is looked up by this.
 */
export function deviceLabel(hash: string): string {
  return hash.slice(0, 6);
}

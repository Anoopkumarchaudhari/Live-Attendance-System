import { randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * The developer console's session and access machinery.
 *
 * Everything here is IN MEMORY and that is a decision, not a shortcut. A console session
 * must not survive a restart — deploying is the cheapest possible revocation, and an
 * operator who has just patched something should not find a month-old browser tab still
 * authenticated. There is exactly one API process (§11), and a second one is the moment
 * to move this to the database, not before.
 *
 * WHAT THIS IS PROTECTING. One credential that can list every company in the system,
 * read every owner's email, and deactivate any of them. There is no tenant boundary
 * behind it to catch a mistake, so the layers below are the whole defence — and none of
 * them is the hidden URL, which is a filter that keeps the route out of scanner logs and
 * nothing more.
 */

/** Idle expiry, per CLAUDE.md Phase 10. Sliding — every authenticated call refreshes it. */
export const SESSION_IDLE_MS = 30 * 60 * 1000;

/**
 * An absolute ceiling as well as the idle one.
 *
 * Without it, a tab left open on a monitor renews itself forever and "30-minute expiry"
 * describes nothing. Eight hours is a working day: whoever signed in this morning signs
 * in again tomorrow.
 */
export const SESSION_MAX_MS = 8 * 60 * 60 * 1000;

/** Wrong password or wrong code, this many times from one IP, and it stops answering. */
export const MAX_ATTEMPTS = 5;
export const LOCKOUT_MS = 15 * 60 * 1000;

interface Session {
  issuedAt: number;
  lastSeen: number;
  /**
   * The address the session was issued to.
   *
   * A stolen cookie replayed from somewhere else is refused. This is stricter than the
   * app's own sessions, which deliberately survive a phone moving between wifi and
   * mobile data — that trade is right for somebody punching in at a factory gate and
   * wrong for a console that one person opens from one desk.
   */
  ip: string;
}

export interface ConsoleSessions {
  issue(ip: string, now?: number): string;
  /** The token's session if it is live, else null. Sliding: extends `lastSeen`. */
  touch(token: string, ip: string, now?: number): Session | null;
  revoke(token: string): void;
  /** Wrong password or code. Returns how long the caller must now wait, in ms. */
  recordFailure(ip: string, now?: number): number;
  /** Remaining lockout for this address in ms, 0 when it may try. */
  lockedFor(ip: string, now?: number): number;
  clearFailures(ip: string): void;
  readonly size: number;
}

export function createConsoleSessions(): ConsoleSessions {
  const sessions = new Map<string, Session>();
  const failures = new Map<string, { count: number; until: number }>();

  /** Cheap sweep on every write. There are never enough of either to need more. */
  function prune(now: number): void {
    for (const [token, session] of sessions) {
      if (now - session.lastSeen > SESSION_IDLE_MS || now - session.issuedAt > SESSION_MAX_MS) {
        sessions.delete(token);
      }
    }
    for (const [ip, record] of failures) {
      if (record.until < now && record.count === 0) failures.delete(ip);
    }
  }

  return {
    issue(ip, now = Date.now()) {
      prune(now);
      // 32 bytes from the CSPRNG. This is a bearer token with no structure to verify, so
      // its only defence is being unguessable.
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, { issuedAt: now, lastSeen: now, ip });
      return token;
    },

    touch(token, ip, now = Date.now()) {
      const session = sessions.get(token);
      if (!session) return null;

      if (now - session.issuedAt > SESSION_MAX_MS || now - session.lastSeen > SESSION_IDLE_MS) {
        sessions.delete(token);
        return null;
      }
      if (session.ip !== ip) {
        /*
         * Deleted, not just refused. A cookie that has turned up at a second address is
         * either stolen or has been carried somewhere unexpected, and in both cases the
         * right answer is that nobody keeps using it — including whoever had it first.
         */
        sessions.delete(token);
        return null;
      }

      session.lastSeen = now;
      return session;
    },

    revoke(token) {
      sessions.delete(token);
    },

    recordFailure(ip, now = Date.now()) {
      prune(now);
      const record = failures.get(ip) ?? { count: 0, until: 0 };
      record.count += 1;
      if (record.count >= MAX_ATTEMPTS) {
        record.until = now + LOCKOUT_MS;
        record.count = 0;
      }
      failures.set(ip, record);
      return Math.max(0, record.until - now);
    },

    lockedFor(ip, now = Date.now()) {
      return Math.max(0, (failures.get(ip)?.until ?? 0) - now);
    },

    clearFailures(ip) {
      failures.delete(ip);
    },

    get size() {
      return sessions.size;
    },
  };
}

/**
 * The optional IP allow-list.
 *
 * Accepts bare addresses and IPv4 CIDR: `203.0.113.4, 10.0.0.0/8, ::1`. An EMPTY list
 * means "no restriction", which is the documented default — the password and the second
 * factor are the controls, and an allow-list that locked out an operator on a dynamic
 * home address would be turned off entirely rather than corrected.
 *
 * IPv6 is matched EXACTLY, with no prefix arithmetic. Half-implementing v6 CIDR is how a
 * mask ends up wider than intended, and this list is short and hand-written.
 */
export function parseAllowlist(raw: string): (ip: string) => boolean {
  const entries = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (entries.length === 0) return () => true;

  const exact = new Set<string>();
  const ranges: { network: number; mask: number }[] = [];

  const toV4 = (value: string): number | null => {
    const parts = value.split('.');
    if (parts.length !== 4) return null;
    let out = 0;
    for (const part of parts) {
      if (!/^\d{1,3}$/.test(part)) return null;
      const octet = Number(part);
      if (octet > 255) return null;
      // `>>> 0` on the result keeps it unsigned; a bare `<<` makes 128.0.0.0 negative.
      out = ((out << 8) | octet) >>> 0;
    }
    return out;
  };

  for (const entry of entries) {
    const slash = entry.indexOf('/');
    if (slash === -1) {
      exact.add(entry);
      continue;
    }

    const network = toV4(entry.slice(0, slash));
    const bits = Number(entry.slice(slash + 1));
    if (network === null || !Number.isInteger(bits) || bits < 0 || bits > 32) {
      // A malformed entry is dropped rather than silently widened to match everything,
      // which is what treating it as /0 would do.
      continue;
    }
    // `/0` would shift by 32, which JavaScript evaluates as a shift by 0 — the mask
    // becomes 0xffffffff and the range matches only itself. Spelled out instead.
    const mask = bits === 0 ? 0 : (0xff_ff_ff_ff << (32 - bits)) >>> 0;
    ranges.push({ network: (network & mask) >>> 0, mask });
  }

  return (ip: string) => {
    if (exact.has(ip)) return true;

    // Proxies and Node itself hand back IPv4 addresses in v6 form. Without this,
    // 127.0.0.1 arrives as ::ffff:127.0.0.1 and matches nothing on the list.
    const normalised = ip.startsWith('::ffff:') ? ip.slice('::ffff:'.length) : ip;
    if (normalised !== ip && exact.has(normalised)) return true;

    const value = toV4(normalised);
    if (value === null) return false;
    return ranges.some((range) => ((value & range.mask) >>> 0) === range.network);
  };
}

/**
 * Constant-time string comparison, for the username.
 *
 * The password goes through argon2, which is constant-time by construction; the username
 * would otherwise be compared with `===` and leak its length and prefix. It is not a
 * secret in the way the password is, but it is one of two things an attacker needs, and
 * making it free to learn is a choice with no upside.
 */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

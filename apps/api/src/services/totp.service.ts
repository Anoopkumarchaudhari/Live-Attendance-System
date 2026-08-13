import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * TOTP — RFC 6238, the six digits an authenticator app shows.
 *
 * WRITTEN OUT RATHER THAN INSTALLED. It is forty lines of HMAC and a base32 decoder, and
 * this is the second factor on the one console that can see every tenant in the system —
 * a dependency here is a supply-chain hole on the highest-value credential in the
 * product. `otplib` alone pulls in four packages. node:crypto has everything needed.
 *
 * THE PARAMETERS ARE NOT CONFIGURABLE, on purpose. SHA-1, 6 digits, a 30-second step:
 * every authenticator app in existence assumes exactly these, and the ones that support
 * anything else make you say so in the enrolment URI. A knob here would be a way to
 * generate a secret nobody's phone can read.
 */

const DIGITS = 6;
const STEP_SECONDS = 30;

/**
 * How many steps either side of now are accepted.
 *
 * ONE, which is 30 seconds of slack in each direction. Phone clocks drift, and somebody
 * typing a code as it rolls over must not be told their password is wrong. Widening this
 * multiplies the number of codes valid at any instant, and a 6-digit code is only worth
 * a million guesses to begin with — which is why the login route is rate-limited and
 * locks out, rather than this being loosened.
 */
const WINDOW = 1;

/**
 * base32 -> bytes, RFC 4648 without padding.
 *
 * Authenticator apps speak base32 and nothing else — it is what the `otpauth://` URI
 * carries — so a secret in any other encoding is one no phone can enrol. Lowercase and
 * the spaces people paste from a printed key are tolerated; `=` padding is stripped.
 *
 * Throws on an invalid character rather than skipping it. A silent skip would decode
 * a typo'd secret into a DIFFERENT valid secret, and the failure would surface as
 * "the code is always wrong" with nothing to point at.
 */
export function decodeBase32(secret: string): Buffer {
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = secret.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();

  let bits = 0;
  let value = 0;
  const out: number[] = [];

  for (const char of cleaned) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) {
      throw new Error(
        `DEV_CONSOLE_TOTP_SECRET is not valid base32: "${char}" is not in A-Z or 2-7. ` +
          `Generate one with: node scripts/make-totp-secret.mjs`,
      );
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }

  return Buffer.from(out);
}

/** The code for one 30-second step. Exported so the tests can generate a real one. */
export function codeForStep(secret: Buffer, step: number): string {
  // The counter is 8 bytes, big-endian. Written through a BigInt because a step number
  // is fine in 32 bits today and the spec's field is 64 — and `<<` in JavaScript is a
  // 32-bit operation that would silently wrap.
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));

  const digest = createHmac('sha1', secret).update(counter).digest();

  /*
   * Dynamic truncation (RFC 4226 §5.3): the low nibble of the last byte picks where to
   * read four bytes from, and the top bit is masked off so the result is always positive.
   *
   * Read through the Buffer accessors rather than by index. `noUncheckedIndexedAccess`
   * types `digest[i]` as possibly undefined, and the alternative was five non-null
   * assertions across the one calculation in this file that must not be wrong — these
   * are bounds-checked at runtime and say what they read. A SHA-1 digest is 20 bytes and
   * the offset is at most 15, so the 4-byte read is always in range.
   */
  const offset = digest.readUInt8(digest.length - 1) & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7f_ff_ff_ff;

  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * Is this the code the app is showing?
 *
 * CONSTANT-TIME COMPARISON, and it matters more here than it looks. The candidates are
 * generated locally and compared one at a time, so a `===` would leak how many leading
 * digits were right through timing — over enough attempts that reduces a million
 * guesses to sixty.
 *
 * Returns false rather than throwing for a malformed input: a code with letters in it is
 * a wrong code, not a server error, and a 500 on the login route tells an attacker their
 * input reached something interesting.
 */
export function verifyTotp(secretBase32: string, code: string, now: Date = new Date()): boolean {
  const cleaned = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(cleaned)) return false;

  let secret: Buffer;
  try {
    secret = decodeBase32(secretBase32);
  } catch {
    return false;
  }
  if (secret.length === 0) return false;

  const step = Math.floor(now.getTime() / 1000 / STEP_SECONDS);
  const supplied = Buffer.from(cleaned, 'utf8');

  /*
   * EVERY candidate is compared even after one matches. Returning early on a hit would
   * make a code from the previous step measurably slower to accept than one from the
   * current step, which says something about the clock skew being exploited.
   */
  let matched = false;
  for (let drift = -WINDOW; drift <= WINDOW; drift += 1) {
    const candidate = Buffer.from(codeForStep(secret, step + drift), 'utf8');
    if (candidate.length === supplied.length && timingSafeEqual(candidate, supplied)) {
      matched = true;
    }
  }
  return matched;
}

/**
 * The `otpauth://` URI an authenticator app scans, for the enrolment script.
 *
 * The label carries an issuer AND an account name because a phone with three of these
 * on it shows only the label — "LiveAttendance" alone is indistinguishable from a
 * customer's own account if you ever have one.
 */
export function enrolmentUri(secretBase32: string, account: string, issuer: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret: secretBase32.replace(/[\s-]/g, '').toUpperCase(),
    issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/**
 * Generates the developer console's credentials — CLAUDE.md Phase 10.
 *
 *   node scripts/make-console-credentials.mjs [username]
 *
 * Prints three values to paste into .env, and an `otpauth://` URI to enrol in an
 * authenticator app. It prints the PASSWORD ONCE and stores it nowhere: what goes in the
 * file is an argon2 hash, and if the password is lost the fix is to run this again.
 *
 * WHY THIS EXISTS AS A SCRIPT. The console's password and TOTP secret are the only
 * credentials in the product that no user interface can ever set — there is no "sign up"
 * for it, and there must not be. Without this, enrolling means knowing to hash with
 * argon2id at the right parameters and to encode 20 random bytes as base32, and the
 * likely outcome of not knowing is a weak password or a secret no phone can read.
 *
 * DEV_CONSOLE_PATH is generated too, because it is not a decoration. It keeps the console
 * out of scanner logs, and a memorable one defeats that on the first opportunistic crawl.
 */

import { randomBytes } from 'node:crypto';
// A bare specifier, resolved from the ROOT node_modules — which is why argon2 is a
// devDependency of the workspace root as well as of the API. Reaching into
// apps/api/node_modules directly works under pnpm today and breaks the moment the
// dependency is hoisted differently, and scripts/tsconfig.json cannot resolve it either.
import argon2 from 'argon2';

const ISSUER = 'LiveAttendance';
const account = process.argv[2] ?? 'root';

/** The same parameters crypto.service.ts uses. A weaker hash here is a weaker console. */
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 1,
};

/**
 * base32, RFC 4648 — the ONLY encoding an authenticator app understands.
 *
 * This replaces a hex secret that make-dev-env.mjs used to generate. Hex looks like a
 * secret and is not one here: `0`, `1`, `8` and `9` are not in the base32 alphabet, so
 * every app rejects it, and the symptom is "my code is always wrong" with nothing to
 * point at.
 *
 * 20 bytes is what RFC 4226 recommends and what every generator emits.
 *
 * @param {Buffer} bytes
 * @returns {string}
 */
function base32(bytes) {
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let out = '';
  let bits = 0;
  let value = 0;

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

// 24 random bytes as base64url — long enough that guessing it is not a strategy, and
// nothing about it is meant to be typed from memory.
const password = randomBytes(24).toString('base64url');
const secret = base32(randomBytes(20));
const path = randomBytes(8).toString('hex');
const hash = await argon2.hash(password, ARGON2_OPTIONS);

const uri =
  `otpauth://totp/${encodeURIComponent(`${ISSUER}:${account}`)}` +
  `?secret=${secret}&issuer=${ISSUER}&algorithm=SHA1&digits=6&period=30`;

process.stdout.write(`
Developer console credentials
=============================

PASTE INTO .env  (replacing the DEV_CONSOLE_* block):

DEV_CONSOLE_PATH="${path}"
DEV_CONSOLE_USERNAME="${account}"
DEV_CONSOLE_PASSWORD_HASH="${hash}"
DEV_CONSOLE_TOTP_SECRET="${secret}"

ENROL THE SECOND FACTOR — add this to your authenticator app:

  ${uri}

  Or enter the key by hand:  ${secret}

THE PASSWORD, SHOWN ONCE AND STORED NOWHERE:

  ${password}

  Put it in a password manager now. Only its argon2 hash goes in .env, so it
  cannot be recovered from there — losing it means running this script again.

The console is then at:  /ctrl/${path}

Restart the API after editing .env. The path is baked into the routes at boot,
so a running process still serves the old one.

`);

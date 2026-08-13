/**
 * Generates a local .env from .env.example with real random secrets.
 *
 * Run once after cloning: `node scripts/make-dev-env.mjs`
 * Refuses to overwrite an existing .env — regenerating JWT_SECRET silently would
 * invalidate every session and look like a login bug.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const OUT = '.env';
if (existsSync(OUT)) {
  console.error(`${OUT} already exists — delete it first if you really want new secrets.`);
  process.exit(1);
}

/**
 * Replaces one `KEY=...` line, wherever it sits in the file.
 *
 * @param {string} text  The .env.example contents as they stand.
 * @param {string} key   The variable to rewrite. Interpolated into a RegExp, so it must
 *                       be a plain name — every caller below passes a literal.
 * @param {string} value
 * @returns {string}
 */
const set = (text, key, value) =>
  text.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}="${value}"`);

/**
 * base32, RFC 4648 — what an authenticator app reads. Kept in step with the copy in
 * scripts/make-console-credentials.mjs, which is the one anybody actually enrols from.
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

let env = readFileSync('.env.example', 'utf8');

env = set(env, 'JWT_SECRET', randomBytes(48).toString('base64url'));
env = set(env, 'OTP_PEPPER', randomBytes(24).toString('base64url'));
env = set(env, 'FIELD_ENCRYPTION_KEY', randomBytes(32).toString('hex'));

/*
 * The developer console is BUILT now, so these are real credentials rather than
 * placeholders — but they are deliberately left UNUSABLE by this script.
 *
 * A password hash cannot be generated here without either hashing a password this script
 * prints (which then lives in a terminal scrollback and in nobody's password manager) or
 * inventing a default one (which is how a cross-tenant console ends up with the same
 * password on every developer machine on earth). `verifyPassword` returns false for a
 * malformed stored hash rather than throwing, so this value fails the login cleanly.
 *
 * Run `node scripts/make-console-credentials.mjs` to enrol properly. The TOTP secret is
 * generated as base32 because that is the only encoding an authenticator app reads — the
 * hex this used to emit contains 0, 1, 8 and 9, which are not in the base32 alphabet.
 */
env = set(env, 'DEV_CONSOLE_PASSWORD_HASH', 'run-scripts-make-console-credentials-mjs');
env = set(env, 'DEV_CONSOLE_TOTP_SECRET', base32(randomBytes(20)));

// Local dev services from docker-compose.yml.
env = set(env, 'SMTP_HOST', 'localhost');
env = set(env, 'S3_ENDPOINT', 'http://127.0.0.1:9000');
env = set(env, 'S3_ACCESS_KEY_ID', 'minioadmin');
env = set(env, 'S3_SECRET_ACCESS_KEY', 'minioadmin');
env = set(env, 'SQLITE_PATH', './.data/outbox.db');

env = env
  .replace('liveattendance_app:PASS@', 'liveattendance_app:app_dev_password@')
  .replace('liveattendance_owner:PASS@', 'liveattendance_owner:owner_dev_password@')
  .replace('liveattendance_ro:PASS@', 'liveattendance_ro:ro_dev_password@');

writeFileSync(OUT, env);
console.log(`Wrote ${OUT} with freshly generated secrets.`);

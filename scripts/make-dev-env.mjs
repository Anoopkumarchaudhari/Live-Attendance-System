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

let env = readFileSync('.env.example', 'utf8');

env = set(env, 'JWT_SECRET', randomBytes(48).toString('base64url'));
env = set(env, 'OTP_PEPPER', randomBytes(24).toString('base64url'));
env = set(env, 'FIELD_ENCRYPTION_KEY', randomBytes(32).toString('hex'));

// Placeholder: Phase 10 replaces this with a real argon2 hash. It is not a
// credential yet, and the dev console is not built until then.
env = set(env, 'DEV_CONSOLE_PASSWORD_HASH', 'replace-with-argon2-hash-in-phase-10');
env = set(env, 'DEV_CONSOLE_TOTP_SECRET', randomBytes(20).toString('hex').toUpperCase());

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

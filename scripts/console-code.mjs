/**
 * Prints the developer console's current TOTP code.
 *
 *   node scripts/console-code.mjs
 *
 * A CONVENIENCE FOR LOCAL DEVELOPMENT, and specifically NOT a bypass. The console
 * demands a second factor on localhost exactly as it does in production, because a
 * `NODE_ENV === 'development'` branch around a second factor is the kind of thing that
 * survives a merge and reaches a server. This does not weaken that check — it computes
 * the same code an authenticator app would, from the same secret, using the same code
 * path the server verifies with.
 *
 * WHAT IT ASSUMES, and why that is not a hole: that whoever runs it can already read
 * .env. Anybody who can do that already holds DEV_CONSOLE_TOTP_SECRET, JWT_SECRET and
 * the database password — the second factor was never protecting against them. It
 * protects against somebody who has the password and not the machine.
 *
 * On a SERVER, enrol a real authenticator app instead. Leaving this reachable there
 * turns "something you have" into "something the server has", which is nothing.
 */

import { existsSync, readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_PATH = join(ROOT, '.env');

if (!existsSync(ENV_PATH)) {
  process.stderr.write(`No .env at ${ENV_PATH}. Run: node scripts/make-dev-env.mjs\n`);
  process.exit(1);
}

/** @param {string} key @returns {string} */
function fromEnvFile(key) {
  for (const rawLine of readFileSync(ENV_PATH, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith(`${key}=`)) continue;
    const rest = line.slice(key.length + 1).trim();
    const quoted = /^"([^"]*)"|^'([^']*)'/.exec(rest);
    return quoted ? (quoted[1] ?? quoted[2] ?? '') : rest;
  }
  return '';
}

const secret = fromEnvFile('DEV_CONSOLE_TOTP_SECRET');
const path = fromEnvFile('DEV_CONSOLE_PATH');
const username = fromEnvFile('DEV_CONSOLE_USERNAME');

if (!secret) {
  process.stderr.write(
    'DEV_CONSOLE_TOTP_SECRET is empty. Run: node scripts/make-console-credentials.mjs\n',
  );
  process.exit(1);
}

/**
 * base32 -> bytes. Kept in step with apps/api/src/services/totp.service.ts, which is
 * what the server verifies with — a divergence here would print codes that are refused.
 *
 * @param {string} value
 * @returns {Buffer}
 */
function decodeBase32(value) {
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = value.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();

  let bits = 0;
  let acc = 0;
  const out = [];

  for (const char of cleaned) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) {
      process.stderr.write(
        `DEV_CONSOLE_TOTP_SECRET is not base32: "${char}" is not in A-Z or 2-7.\n` +
          `Hex secrets do not work — regenerate with scripts/make-console-credentials.mjs\n`,
      );
      process.exit(1);
    }
    acc = (acc << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >>> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

/** @param {Buffer} key @param {number} step @returns {string} */
function codeForStep(key, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest.readUInt8(digest.length - 1) & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7f_ff_ff_ff) % 1_000_000).padStart(6, '0');
}

const key = decodeBase32(secret);
const now = Math.floor(Date.now() / 1000);
const step = Math.floor(now / 30);
const remaining = 30 - (now % 30);

process.stdout.write(`
  ${codeForStep(key, step)}   — good for ${remaining}s
  ${codeForStep(key, step + 1)}   — next

  http://localhost:3000/ctrl/${path}
  username: ${username}

`);

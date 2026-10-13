import argon2 from 'argon2';
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Password hashing, OTP hashing, and the encrypted columns.
 *
 * No module-scope mutable state here, and nothing per-company — the ESLint rule on
 * services/ enforces that, and this file has no reason to want it.
 */

/**
 * argon2id, 64 MB memory, t=3 (§3.6). Memory cost is what makes GPU cracking
 * expensive; iteration count alone does not.
 */
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65_536, // 64 MiB, in KiB
  timeCost: 3,
  parallelism: 1,
} as const;

export async function hashPassword(plaintext: string): Promise<string> {
  return argon2.hash(plaintext, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, plaintext: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plaintext);
  } catch {
    // A malformed stored hash must read as "wrong password", not as a 500 that tells
    // an attacker this particular account is interesting.
    return false;
  }
}

/**
 * Anti-enumeration (§3.6): an unknown email and a wrong password must be
 * indistinguishable in message AND timing. Verifying against this hash when no user
 * is found spends the same ~100ms of argon2 work as the real path, so the response
 * time does not reveal whether the account exists.
 *
 * Generated once per process from random bytes — a checked-in constant would be a
 * known-plaintext hash sitting in the repository.
 */
const DUMMY_PASSWORD_HASH = await argon2.hash(randomBytes(32).toString('hex'), ARGON2_OPTIONS);

export async function burnPasswordVerification(): Promise<void> {
  await argon2.verify(DUMMY_PASSWORD_HASH, 'never-matches').catch(() => false);
}

/**
 * OTPs are stored as sha256(code + pepper) — never the plaintext, in the database or
 * in a log line. sha256 rather than argon2 on purpose: a 6-digit code has only a
 * million possibilities, so the hash is not what protects it. Attempt limits and the
 * 10-minute TTL are. Using argon2 here would add ~100ms to every verification for no
 * security gain, on a path that is rate-limited anyway.
 *
 * The pepper lives in env, not in the database, so a dump of otp_challenges alone
 * cannot be brute-forced offline.
 */
export function hashOtp(code: string, pepper: string): string {
  return createHash('sha256').update(`${code}${pepper}`).digest('hex');
}

export function verifyOtpHash(code: string, pepper: string, storedHash: string): boolean {
  const candidate = Buffer.from(hashOtp(code, pepper), 'hex');
  let stored: Buffer;
  try {
    stored = Buffer.from(storedHash, 'hex');
  } catch {
    return false;
  }
  if (candidate.length !== stored.length) return false;
  // Constant-time: a length-independent early return would leak the prefix.
  return timingSafeEqual(candidate, stored);
}

/** Six digits, uniformly distributed. Math.random() is not a CSPRNG. */
export function generateOtpCode(): string {
  // Rejection sampling: 2^32 is not a multiple of 1,000,000, so taking a modulo of a
  // raw 32-bit draw would make low codes very slightly more likely.
  const LIMIT = Math.floor(0xff_ff_ff_ff / 1_000_000) * 1_000_000;
  let draw: number;
  do {
    draw = randomBytes(4).readUInt32BE(0);
  } while (draw >= LIMIT);
  return String(draw % 1_000_000).padStart(6, '0');
}

/**
 * AES-256-GCM for the Aadhaar column and for the passwords saved against subscriptions
 * (0036) — the two values the schema must be able to give back, so cannot hash.
 *
 * CLAUDE.md's own recommendation is to drop the field: it serves no attendance
 * purpose and materially increases DPDP exposure. This exists so that the schema is
 * honoured if the field is kept — not as an endorsement of keeping it.
 *
 * Layout: [12-byte IV][16-byte auth tag][ciphertext]. GCM authenticates, so a
 * tampered ciphertext throws on decrypt rather than returning garbage.
 */
const IV_BYTES = 12;
const TAG_BYTES = 16;

function keyFrom(hexKey: string): Buffer {
  const key = Buffer.from(hexKey, 'hex');
  if (key.length !== 32) {
    throw new Error('FIELD_ENCRYPTION_KEY must decode to exactly 32 bytes (64 hex chars).');
  }
  return key;
}

export function encryptField(plaintext: string, hexKey: string): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(hexKey), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

export function decryptField(payload: Buffer, hexKey: string): string {
  if (payload.length < IV_BYTES + TAG_BYTES) {
    throw new Error('Encrypted field is too short to contain an IV and auth tag.');
  }
  const iv = payload.subarray(0, IV_BYTES);
  const tag = payload.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = payload.subarray(IV_BYTES + TAG_BYTES);

  const decipher = createDecipheriv('aes-256-gcm', keyFrom(hexKey), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** Only the last four digits are ever returned, and never from a list endpoint. */
export function lastFour(value: string): string {
  return value.slice(-4);
}

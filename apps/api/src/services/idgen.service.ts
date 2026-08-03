import { randomBytes } from 'node:crypto';

/**
 * Company codes.
 *
 * §11 requires "10+ chars mixed alphabet" specifically to resist enumeration: the
 * join endpoint takes a company code, so a guessable code lets anyone request
 * membership of a company they found by counting upward. Sequential or short codes
 * would make that trivial.
 */

/**
 * Crockford base32, minus I, L, O and U. The first three are excluded because they
 * are indistinguishable from 1 and 0 when a code is read off a screen and typed into
 * a phone — and this code is meant to be read off a screen and typed into a phone.
 * U is excluded so random draws cannot spell the obvious four-letter words.
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 12;

/**
 * 32^12 ≈ 1.15e18. With the join endpoint limited to 5 attempts per IP per hour,
 * exhausting even a millionth of that space is not a thing that happens.
 */
export function generateCompanyCode(): string {
  // Rejection sampling on each byte: 256 is 8 × 32, so a plain modulo happens to be
  // uniform here — but the guard means changing ALPHABET later cannot silently
  // introduce bias.
  const limit = Math.floor(256 / ALPHABET.length) * ALPHABET.length;
  let out = '';
  while (out.length < CODE_LENGTH) {
    for (const byte of randomBytes(CODE_LENGTH)) {
      if (byte >= limit) continue;
      out += ALPHABET[byte % ALPHABET.length];
      if (out.length === CODE_LENGTH) break;
    }
  }
  // Grouped for reading aloud: XXXX-XXXX-XXXX.
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}`;
}

/** Accepts what a human typed: any case, spaces or hyphens anywhere, or neither. */
export function normaliseCompanyCode(input: string): string {
  const bare = input.toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (bare.length !== CODE_LENGTH) return input.trim().toUpperCase();
  return `${bare.slice(0, 4)}-${bare.slice(4, 8)}-${bare.slice(8, 12)}`;
}

/**
 * Employee codes are NOT generated here. They come from attendance_rules.emp_id_next
 * via UPDATE ... RETURNING, which takes a row lock so two concurrent approvals
 * serialise into two different codes. Generating them in the application would
 * reintroduce exactly the race the row lock exists to prevent.
 */
export function formatEmployeeCode(prefix: string, sequence: number): string {
  return `${prefix}${sequence}`;
}

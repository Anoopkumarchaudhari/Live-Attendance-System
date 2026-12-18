import { z } from 'zod';

/** Reusable primitives. Used by BOTH the client form and the server route (§ conventions). */

export const Uuid = z.string().uuid();

/** citext in the DB, so compare lowercased everywhere above it. */
export const Email = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(254)
  .email('Enter a valid email address.');

/**
 * argon2id does the real work; length is the only thing worth enforcing at the edge.
 * No composition rules — they push people toward Password1! and away from length.
 */
export const Password = z
  .string()
  .min(10, 'Use at least 10 characters.')
  .max(200, 'Passwords longer than 200 characters are not accepted.');

/**
 * The password a SIGN-IN form accepts: anything non-empty. Length rules belong where a
 * password is CHOSEN; enforcing them at sign-in only locks out somebody whose password
 * was set under a different rule — the QR join below accepts 8 characters, and a sign-in
 * that demanded 10 would refuse those people at the door with a validation error.
 */
export const LoginPassword = z
  .string()
  .min(1, 'Enter your password.')
  .max(200, 'Passwords longer than 200 characters are not accepted.');

/**
 * The QR join page's password: at least 8 characters. Shorter than `Password` on
 * purpose — that page is filled in on a phone, standing up, by somebody who has just
 * scanned a code on a wall, and every request it makes still waits for the owner's
 * approval before it can do anything.
 */
export const JoinPassword = z
  .string()
  .min(8, 'Use at least 8 characters.')
  .max(200, 'Passwords longer than 200 characters are not accepted.');

/**
 * ISO calendar day, e.g. '2026-07-29'. Day keys are `date` in the DB, never timestamptz.
 *
 * ROUND-TRIPPED, not merely parsed. V8 reads '2026-02-30' as the 2nd of March rather than
 * as nothing, so a NaN check alone let an impossible day through to PostgreSQL, which
 * refused it with a 500 where the form deserved a 400 naming the field.
 */
export const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a date as YYYY-MM-DD.')
  .refine((s) => {
    const parsed = Date.parse(`${s}T00:00:00Z`);
    return !Number.isNaN(parsed) && new Date(parsed).toISOString().slice(0, 10) === s;
  }, 'Not a real calendar date.');

/** 'HH:MM', matching the `time` columns in attendance_rules. */
export const TimeOfDay = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected a time as HH:MM.');

/** '2026-07' — the payroll period key, char(7) in payroll_snapshots. */
export const PeriodKey = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected a period as YYYY-MM.');

/**
 * Money crosses the wire as a decimal string, never a JS number. IEEE doubles cannot
 * represent 0.1 exactly, and the engine works in decimal.js against NUMERIC(12,2).
 * A number here would round-trip 21938.71 into something that is not 21938.71.
 */
export const Money = z
  .string()
  .regex(/^-?\d{1,10}(\.\d{1,2})?$/, 'Expected an amount with at most 2 decimal places.');

export const Percent = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,2})?$/, 'Expected a percentage.')
  .refine((s) => Number(s) >= 0 && Number(s) <= 100, 'Must be between 0 and 100.');

/** GSTIN is optional everywhere, but if present it is exactly 15 chars (companies CHECK). */
export const Gstin = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[0-9A-Z]{15}$/, 'A GSTIN is 15 characters.');

/** Employee-facing company code. 10+ mixed chars to resist enumeration (§11). */
export const CompanyCode = z
  .string()
  .trim()
  .toUpperCase()
  .min(10, 'Company codes are at least 10 characters.')
  .max(24);

export const EmployeeCode = z.string().trim().toUpperCase().min(3).max(16);

/** Six digits, entered as six single-char inputs with paste support (§3.3). */
export const OtpCode = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.');

export const Coordinates = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  /** Metres, from the browser Geolocation API. Compared against the fence radius. */
  accuracy: z.number().min(0).max(100_000),
});

/** Idempotency key minted by the client so an offline replay cannot double-punch. */
export const ClientEventId = Uuid;

export const Pagination = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
});

export const DateRange = z
  .object({ from: IsoDate, to: IsoDate })
  .refine((r) => r.from <= r.to, { message: 'The start date must not be after the end date.' });

/**
 * One error envelope for the whole API. Codes are SCREAMING_SNAKE and every
 * user-facing message says what to do next.
 */
export const ApiError = z.object({
  error: z.object({
    code: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});

export type Coordinates = z.infer<typeof Coordinates>;
export type DateRange = z.infer<typeof DateRange>;
export type ApiError = z.infer<typeof ApiError>;

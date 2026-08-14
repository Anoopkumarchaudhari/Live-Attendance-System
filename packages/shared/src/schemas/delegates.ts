import { z } from 'zod';
import { DelegateArea } from '../enums.js';
import { Email, Password, Uuid } from './common.js';

/**
 * Delegate accounts — people who may LOOK at the owner console and change nothing.
 *
 * WHY THEY EXIST. An owner is one person, and the console holds things others
 * legitimately need to see: a supervisor checking who is in, a clerk reading the
 * attendance a payroll run is built on. The alternative people actually use is sharing
 * the owner's password, which shares everything — salaries, the roster, the power to
 * correct attendance — and leaves an audit trail that says the owner did it.
 *
 * WHAT A PERMISSION IS: one console screen, readable. Not an action, not a record. A
 * delegate cannot write at all, so there is no "can approve leave" to grant — and that
 * is enforced three ways over (route guard, RLS, and a read-only transaction), not by
 * this schema.
 */

/**
 * The username, and the rules are about ambiguity rather than taste.
 *
 * No spaces or punctuation beyond `.`, `_` and `-`: it is typed on a phone keyboard at
 * a gate, and `supervisor 1` versus `supervisor1` is a support call. Lower-cased on the
 * way in because the column is citext — storing `Ravi` and matching `ravi` would work,
 * and then the owner's list would show a name that is not quite what they typed.
 */
export const DelegateUsername = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'A username needs at least three characters.')
  .max(40)
  .regex(
    /^[a-z0-9._-]+$/,
    'Use letters, numbers, dots, underscores or hyphens — no spaces.',
  );

export const DelegateCreateRequest = z.object({
  username: DelegateUsername,
  name: z.string().trim().min(2, 'Give the account a name, so the list is readable.').max(80),
  /**
   * THEIR address, not the owner's. It receives the sign-in code, so an account without
   * one could never complete a login. The owner is emailed separately when a sign-in
   * happens — that is the visibility, and it does not require them to relay a code at
   * nine in the morning.
   */
  email: Email,
  password: Password,
  permissions: z.array(DelegateArea).default([]),
});

/**
 * Editing one. The password is absent on purpose: changing somebody's password is a
 * different action with different consequences, and folding it into the same form is
 * how it gets done by accident while ticking a box.
 */
export const DelegateUpdateRequest = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  email: Email.optional(),
  permissions: z.array(DelegateArea).optional(),
  isActive: z.boolean().optional(),
});

export const DelegateSetPasswordRequest = z.object({ password: Password });

export const DelegateLoginRequest = z.object({
  username: DelegateUsername,
  password: Password,
});

export const DelegateLoginVerifyRequest = z.object({
  username: DelegateUsername,
  code: z.string().regex(/^\d{6}$/, 'The code is six digits.'),
  /**
   * The ticket /auth/login/delegate issues once the password is accepted. See
   * `MfaTokenClaims` — without it this leg asked for a username and a code, neither of
   * which is a password, and a delegate can read a company's whole attendance history.
   */
  mfaToken: z.string().min(1),
});

export const Delegate = z.object({
  id: Uuid,
  username: z.string(),
  name: z.string(),
  email: Email,
  permissions: z.array(DelegateArea),
  isActive: z.boolean(),
  lastLoginAt: z.string().nullable(),
  createdAt: z.string(),
});

export type DelegateCreateRequest = z.infer<typeof DelegateCreateRequest>;
export type DelegateUpdateRequest = z.infer<typeof DelegateUpdateRequest>;
export type DelegateLoginRequest = z.infer<typeof DelegateLoginRequest>;
export type Delegate = z.infer<typeof Delegate>;

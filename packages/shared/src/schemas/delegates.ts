import { z } from 'zod';
import { DELEGATE_CHANGEABLE_AREAS, DelegateArea } from '../enums.js';
import { Email, Password, Uuid } from './common.js';

/**
 * Delegate accounts ("Designate Owner") — people who may use parts of the owner console.
 *
 * WHY THEY EXIST. An owner is one person, and the console holds things others
 * legitimately need: a supervisor checking who is in, a clerk reading the attendance a
 * payroll run is built on, a manager approving leave while the owner is away. The
 * alternative people actually use is sharing the owner's password, which shares
 * everything — salaries, the roster, the power to correct attendance — and leaves an
 * audit trail that says the owner did it.
 *
 * WHAT A PERMISSION IS: one console screen, at one of two levels.
 *
 *   permissions       the screens they may OPEN and read.
 *   writePermissions  the screens on which they may also CHANGE things. Always a subset
 *                     of the first — the server adds any missing screen to `permissions`
 *                     rather than storing an account that may change what it cannot see.
 *
 * A screen with no write permission is read-only in the strong sense: the transaction is
 * opened READ ONLY and the role satisfies no owner-gated policy. A change is made with
 * the owner's authority and recorded in the audit trail under the delegate's own name.
 * None of that is enforced by this schema — see requireOwner.
 */

/**
 * The change list, refused when it names a screen with nothing on it to change. Saying
 * so beats storing a grant that does nothing and then showing it on the account.
 */
const CHANGEABLE: ReadonlySet<string> = new Set(DELEGATE_CHANGEABLE_AREAS);

const WritePermissions = z
  .array(DelegateArea)
  .refine((areas) => areas.every((area) => CHANGEABLE.has(area)), {
    message:
      'Dashboard, Live and Salary can only be viewed — there is nothing on them to change.',
  });

/**
 * THERE IS NO USERNAME (migration 0034), and there used to be.
 *
 * A delegate signed in with a username that had to be unique across every company on
 * the platform, because the sign-in form carries no company code. "manager" therefore
 * belonged to whichever company asked first; every owner after that was refused, and the
 * refusal told them something about a company that was not theirs. The account's EMAIL
 * is the sign-in now — the same thing an owner and a member of staff type, and the one
 * identifier a delegate cannot be without, since their sign-in code is sent to it.
 */
export const DelegateCreateRequest = z.object({
  name: z.string().trim().min(2, 'Give the account a name, so the list is readable.').max(80),
  /**
   * THEIR address, not the owner's — and what they sign in with. It also receives the
   * sign-in code, so the same inbox proves both halves. The owner is emailed separately
   * when a sign-in happens — that is the visibility, and it does not require them to
   * relay a code at nine in the morning.
   *
   * One address holds one viewing account across the whole platform; that is enforced by
   * delegate_directory's primary key, not here.
   */
  email: Email,
  password: Password,
  permissions: z.array(DelegateArea).default([]),
  writePermissions: WritePermissions.default([]),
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
  /**
   * Sent WITH `permissions` by the console, which always saves the whole grid. Sent
   * alone, it replaces the change list and leaves the view list as it was — plus any
   * screen it names, since a screen somebody may change is one they must be able to see.
   */
  writePermissions: WritePermissions.optional(),
  isActive: z.boolean().optional(),
});

export const DelegateSetPasswordRequest = z.object({ password: Password });

export const DelegateLoginRequest = z.object({
  email: Email,
  password: Password,
});

export const DelegateLoginVerifyRequest = z.object({
  email: Email,
  code: z.string().regex(/^\d{6}$/, 'The code is six digits.'),
  /**
   * The ticket /auth/login/delegate issues once the password is accepted. See
   * `MfaTokenClaims` — without it this leg asked for an address and a code, neither of
   * which is a password, and a delegate can read a company's whole attendance history.
   */
  mfaToken: z.string().min(1),
});

export const Delegate = z.object({
  id: Uuid,
  name: z.string(),
  email: Email,
  permissions: z.array(DelegateArea),
  /** The screens they may change as well as view. Always within `permissions`. */
  writePermissions: z.array(DelegateArea),
  isActive: z.boolean(),
  lastLoginAt: z.string().nullable(),
  /** Set while too many wrong passwords have the account locked; null otherwise. */
  lockedUntil: z.string().nullable(),
  createdAt: z.string(),
});

export type DelegateCreateRequest = z.infer<typeof DelegateCreateRequest>;
export type DelegateUpdateRequest = z.infer<typeof DelegateUpdateRequest>;
export type DelegateLoginRequest = z.infer<typeof DelegateLoginRequest>;
export type Delegate = z.infer<typeof Delegate>;

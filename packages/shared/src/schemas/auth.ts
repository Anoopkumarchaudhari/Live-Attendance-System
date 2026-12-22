import { z } from 'zod';
import {
  CompanyCode,
  Email,
  EmployeeCode,
  LoginPassword,
  OtpCode,
  Password,
  Uuid,
} from './common.js';
import { DelegateArea, PublicOtpPurpose, SessionRole, UserRole, UserStatus } from '../enums.js';

/**
 * Owner logs in with email alone — the partial unique index users_owner_email_unique
 * makes an owner email globally unique, so it resolves one row without a company code.
 */
export const OwnerLoginRequest = z.object({
  email: Email,
  password: LoginPassword,
});

/**
 * Employee logs in with email and password. The company code is gone from the form.
 *
 * IT USED TO BE REQUIRED, and for a real reason: employee emails were unique only
 * within a company, so the code was what resolved the tenant before the password could
 * be checked. 0024 replaced that with `user_directory` — an email now names exactly one
 * account anywhere in the system, and the lookup resolves the company the same way the
 * owner sign-in always has.
 *
 * `companyCode` SURVIVES AS OPTIONAL rather than being deleted. This is a PWA: a phone
 * running a service worker cached before the change still posts the old body, and a
 * strict schema would answer that with a validation error on the sign-in form — the one
 * screen from which a person cannot update anything. When present it is checked against
 * the company the email resolved to, so an old client that sends a mismatched code
 * still gets told, rather than being signed into a company it did not name.
 */
export const EmployeeLoginRequest = z.object({
  email: Email,
  password: LoginPassword,
  companyCode: CompanyCode.optional(),
});

/**
 * `PublicOtpPurpose`, not `OtpPurpose` — see the note on it. A caller may ask for a
 * signup or password-reset code; a LOGIN code is issued by the login routes themselves,
 * after a password has been checked, and must not be obtainable without one.
 */
export const OtpRequestBody = z.object({
  email: Email,
  purpose: PublicOtpPurpose,
});

/**
 * Same restriction, and for a second reason: a challenge is consumed by five wrong
 * guesses, so an unrestricted verify lets anybody burn a live login code belonging to
 * somebody who is in the middle of signing in.
 */
export const OtpVerifyBody = z.object({
  email: Email,
  purpose: PublicOtpPurpose,
  code: OtpCode,
});

/**
 * The second leg of the owner sign-in.
 *
 * THE `mfaToken` IS WHAT MAKES THIS A SECOND LEG rather than a first one. Without it
 * this route took an email and a code, and a code could be had from /auth/otp/request
 * by anyone — so a password was never checked anywhere on the path and the account's
 * lockout never engaged. The ticket is issued by /auth/login/owner and only after
 * argon2 has accepted the password, which is what binds the two halves together.
 */
export const OwnerLoginVerifyRequest = z.object({
  email: Email,
  code: OtpCode,
  mfaToken: z.string().min(1),
});

/**
 * Deliberately uniform. Anti-enumeration (§3.6): an unknown email and a wrong
 * password must be indistinguishable in message AND timing, so neither the shape nor
 * the content of this response may vary between those two cases.
 */
export const AuthChallengeResponse = z.object({
  challengeId: Uuid,
  /** Seconds until the code expires — 600. Drives the client countdown. */
  expiresIn: z.number().int().positive(),
  /** Seconds before "Resend" enables — 60, enforced server-side too. */
  resendAfter: z.number().int().nonnegative(),
});

export const SessionUser = z.object({
  id: Uuid,
  name: z.string(),
  email: Email,
  role: UserRole,
  status: UserStatus,
  employeeCode: EmployeeCode.nullable(),
  photoUrl: z.string().url().nullable(),
  companyId: Uuid,
  companyName: z.string(),
  companyCode: CompanyCode,
  /** The company's IANA zone. Every local-date derivation on the client uses this. */
  timezone: z.string(),
});

/**
 * The refresh token never appears in a body — it is an httpOnly, Secure,
 * SameSite=Strict cookie. Only the 15-minute access token crosses in JSON.
 */
export const LoginResponse = z.object({
  accessToken: z.string(),
  expiresIn: z.number().int().positive(),
  user: SessionUser,
});

/**
 * THE VISION APP'S SESSION — apps/mobile/DEVELOPMENT.md, "How the app signs in".
 *
 * A native app has no cookie jar it can rely on across restarts, so a request that
 * marks itself with `X-Vision-Client: native` gets the two long-lived values in the
 * body instead, and keeps them in the phone's secure storage.
 *
 * THE EXCEPTION, NOT A SECOND DOOR. The website never sends the header, and a refresh
 * that arrived with a COOKIE never answers with a body token whatever headers it
 * carries — so a script injected into the website gains nothing by claiming to be the
 * app: the long-lived token it would want is the one in the cookie, and that one never
 * leaves it.
 */
export const NATIVE_CLIENT_HEADER = 'x-vision-client';
export const NATIVE_CLIENT_VALUE = 'native';
/**
 * The phone's identity, sent back by the app on every request. Carries the same signed
 * value the website's `la_device` cookie does and is verified by the same code, so the
 * app cannot choose an identity either — see device.service.
 */
export const NATIVE_DEVICE_HEADER = 'x-vision-device';

export const NativeLoginResponse = LoginResponse.extend({
  refreshToken: z.string().min(1),
  deviceToken: z.string().min(1),
});

/** Body of /auth/refresh and /auth/logout from the app. */
export const NativeRefreshRequest = z.object({
  refreshToken: z.string().min(1).max(4096),
  include: z.literal('me').optional(),
});

export const NativeRefreshResponse = z.object({
  accessToken: z.string(),
  expiresIn: z.number().int().positive(),
  refreshToken: z.string().min(1),
  me: z.object({ user: SessionUser, today: z.string() }).optional(),
});

export const AccessTokenClaims = z.object({
  sub: Uuid,
  /**
   * `SessionRole`, not `UserRole` — the extra value is 'viewer', a delegate account.
   *
   * The DATABASE enum still has two values, which is what keeps 'system' impossible to
   * claim from a token (0006). Widening the session role does not touch that argument:
   * 'viewer' is producible only by the delegate login, and it satisfies
   * `app_sees_all_users()` while never satisfying `app_is_owner()`.
   */
  role: SessionRole,
  companyId: Uuid,
  employeeCode: EmployeeCode.nullable(),
  /**
   * Which console areas a delegate may open, as they stood when the token was signed.
   * Absent for a real user, whose access is decided by their role rather than by a list.
   *
   * NOT WHAT THE GUARD DECIDES ON. `requireOwner` reads the delegate's row on every
   * request anyway (to see whether the account is still switched on), and takes both the
   * view and the change lists from that read — so taking a permission away bites on the
   * delegate's next request, not when this token lapses. That matters more now that a
   * permission can be the power to change something.
   */
  permissions: z.array(DelegateArea).optional(),
  typ: z.literal('access'),
});

export const RefreshTokenClaims = z.object({
  sub: Uuid,
  companyId: Uuid,
  /** Stored so logout and password change can revoke it. */
  jti: Uuid,
  typ: z.literal('refresh'),
});

export const OnboardingTokenClaims = z.object({
  email: Email,
  step: z.number().int().min(1).max(4),
  typ: z.literal('onboarding'),
});

/**
 * "This password was accepted; a code is on its way." Nothing more.
 *
 * IT AUTHORISES NOTHING ON ITS OWN. Every route below the sign-in demands an access
 * token, and this is not one — `typ` is checked on every verify precisely so the three
 * kinds cannot stand in for each other. Holding this without the emailed code gets you
 * exactly as far as holding the password did, which is the point: it is the receipt for
 * the factor already proved, so the second leg can tell a genuine continuation from a
 * stranger arriving with a code and an email address.
 *
 * `sub` and `companyId` are re-checked against the account the second leg resolves, so
 * a ticket for one account cannot be spent on another.
 */
export const MfaTokenClaims = z.object({
  sub: Uuid,
  companyId: Uuid,
  /** Which sign-in issued it. An owner's ticket is not a delegate's. */
  kind: z.enum(['owner', 'delegate']),
  typ: z.literal('mfa'),
});

/**
 * Resetting a password from inside the console.
 *
 * NO CURRENT PASSWORD. The emailed code is the whole proof: it is the second factor the
 * account already signs in with, and it is what stands between this route and an
 * unattended screen. Anyone who cannot read the mailbox cannot finish, whether or not
 * they know the old password — so asking for the old one bought a person who has
 * forgotten it nothing but a trip to the sign-in page.
 *
 * The confirmation field is a typo guard, not a credential, so it stays on the client
 * where the mismatch can be shown next to the box that caused it.
 */
export const ChangePasswordRequest = z.object({
  newPassword: Password,
  code: OtpCode,
});

/**
 * "I have forgotten my password" — step one, which sends a code and nothing else.
 *
 * THE COMPANY CODE IS OPTIONAL, and since 0024 it is no longer needed by anybody:
 * every email resolves one account through `user_directory`, owner and employee alike.
 * It is still accepted because a cached client may send it, and it still narrows the
 * lookup when it does — but a person who has forgotten their password is very often the
 * same person who has forgotten the code, and this route no longer asks for both.
 *
 * This route answers identically whether or not the account exists (§3.6
 * anti-enumeration), so nothing here may be shaped to say which case it was.
 */
export const ForgotPasswordRequest = z.object({
  email: Email,
  companyCode: CompanyCode.optional(),
});

/**
 * Step two: the code, and the password to set.
 *
 * NO CURRENT PASSWORD, deliberately — the whole premise is that it is not known. The
 * emailed code is the proof of control, which is why the code is consumed here and why
 * every existing session is revoked when it succeeds: a reset that leaves the old
 * sessions alive protects nobody from the case it exists for.
 */
export const ResetPasswordRequest = z.object({
  email: Email,
  companyCode: CompanyCode.optional(),
  code: OtpCode,
  newPassword: Password,
});

/**
 * Changing the address an owner signs in with — step one, which sends a code to the NEW
 * address and changes nothing.
 *
 * WHY THIS IS NOT A FIELD ON THE PROFILE FORM. The owner's sign-in is a password and then
 * a code emailed to this address. An address saved with a typo in it is therefore an
 * account nobody can sign in to again — the code goes to a mailbox that does not exist,
 * and the reset flow sends its code to the same place. So the new address has to PROVE it
 * receives mail before the account is pointed at it.
 *
 * THE CURRENT PASSWORD IS ASKED FOR, unlike the in-console password change. There, the
 * emailed code is the proof and it goes to the address already on file. Here the code
 * goes to an address the CALLER chose, so it proves nothing about who they are — only
 * the password does. Without it, anybody at an unlocked screen could move the account to
 * their own mailbox and then reset the password through it.
 */
export const EmailChangeRequest = z.object({
  newEmail: Email,
  /** Checked, not validated: a wrong one is a wrong password, not a malformed request. */
  password: z.string().min(1, 'Enter your current password.').max(200),
});

/**
 * Step two: the code that arrived at the new address — AND THE PASSWORD AGAIN.
 *
 * The repeat is what binds the two steps together. A code is matched on address and
 * purpose alone, so without it this step would accept a code that somebody else's
 * account had sent to the same mailbox: sign in as yourself, have a code sent to your own
 * address, then present it from a victim's unlocked session. The password is the one
 * thing in the exchange that belongs to THIS account.
 */
export const EmailChangeVerifyRequest = EmailChangeRequest.extend({ code: OtpCode });

export type EmailChangeRequest = z.infer<typeof EmailChangeRequest>;
export type EmailChangeVerifyRequest = z.infer<typeof EmailChangeVerifyRequest>;
export type ForgotPasswordRequest = z.infer<typeof ForgotPasswordRequest>;
export type ResetPasswordRequest = z.infer<typeof ResetPasswordRequest>;
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequest>;

export type OwnerLoginRequest = z.infer<typeof OwnerLoginRequest>;
export type EmployeeLoginRequest = z.infer<typeof EmployeeLoginRequest>;
export type LoginResponse = z.infer<typeof LoginResponse>;
export type SessionUser = z.infer<typeof SessionUser>;
export type NativeLoginResponse = z.infer<typeof NativeLoginResponse>;
export type NativeRefreshRequest = z.infer<typeof NativeRefreshRequest>;
export type NativeRefreshResponse = z.infer<typeof NativeRefreshResponse>;
export type AccessTokenClaims = z.infer<typeof AccessTokenClaims>;
export type RefreshTokenClaims = z.infer<typeof RefreshTokenClaims>;
export type OnboardingTokenClaims = z.infer<typeof OnboardingTokenClaims>;

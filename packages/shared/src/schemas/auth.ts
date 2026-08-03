import { z } from 'zod';
import { CompanyCode, Email, EmployeeCode, OtpCode, Password, Uuid } from './common.js';
import { OtpPurpose, UserRole, UserStatus } from '../enums.js';

/**
 * Owner logs in with email alone — the partial unique index users_owner_email_unique
 * makes an owner email globally unique, so it resolves one row without a company code.
 */
export const OwnerLoginRequest = z.object({
  email: Email,
  password: Password,
});

/**
 * Employee logs in with a company code, because employee emails are only unique
 * within a company (UNIQUE (company_id, email)).
 */
export const EmployeeLoginRequest = z.object({
  email: Email,
  password: Password,
  companyCode: CompanyCode,
});

export const OtpRequestBody = z.object({
  email: Email,
  purpose: OtpPurpose,
});

export const OtpVerifyBody = z.object({
  email: Email,
  purpose: OtpPurpose,
  code: OtpCode,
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

export const AccessTokenClaims = z.object({
  sub: Uuid,
  role: UserRole,
  companyId: Uuid,
  employeeCode: EmployeeCode.nullable(),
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

export const ChangePasswordRequest = z.object({
  currentPassword: Password,
  newPassword: Password,
  code: OtpCode,
});

export type OwnerLoginRequest = z.infer<typeof OwnerLoginRequest>;
export type EmployeeLoginRequest = z.infer<typeof EmployeeLoginRequest>;
export type LoginResponse = z.infer<typeof LoginResponse>;
export type SessionUser = z.infer<typeof SessionUser>;
export type AccessTokenClaims = z.infer<typeof AccessTokenClaims>;
export type RefreshTokenClaims = z.infer<typeof RefreshTokenClaims>;
export type OnboardingTokenClaims = z.infer<typeof OnboardingTokenClaims>;

import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  MFA_TOKEN_TTL_SECONDS,
  ONBOARDING_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  AccessTokenClaims,
  MfaTokenClaims,
  OnboardingTokenClaims,
  RefreshTokenClaims,
} from '@liveattendance/shared';

/**
 * One JWT_SECRET for all three token types. v1 used a per-tenant secret; that is
 * unnecessary here because the companyId claim is only trusted after verification
 * and RLS derives its predicate from the verified value.
 *
 * `typ` is checked on every verify. Without it, a long-lived refresh token would be
 * accepted as a 15-minute access token — same signature, same secret, and the whole
 * point of the short access TTL evaporates.
 */

const ALGORITHM = 'HS256' as const;
const ISSUER = 'liveattendance';

export interface AccessPayload {
  sub: string;
  /**
   * 'viewer' is a delegate — an account that can read a company's console and write
   * nothing. The DATABASE enum still has two values, which is what keeps 'system'
   * unforgeable from a token (0006); this is the SESSION role, and the two lists were
   * never the same thing. See SESSION_ROLE in the shared enums.
   */
  role: 'owner' | 'employee' | 'viewer';
  companyId: string;
  employeeCode: string | null;
  /** Console areas a delegate may read. Absent for a real user. */
  permissions?: readonly string[];
}

export interface RefreshPayload {
  sub: string;
  companyId: string;
  jti: string;
}

export interface OnboardingPayload {
  email: string;
  step: number;
}

export interface MfaPayload {
  sub: string;
  companyId: string;
  kind: 'owner' | 'delegate';
}

export class TokenError extends Error {
  constructor(
    message: string,
    readonly reason: 'expired' | 'invalid',
  ) {
    super(message);
    this.name = 'TokenError';
  }
}

export function signAccessToken(secret: string, payload: AccessPayload): string {
  return jwt.sign({ ...payload, typ: 'access' }, secret, {
    algorithm: ALGORITHM,
    issuer: ISSUER,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
  });
}

export function signRefreshToken(
  secret: string,
  payload: Omit<RefreshPayload, 'jti'>,
): { token: string; jti: string; expiresAt: Date } {
  const jti = randomUUID();
  const token = jwt.sign({ ...payload, jti, typ: 'refresh' }, secret, {
    algorithm: ALGORITHM,
    issuer: ISSUER,
    expiresIn: REFRESH_TOKEN_TTL_SECONDS,
  });
  return { token, jti, expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000) };
}

/**
 * The SAME session, with its expiry pushed forward — what makes a session last until
 * sign-out rather than a fixed span after sign-in.
 *
 * Same `jti`, so everything that ends a session by revoking its row (logout, password
 * change, deactivation) still ends this one: the renewed cookie is worthless the moment
 * the row is revoked, exactly like the one it replaces.
 */
export function renewRefreshToken(
  secret: string,
  payload: RefreshPayload,
): { token: string; expiresAt: Date } {
  const token = jwt.sign({ ...payload, typ: 'refresh' }, secret, {
    algorithm: ALGORITHM,
    issuer: ISSUER,
    expiresIn: REFRESH_TOKEN_TTL_SECONDS,
  });
  return { token, expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000) };
}

/**
 * The receipt for a password that has already been accepted.
 *
 * Short-lived by construction — it expires with the code it accompanies — and worth
 * nothing on its own: `typ` is 'mfa', so every other verify in this file rejects it.
 */
export function signMfaToken(secret: string, payload: MfaPayload): string {
  return jwt.sign({ ...payload, typ: 'mfa' }, secret, {
    algorithm: ALGORITHM,
    issuer: ISSUER,
    expiresIn: MFA_TOKEN_TTL_SECONDS,
  });
}

export function signOnboardingToken(secret: string, payload: OnboardingPayload): string {
  return jwt.sign({ ...payload, typ: 'onboarding' }, secret, {
    algorithm: ALGORITHM,
    issuer: ISSUER,
    expiresIn: ONBOARDING_TOKEN_TTL_SECONDS,
  });
}

/**
 * `algorithms` is pinned. Without it, jsonwebtoken will honour whatever `alg` the
 * token header claims — including `none`, which makes every signature optional.
 */
function verify(secret: string, token: string): Record<string, unknown> {
  try {
    const decoded = jwt.verify(token, secret, { algorithms: [ALGORITHM], issuer: ISSUER });
    if (typeof decoded === 'string') throw new TokenError('Token payload is not an object', 'invalid');
    return decoded as Record<string, unknown>;
  } catch (e) {
    if (e instanceof TokenError) throw e;
    const name = (e as Error).name;
    throw new TokenError(
      name === 'TokenExpiredError' ? 'Token has expired' : 'Token is not valid',
      name === 'TokenExpiredError' ? 'expired' : 'invalid',
    );
  }
}

export function verifyAccessToken(secret: string, token: string): AccessPayload {
  const parsed = AccessTokenClaims.safeParse(verify(secret, token));
  if (!parsed.success) throw new TokenError('Not an access token', 'invalid');
  return {
    sub: parsed.data.sub,
    role: parsed.data.role,
    companyId: parsed.data.companyId,
    employeeCode: parsed.data.employeeCode,
    /*
     * Carried through explicitly. This function rebuilds the payload field by field
     * rather than returning the parsed object, which is the right instinct — but it
     * means a new claim is silently dropped unless it is named here, and a delegate
     * whose permissions vanished in transit is refused every screen they were granted.
     */
    ...(parsed.data.permissions ? { permissions: parsed.data.permissions } : {}),
  };
}

export function verifyRefreshToken(secret: string, token: string): RefreshPayload {
  const parsed = RefreshTokenClaims.safeParse(verify(secret, token));
  if (!parsed.success) throw new TokenError('Not a refresh token', 'invalid');
  return { sub: parsed.data.sub, companyId: parsed.data.companyId, jti: parsed.data.jti };
}

export function verifyMfaToken(secret: string, token: string): MfaPayload {
  const parsed = MfaTokenClaims.safeParse(verify(secret, token));
  if (!parsed.success) throw new TokenError('Not an MFA token', 'invalid');
  return { sub: parsed.data.sub, companyId: parsed.data.companyId, kind: parsed.data.kind };
}

export function verifyOnboardingToken(secret: string, token: string): OnboardingPayload {
  const parsed = OnboardingTokenClaims.safeParse(verify(secret, token));
  if (!parsed.success) throw new TokenError('Not an onboarding token', 'invalid');
  return { email: parsed.data.email, step: parsed.data.step };
}

/** httpOnly + Secure + SameSite=Strict, per §3.1. Never readable from JavaScript. */
export const REFRESH_COOKIE_NAME = 'la_refresh';

export function refreshCookieOptions(isProduction: boolean) {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'strict' as const,
    path: '/api/auth',
    maxAge: REFRESH_TOKEN_TTL_SECONDS,
  };
}

/**
 * The SESSION HINT. Not a credential — it holds one word, the role.
 *
 * It exists because the refresh cookie above is deliberately unreadable: httpOnly, and
 * scoped to /api/auth so the browser does not even send it on a page navigation. That is
 * right for a token, but it leaves the web app unable to answer "is this browser signed
 * in?" while rendering a page — so a returning owner was shown the marketing landing page
 * and had to sign in again to find their console.
 *
 * This cookie answers exactly that one question, and nothing else. Possessing it grants
 * nothing: every API route still demands the access token, and every session restore
 * still goes through the refresh token. The worst a forged one can do is send its own
 * browser to a console that will tell it to sign in.
 *
 * The three options that differ from the refresh cookie are each load-bearing:
 *
 *   - path '/'      so it is sent on ordinary page navigations, which is the entire point.
 *   - sameSite lax  so it survives arriving from somewhere else — a link in an email, a
 *                   search result. Under 'strict' the first visit of every session would
 *                   show the landing page anyway, which is the case being fixed.
 *   - httpOnly off  so the web app can DELETE it the moment a session restore fails.
 *                   Without that, a revoked-but-not-logged-out session bounces between
 *                   the landing page and a console that refuses it, forever.
 */
export const SESSION_HINT_COOKIE_NAME = 'la_session';

export function sessionHintCookieOptions(isProduction: boolean) {
  return {
    httpOnly: false,
    secure: isProduction,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: REFRESH_TOKEN_TTL_SECONDS,
  };
}

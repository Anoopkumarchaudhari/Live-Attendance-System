import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  EmployeeLoginRequest,
  MAX_FAILED_LOGINS,
  OtpRequestBody,
  OtpVerifyBody,
  OwnerLoginRequest,
  type OtpPurpose,
} from '@liveattendance/shared';

import type { Env } from '../env.js';
import { AppError } from '../plugins/errorHandler.plugin.js';
import { LOGIN_LIMIT, OTP_LIMIT } from '../plugins/rateLimit.plugin.js';
import { burnPasswordVerification, verifyPassword } from '../services/crypto.service.js';
import { issueOtp, verifyOtp } from '../services/otp.service.js';
import { otpMessage, type Mailer } from '../services/mail.service.js';
import { normaliseCompanyCode } from '../services/idgen.service.js';
import type { Storage } from '../services/storage.service.js';
import {
  loadCompany,
  loadCompanyByCode,
  localDateFor,
  type CompanyCache,
} from '../services/company.service.js';
import {
  REFRESH_COOKIE_NAME,
  refreshCookieOptions,
  SESSION_HINT_COOKIE_NAME,
  sessionHintCookieOptions,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  TokenError,
} from '../services/token.service.js';

interface Options {
  pool: Pool;
  env: Env;
  mailer: Mailer;
  companyCache: CompanyCache;
  /**
   * Only to sign the company logo link that /auth/me carries.
   *
   * Auth has no other business with storage, and the dependency is worth it: the header
   * of both consoles is drawn from this one response, so the alternative is every shell
   * making a second request on every load to fetch one URL.
   */
  storage: Storage;
}

interface LoginRow {
  id: string;
  name: string;
  email: string;
  role: 'owner' | 'employee';
  status: 'pending' | 'approved' | 'rejected' | 'inactive';
  employee_code: string | null;
  password_hash: string;
  failed_logins: number;
  locked_until: Date | null;
  photo_key: string | null;
}

/**
 * ANTI-ENUMERATION (§3.6).
 *
 * Unknown email and wrong password must be indistinguishable in message AND timing.
 * Every failure below returns this exact object, and the no-user path spends the same
 * argon2 work as the real one via burnPasswordVerification() — otherwise a ~100ms
 * difference between "no such account" and "wrong password" turns the login form into
 * an account-existence oracle, which is the whole attack this defends against.
 */
function invalidCredentials(): AppError {
  return new AppError(
    401,
    'INVALID_CREDENTIALS',
    'That email and password combination is not correct. Check both and try again.',
  );
}

export async function authRoutes(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { pool, env, mailer, companyCache, storage } = opts;
  const isProduction = env.NODE_ENV === 'production';

  /** Reads the credential row for an email inside a proper tenant transaction. */
  async function findUser(
    companyId: string,
    email: string,
    role?: 'owner' | 'employee',
  ): Promise<LoginRow | null> {
    return fastify.withCompany(companyId, async (client: PoolClient) => {
      const { rows } = await client.query<LoginRow>(
        `SELECT id, name, email, role, status, employee_code, password_hash,
                failed_logins, locked_until, photo_key
           FROM users
          WHERE email = $1 ${role ? 'AND role = $2' : ''}`,
        role ? [email, role] : [email],
      );
      return rows[0] ?? null;
    });
  }

  /**
   * Lockout after 5 failures with exponential unlock (§3.6). Doubling from one
   * minute means a script gets ~9 tries in the first hour instead of thousands,
   * while a person who mistypes twice is never locked out at all.
   */
  async function recordFailure(companyId: string, user: LoginRow): Promise<void> {
    const failures = user.failed_logins + 1;
    const lockMinutes =
      failures < MAX_FAILED_LOGINS ? 0 : Math.min(2 ** (failures - MAX_FAILED_LOGINS), 60);

    await fastify.withCompany(companyId, async (client) => {
      await client.query(
        `UPDATE users
            SET failed_logins = $1,
                locked_until = CASE WHEN $2 > 0
                                    THEN now() + make_interval(mins => $2)
                                    ELSE locked_until END
          WHERE id = $3`,
        [failures, lockMinutes, user.id],
      );
    });
  }

  async function recordSuccess(companyId: string, userId: string): Promise<void> {
    await fastify.withCompany(companyId, async (client) => {
      await client.query(
        `UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now()
          WHERE id = $1`,
        [userId],
      );
    });
  }

  /** Issues the pair and records the refresh jti so logout and revoke-all can work. */
  async function establishSession(
    reply: FastifyReply,
    req: FastifyRequest,
    user: LoginRow,
    companyId: string,
  ) {
    const accessToken = signAccessToken(env.JWT_SECRET, {
      sub: user.id,
      role: user.role,
      companyId,
      employeeCode: user.employee_code,
    });

    const refresh = signRefreshToken(env.JWT_SECRET, { sub: user.id, companyId });

    await fastify.withTenant(
      { companyId, userId: user.id, role: user.role, today: '1970-01-01' },
      async (client) => {
        await client.query(
          `INSERT INTO refresh_sessions
             (jti, company_id, user_id, expires_at, user_agent, ip, last_seen_at)
           VALUES ($1, $2, $3, $4, $5, $6, now())`,
          [
            refresh.jti,
            companyId,
            user.id,
            refresh.expiresAt,
            String(req.headers['user-agent'] ?? ''),
            req.ip,
          ],
        );
      },
    );

    reply.setCookie(REFRESH_COOKIE_NAME, refresh.token, refreshCookieOptions(isProduction));
    setSessionHint(reply, user.role);
    return accessToken;
  }

  /**
   * Writes the readable "which console does this browser belong to" cookie.
   *
   * Kept next to the refresh cookie rather than anywhere clever, because the two must
   * always move together: a hint without a session sends somebody to a console that
   * turns them away, and a session without a hint puts a signed-in person back on the
   * marketing page. Every place that sets or clears one does the same to the other.
   */
  function setSessionHint(reply: FastifyReply, role: 'owner' | 'employee'): void {
    reply.setCookie(SESSION_HINT_COOKIE_NAME, role, sessionHintCookieOptions(isProduction));
  }

  function clearSessionHint(reply: FastifyReply): void {
    reply.clearCookie(SESSION_HINT_COOKIE_NAME, sessionHintCookieOptions(isProduction));
  }

  /**
   * A short-lived link to the company's logo, or null.
   *
   * NEVER THROWS, and that is the whole reason it is a function rather than an inline
   * await. This runs inside /auth/me, which is what every console calls before it can
   * render anything at all — a storage outage taking down the session restore would put
   * both consoles on "please sign in" over a missing decoration. Null means the shells
   * show the platform mark, exactly as they do for a company with no logo set.
   */
  async function signCompanyLogo(
    req: FastifyRequest,
    logoKey: string | null | undefined,
  ): Promise<string | null> {
    if (!logoKey) return null;
    try {
      return await storage.createDownloadUrl(logoKey);
    } catch (err) {
      req.log.warn({ err }, 'could not sign the company logo URL');
      return null;
    }
  }

  async function sessionUser(req: FastifyRequest, companyId: string, user: LoginRow) {
    const company = await loadCompany(pool, companyCache, companyId);
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      status: user.status,
      employeeCode: user.employee_code,
      photoUrl: null,
      companyId,
      companyName: company?.name ?? '',
      companyCode: company?.companyCode ?? '',
      // The console header shows this in place of the platform mark, so it travels with
      // the session rather than costing every shell a second request on load.
      companyLogoUrl: await signCompanyLogo(req, company?.logoKey),
      timezone: company?.timezone ?? env.DEFAULT_TIMEZONE,
    };
  }

  // -------------------------------------------------------------------------
  // OTP
  // -------------------------------------------------------------------------
  fastify.post('/auth/otp/request', { config: { rateLimit: OTP_LIMIT } }, async (req) => {
    const body = OtpRequestBody.parse(req.body);
    const result = await issueOtp(pool, env.OTP_PEPPER, body.email, body.purpose);

    if (!result.ok) {
      throw new AppError(
        429,
        result.reason === 'cooldown' ? 'RESEND_TOO_SOON' : 'TOO_MANY_CODES',
        result.reason === 'cooldown'
          ? `Wait ${result.retryAfterSeconds} seconds before asking for another code.`
          : 'Too many codes requested. Try again in about 15 minutes.',
      );
    }

    const message = otpMessage(result.code, body.purpose, env.NODE_ENV === 'production' ? 'LiveAttendance' : 'LiveAttendance (dev)');

    try {
      await mailer.send({ to: body.email, ...message });
    } catch (err) {
      /**
       * The challenge row is written BEFORE the send, so a mail failure leaves a live
       * challenge nobody can answer — and its 60-second resend cooldown then blocks
       * the retry. The user is stuck for a minute with a generic 500 and no idea why.
       *
       * Consuming it here releases the cooldown so "try again" works immediately, and
       * the error names the real cause instead of blaming the user's input.
       */
      await pool
        .query(
          `UPDATE otp_challenges SET consumed_at = now()
            WHERE email = $1 AND purpose = $2 AND consumed_at IS NULL`,
          [body.email, body.purpose],
        )
        .catch(() => {});

      req.log.error({ err }, 'could not send the verification email');
      throw new AppError(
        502,
        'EMAIL_SEND_FAILED',
        'We could not send the verification email just now. Try again in a moment — ' +
          'if it keeps failing, the mail server may be misconfigured.',
      );
    }

    // The code itself is never in the response, and never in a log line.
    return { challengeId: body.purpose, expiresIn: result.expiresIn, resendAfter: result.resendAfter };
  });

  fastify.post('/auth/otp/verify', { config: { rateLimit: OTP_LIMIT } }, async (req) => {
    const body = OtpVerifyBody.parse(req.body);
    const result = await verifyOtp(pool, env.OTP_PEPPER, body.email, body.purpose, body.code);

    if (!result.ok) {
      if (result.reason === 'exhausted') {
        // §3.3: "5 failures kills the challenge." The client must go back and
        // request a new code rather than keep typing into a dead one.
        throw new AppError(
          429,
          'OTP_ATTEMPTS_EXHAUSTED',
          'Too many incorrect codes. Request a new one to continue.',
        );
      }
      if (result.reason === 'expired' || result.reason === 'no_challenge') {
        throw new AppError(
          410,
          'OTP_EXPIRED',
          'That code has expired. Request a new one to continue.',
        );
      }
      throw new AppError(
        400,
        'OTP_INCORRECT',
        `That code is not correct. ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? '' : 's'} left.`,
      );
    }

    // Signup verification is the gate on the provisioning transaction, so record it.
    if (body.purpose === 'signup') {
      await pool.query(
        `UPDATE pending_signups SET email_verified = true, updated_at = now() WHERE email = $1`,
        [body.email],
      );
    }

    return { verified: true, purpose: body.purpose satisfies OtpPurpose };
  });

  // -------------------------------------------------------------------------
  // Owner login: email + password + OTP (§3.6)
  //
  // The email resolves a company through owner_directory, which exists outside RLS
  // precisely because this lookup happens before any tenant context can be set.
  // -------------------------------------------------------------------------
  fastify.post('/auth/login/owner', { config: { rateLimit: LOGIN_LIMIT } }, async (req, reply) => {
    const body = OwnerLoginRequest.parse(req.body);

    const { rows: directory } = await pool.query<{ company_id: string }>(
      `SELECT company_id FROM owner_directory WHERE email = $1`,
      [body.email],
    );
    const companyId = directory[0]?.company_id;

    if (!companyId) {
      await burnPasswordVerification();
      throw invalidCredentials();
    }

    const user = await findUser(companyId, body.email, 'owner');
    if (!user) {
      await burnPasswordVerification();
      throw invalidCredentials();
    }

    if (user.locked_until && user.locked_until > new Date()) {
      throw new AppError(
        423,
        'ACCOUNT_LOCKED',
        'Too many failed attempts. Try again shortly, or reset your password.',
      );
    }

    if (!(await verifyPassword(user.password_hash, body.password))) {
      await recordFailure(companyId, user);
      throw invalidCredentials();
    }

    const company = await loadCompany(pool, companyCache, companyId, { skipCache: true });
    if (!company || company.status !== 'active') {
      throw new AppError(403, 'COMPANY_INACTIVE', 'This company account is not active.');
    }

    // Password is correct; now the second factor. Nothing is issued yet.
    const otp = await issueOtp(pool, env.OTP_PEPPER, body.email, 'login');

    /**
     * A throttled issuance used to fall through to a 200 with no email sent — the
     * form advanced to "check your inbox" while nothing was on its way, which reads
     * as mail being broken. Refusing loudly tells the person what to actually do.
     */
    if (!otp.ok) {
      throw new AppError(
        429,
        otp.reason === 'cooldown' ? 'RESEND_TOO_SOON' : 'TOO_MANY_CODES',
        otp.reason === 'cooldown'
          ? `We emailed you a code less than a minute ago — check your inbox, or try again in ${otp.retryAfterSeconds} seconds.`
          : 'Too many codes were requested. Wait about 15 minutes, then sign in again.',
      );
    }

    try {
      const message = otpMessage(otp.code, 'login', 'LiveAttendance');
      await mailer.send({ to: body.email, ...message });
    } catch (err) {
      // Same recovery as /auth/otp/request: a dead challenge would hold the
      // 60-second cooldown against the retry, so it is consumed before failing.
      await pool
        .query(
          `UPDATE otp_challenges SET consumed_at = now()
            WHERE email = $1 AND purpose = 'login' AND consumed_at IS NULL`,
          [body.email],
        )
        .catch(() => {});

      req.log.error({ err }, 'could not send the login verification email');
      throw new AppError(
        502,
        'EMAIL_SEND_FAILED',
        'We could not send the verification email just now. Try again in a moment — ' +
          'if it keeps failing, the mail server may be misconfigured.',
      );
    }

    await recordSuccess(companyId, user.id);

    return reply.status(200).send({
      mfaRequired: true,
      expiresIn: otp.expiresIn,
      resendAfter: otp.resendAfter,
    });
  });

  /** Second leg of owner login: exchange a verified OTP for the token pair. */
  fastify.post('/auth/login/owner/verify', { config: { rateLimit: LOGIN_LIMIT } }, async (req, reply) => {
    const body = OtpVerifyBody.parse({ ...(req.body as object), purpose: 'login' });

    const { rows: directory } = await pool.query<{ company_id: string }>(
      `SELECT company_id FROM owner_directory WHERE email = $1`,
      [body.email],
    );
    const companyId = directory[0]?.company_id;
    if (!companyId) throw invalidCredentials();

    const result = await verifyOtp(pool, env.OTP_PEPPER, body.email, 'login', body.code);
    if (!result.ok) {
      throw new AppError(
        result.reason === 'exhausted' ? 429 : 400,
        result.reason === 'exhausted' ? 'OTP_ATTEMPTS_EXHAUSTED' : 'OTP_INCORRECT',
        result.reason === 'exhausted'
          ? 'Too many incorrect codes. Sign in again to get a new one.'
          : `That code is not correct. ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? '' : 's'} left.`,
      );
    }

    const user = await findUser(companyId, body.email, 'owner');
    if (!user) throw invalidCredentials();

    const accessToken = await establishSession(reply, req, user, companyId);
    return {
      accessToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      user: await sessionUser(req, companyId, user),
    };
  });

  // -------------------------------------------------------------------------
  // Employee login: email + password + company code (§3.6)
  //
  // No RLS problem here: the form carries the code, so the tenant is known before
  // the password is checked. That asymmetry is why users has two unique indexes.
  // -------------------------------------------------------------------------
  fastify.post('/auth/login/employee', { config: { rateLimit: LOGIN_LIMIT } }, async (req, reply) => {
    const body = EmployeeLoginRequest.parse(req.body);

    const company = await loadCompanyByCode(
      pool,
      companyCache,
      normaliseCompanyCode(body.companyCode),
    );

    // A wrong company code is answered exactly like a wrong password. Otherwise the
    // login form tells an attacker which codes are real.
    if (!company || company.status !== 'active') {
      await burnPasswordVerification();
      throw invalidCredentials();
    }

    const user = await findUser(company.id, body.email);
    if (!user) {
      await burnPasswordVerification();
      throw invalidCredentials();
    }

    if (user.locked_until && user.locked_until > new Date()) {
      throw new AppError(
        423,
        'ACCOUNT_LOCKED',
        'Too many failed attempts. Try again shortly, or reset your password.',
      );
    }

    if (!(await verifyPassword(user.password_hash, body.password))) {
      await recordFailure(company.id, user);
      throw invalidCredentials();
    }

    if (user.status === 'rejected' || user.status === 'inactive') {
      throw new AppError(
        403,
        'ACCOUNT_NOT_ACTIVE',
        'This account is no longer active. Contact your employer.',
      );
    }

    /**
     * An owner signing in on the STAFF form lands in the staff console.
     *
     * This route resolves a user by company code and email and never looked at their
     * role, so an owner's own credentials were accepted here — and the app then showed
     * them the employee console: an employee navigation, no Employees or Requests, and
     * every page captioned "your own record only" while they hold owner privileges.
     * Nothing leaks (the token carries their real role either way), but it is the
     * wrong console and there was no way to tell from inside it.
     *
     * Owners have their own sign-in, and their own Live page to punch from, so there
     * is nothing here they need.
     *
     * Checked AFTER the password is verified, deliberately. Refusing earlier would
     * turn this form into an oracle for which addresses own a company — answerable
     * without knowing any password. Somebody who has already proven the password
     * learns nothing new from being redirected.
     */
    if (user.role === 'owner') {
      throw new AppError(
        403,
        'USE_OWNER_SIGN_IN',
        'That account owns this company. Sign in from the owner page to reach your console.',
      );
    }

    await recordSuccess(company.id, user.id);
    const accessToken = await establishSession(reply, req, user, company.id);

    // A pending employee gets a real session on purpose — they need one to see the
    // pending page. requireApproved keeps them off everything else, server-side.
    return {
      accessToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      user: await sessionUser(req, company.id, user),
    };
  });

  // -------------------------------------------------------------------------
  // Refresh and logout
  // -------------------------------------------------------------------------
  fastify.post('/auth/refresh', async (req, reply) => {
    const cookie = req.cookies[REFRESH_COOKIE_NAME];
    if (!cookie) {
      // No session, so no hint may survive: it is what routes the browser away from the
      // landing page, and one left behind here is what makes a redirect loop.
      clearSessionHint(reply);
      throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
    }

    let claims;
    try {
      claims = verifyRefreshToken(env.JWT_SECRET, cookie);
    } catch (e) {
      if (e instanceof TokenError) {
        clearSessionHint(reply);
        throw new AppError(401, 'NOT_AUTHENTICATED', 'Your session expired. Sign in again.');
      }
      throw e;
    }

    // The signature being valid is not enough. Logout and password change revoke by
    // jti, and a token whose signature still verifies must stop working the moment
    // its session row is revoked.
    const session = await fastify.withTenant(
      { companyId: claims.companyId, userId: claims.sub, role: 'employee', today: '1970-01-01' },
      async (client) => {
        const { rows } = await client.query<{ revoked_at: Date | null; expires_at: Date }>(
          `SELECT revoked_at, expires_at FROM refresh_sessions WHERE jti = $1`,
          [claims.jti],
        );
        if (rows[0] && !rows[0].revoked_at) {
          await client.query(`UPDATE refresh_sessions SET last_seen_at = now() WHERE jti = $1`, [
            claims.jti,
          ]);
        }
        return rows[0] ?? null;
      },
    );

    if (!session || session.revoked_at || session.expires_at <= new Date()) {
      reply.clearCookie(REFRESH_COOKIE_NAME, refreshCookieOptions(isProduction));
      clearSessionHint(reply);
      throw new AppError(401, 'SESSION_REVOKED', 'Your session has ended. Sign in again.');
    }

    const company = await loadCompany(pool, companyCache, claims.companyId, { skipCache: true });
    if (!company || company.status !== 'active') {
      clearSessionHint(reply);
      throw new AppError(403, 'COMPANY_INACTIVE', 'This company account is not active.');
    }

    const user = await fastify.withCompany(claims.companyId, async (client) => {
      const { rows } = await client.query<{
        role: 'owner' | 'employee';
        employee_code: string | null;
        status: string;
      }>(`SELECT role, employee_code, status FROM users WHERE id = $1`, [claims.sub]);
      return rows[0] ?? null;
    });

    if (!user || user.status === 'inactive' || user.status === 'rejected') {
      clearSessionHint(reply);
      throw new AppError(403, 'ACCOUNT_NOT_ACTIVE', 'This account is no longer active.');
    }

    /*
     * RENEWED on every restore, so the hint expires with the session rather than
     * outliving it — the console is opened far more often than it is signed into, and a
     * hint that lapsed first would put a signed-in person back on the landing page.
     *
     * The role is re-read from the row above, so an account changed from employee to
     * owner starts being routed to the owner console at the next refresh.
     */
    setSessionHint(reply, user.role);

    return {
      accessToken: signAccessToken(env.JWT_SECRET, {
        sub: claims.sub,
        role: user.role,
        companyId: claims.companyId,
        employeeCode: user.employee_code,
      }),
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    };
  });

  fastify.post('/auth/logout', async (req, reply) => {
    const cookie = req.cookies[REFRESH_COOKIE_NAME];
    if (cookie) {
      try {
        const claims = verifyRefreshToken(env.JWT_SECRET, cookie);
        await fastify.withTenant(
          { companyId: claims.companyId, userId: claims.sub, role: 'employee', today: '1970-01-01' },
          async (client) => {
            await client.query(
              `UPDATE refresh_sessions SET revoked_at = now()
                WHERE jti = $1 AND revoked_at IS NULL`,
              [claims.jti],
            );
          },
        );
      } catch {
        // An unparseable cookie still gets cleared. Logout must never fail.
      }
    }
    reply.clearCookie(REFRESH_COOKIE_NAME, refreshCookieOptions(isProduction));
    clearSessionHint(reply);
    return { ok: true };
  });

  /** §8.2's "active sessions, revoke all". */
  fastify.post(
    '/auth/logout/all',
    { preHandler: fastify.requireAuth },
    async (req, reply) => {
      const tenant = req.tenant;
      if (!tenant) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');

      const revoked = await fastify.withTenant(tenant, async (client) => {
        const { rowCount } = await client.query(
          `UPDATE refresh_sessions SET revoked_at = now()
            WHERE user_id = $1 AND revoked_at IS NULL`,
          [tenant.userId],
        );
        return rowCount ?? 0;
      });

      /*
       * "All" includes the browser asking, so its own cookies go too. Leaving the hint
       * would send this person to a console that immediately turns them away — the one
       * session they can see is the one that looks broken.
       */
      reply.clearCookie(REFRESH_COOKIE_NAME, refreshCookieOptions(isProduction));
      clearSessionHint(reply);

      return { revoked };
    },
  );

  /** Who am I — used by the web app on load to restore session state. */
  fastify.get('/auth/me', { preHandler: fastify.requireAuth }, async (req) => {
    const tenant = req.tenant;
    if (!tenant) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');

    const user = await fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<LoginRow>(
        `SELECT id, name, email, role, status, employee_code, password_hash,
                failed_logins, locked_until, photo_key
           FROM users WHERE id = $1`,
        [tenant.userId],
      );
      return rows[0] ?? null;
    });

    if (!user) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');

    return {
      user: await sessionUser(req, tenant.companyId, user),
      today: localDateFor(req.company?.timezone ?? env.DEFAULT_TIMEZONE),
    };
  });
}

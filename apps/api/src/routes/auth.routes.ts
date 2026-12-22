import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  ChangePasswordRequest,
  EmailChangeRequest,
  EmailChangeVerifyRequest,
  DelegateLoginRequest,
  DelegateLoginVerifyRequest,
  EmployeeLoginRequest,
  ForgotPasswordRequest,
  MAX_FAILED_LOGINS,
  OtpRequestBody,
  OtpVerifyBody,
  OwnerLoginRequest,
  OwnerLoginVerifyRequest,
  ResetPasswordRequest,
  NATIVE_CLIENT_HEADER,
  NATIVE_CLIENT_VALUE,
  NativeRefreshRequest,
  type OtpPurpose,
} from '@liveattendance/shared';

import type { Env } from '../env.js';
import { AppError } from '../plugins/errorHandler.plugin.js';
import { LOGIN_LIMIT, OTP_LIMIT } from '../plugins/rateLimit.plugin.js';
import {
  burnPasswordVerification,
  hashPassword,
  verifyPassword,
} from '../services/crypto.service.js';
import { issueOtp, verifyOtp } from '../services/otp.service.js';
import { writeAudit } from '../services/audit.service.js';
import { knownAreas } from '../services/delegateAccess.service.js';
import {
  delegateSignInMessage,
  emailChangedMessage,
  otpMessage,
  type Mailer,
} from '../services/mail.service.js';
import { normaliseCompanyCode } from '../services/idgen.service.js';
import type { Storage } from '../services/storage.service.js';
import type { Devices } from '../services/device.service.js';
import { flagSharedDeviceLogin } from '../services/deviceWatch.service.js';
import type { Push } from '../services/push.service.js';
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
  signMfaToken,
  renewRefreshToken,
  signRefreshToken,
  verifyMfaToken,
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
  /**
   * Which browser a session was opened on, and the push that tells the owner when one
   * browser opens sessions for several staff accounts in a row — see 0032.
   */
  devices: Devices;
  push: Push;
}

interface LoginRow {
  id: string;
  name: string;
  email: string;
  role: 'owner' | 'employee';
  status: 'pending' | 'approved' | 'rejected' | 'inactive' | 'deleted';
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
  const { pool, env, mailer, companyCache, storage, devices, push } = opts;
  const isProduction = env.NODE_ENV === 'production';

  /**
   * Reads the receipt the first leg issued, or refuses.
   *
   * A MISSING OR STALE TICKET IS ANSWERED LIKE A WRONG CODE — same status, same shape —
   * because the alternative tells a caller holding only an email address that the
   * address is real and that somebody is mid-sign-in on it. The one thing worth saying
   * plainly is that the step has expired, since that is a fact about their own attempt
   * and the fix ("start again") is not otherwise guessable.
   *
   * `kind` is checked, so an owner's ticket cannot be spent on the delegate leg. The
   * account it names is checked by the caller, against the row it resolved.
   */
  function readMfaTicket(token: string, kind: 'owner' | 'delegate') {
    let ticket;
    try {
      ticket = verifyMfaToken(env.JWT_SECRET, token);
    } catch (e) {
      if (e instanceof TokenError && e.reason === 'expired') {
        throw new AppError(
          401,
          'MFA_EXPIRED',
          'That sign-in step has expired. Enter your password again to get a new code.',
        );
      }
      throw invalidCredentials();
    }
    if (ticket.kind !== kind) throw invalidCredentials();
    return ticket;
  }

  /**
   * Which company an email belongs to, before any tenant context exists.
   *
   * This is the lookup that lets the employee sign-in form drop its company code. The
   * table it reads is outside RLS for exactly the reason owner_directory is (0004): at
   * the moment the form is submitted there is no company_id to set, and finding one is
   * the point of the query.
   *
   * IT RESOLVES AT MOST ONE ROW, and that is a schema guarantee rather than a hope —
   * `user_directory.email` is the primary key, which is the same object that enforces
   * global uniqueness on signup. There is no ORDER BY here because there is nothing to
   * order; if that ever stops being true the address has become ambiguous and the sign-in
   * would be picking a company at random, which is worse than failing.
   *
   * A REMOVED ACCOUNT HAS NO ROW. 0024's trigger drops it on deletion, so a deleted
   * person's email resolves to nothing and gets the identical answer a stranger's does.
   */
  async function resolveByEmail(email: string): Promise<string | null> {
    const { rows } = await pool.query<{ company_id: string }>(
      `SELECT company_id FROM user_directory WHERE email = $1`,
      [email],
    );
    /*
     * The ROLE is in that table too, and is deliberately not read here. Refusing an
     * owner on the staff form before their password is checked would turn it into an
     * oracle for which addresses own a company — answerable by anyone, without knowing
     * any password. The role check stays where it is, below argon2.
     */
    return rows[0]?.company_id ?? null;
  }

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

  /**
   * Issues the pair and records the refresh jti so logout and revoke-all can work.
   *
   * ALSO RECORDS WHICH BROWSER THIS IS (0032), and re-issues the device cookie so its
   * expiry slides forward — a phone that is signed into at all keeps one identity
   * indefinitely. The hash is returned alongside the token because the staff sign-in
   * asks a question about it straight afterwards, and when the cookie was minted by this
   * very response there is nothing on the request to read it back from.
   */
  async function establishSession(
    reply: FastifyReply,
    req: FastifyRequest,
    user: LoginRow,
    companyId: string,
    /**
     * The Vision app's sign-in (see NativeLoginResponse). No cookie is set: the two
     * long-lived values come back to the caller, which puts them in the body. Only the
     * staff sign-in passes this — the app is for employees, and the owner and delegate
     * sign-ins stay cookie-only.
     */
    native = false,
  ) {
    const device = devices.resolve(req);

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
             (jti, company_id, user_id, expires_at, user_agent, ip, last_seen_at, device_hash)
           VALUES ($1, $2, $3, $4, $5, $6, now(), $7)`,
          [
            refresh.jti,
            companyId,
            user.id,
            refresh.expiresAt,
            String(req.headers['user-agent'] ?? ''),
            req.ip,
            device.hash,
          ],
        );
      },
    );

    if (native) {
      return {
        accessToken,
        deviceHash: device.hash,
        native: { refreshToken: refresh.token, deviceToken: device.cookie },
      };
    }

    reply.setCookie(REFRESH_COOKIE_NAME, refresh.token, refreshCookieOptions(isProduction));
    setSessionHint(reply, user.role);
    // LAST, after the two session cookies, so the refresh token stays the first
    // Set-Cookie on this response exactly as it was before the device cookie existed.
    devices.remember(reply, device);
    return { accessToken, deviceHash: device.hash, native: null };
  }

  /** Did this request come from the Vision app? See NATIVE_CLIENT_HEADER. */
  function isNative(req: FastifyRequest): boolean {
    return req.headers[NATIVE_CLIENT_HEADER] === NATIVE_CLIENT_VALUE;
  }

  /**
   * Was another staff account using this phone a moment ago? — see 0032.
   *
   * THE SIGN-IN HAS ALREADY SUCCEEDED by the time this runs, and nothing here can undo
   * it. Two colleagues sharing a handset look exactly like one person signing in as two,
   * so this tells the owner and lets them be the judge; refusing would lock an honest
   * borrower out of the only phone they have.
   *
   * NEVER THROWS. It is an observation made on the way out of a sign-in that is already
   * complete, and a database blip in it must not turn a correct password into a 500.
   *
   * Under `withCompany`: the question is about OTHER people's sessions, which
   * `self_only` hides from the person signing in and shows only to the 'system' context.
   */
  async function watchDeviceLogin(
    req: FastifyRequest,
    company: { id: string; timezone: string },
    userId: string,
    deviceHash: string,
  ): Promise<void> {
    try {
      const alert = await fastify.withCompany(company.id, (client) =>
        flagSharedDeviceLogin(client, {
          userId,
          deviceHash,
          today: localDateFor(company.timezone),
        }),
      );
      // After the transaction above has committed, and not awaited: `notifyOwner`
      // never rejects, and the person signing in is not waiting on the owner's phone.
      if (alert) void push.notifyOwner(company.id, alert);
    } catch (err) {
      req.log.warn({ err }, 'shared-device sign-in check failed; sign-in unaffected');
    }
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

  async function sessionUser(
    req: FastifyRequest,
    companyId: string,
    user: Pick<LoginRow, 'id' | 'name' | 'email' | 'role' | 'status' | 'employee_code'>,
  ) {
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
      /*
       * THE PASSWORD'S RECEIPT, and the only place it is ever issued. The second leg
       * refuses to run without one, which is what puts argon2 back on the sign-in path:
       * before this, a code obtained from /auth/otp/request was the whole credential.
       */
      mfaToken: signMfaToken(env.JWT_SECRET, {
        sub: user.id,
        companyId,
        kind: 'owner',
      }),
      expiresIn: otp.expiresIn,
      resendAfter: otp.resendAfter,
    });
  });

  /** Second leg of owner login: exchange a verified OTP for the token pair. */
  fastify.post('/auth/login/owner/verify', { config: { rateLimit: LOGIN_LIMIT } }, async (req, reply) => {
    const body = OwnerLoginVerifyRequest.parse(req.body);
    const ticket = readMfaTicket(body.mfaToken, 'owner');

    const { rows: directory } = await pool.query<{ company_id: string }>(
      `SELECT company_id FROM owner_directory WHERE email = $1`,
      [body.email],
    );
    const companyId = directory[0]?.company_id;
    if (!companyId) throw invalidCredentials();

    /*
     * The ticket must name the account this request is for. Checked BEFORE the code is
     * spent, so a mismatched pair does not consume one of the five attempts on a
     * challenge belonging to somebody else.
     */
    if (ticket.companyId !== companyId) throw invalidCredentials();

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

    // The ticket was issued for THIS row, not merely for this company.
    if (ticket.sub !== user.id) throw invalidCredentials();

    const { accessToken } = await establishSession(reply, req, user, companyId);
    return {
      accessToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      user: await sessionUser(req, companyId, user),
    };
  });

  // -------------------------------------------------------------------------
  // Employee login: email + password (§3.6)
  //
  // THE COMPANY CODE IS GONE FROM THIS FORM, and its absence is the feature.
  //
  // It was there because employee emails were unique only within a company, so the
  // code was what resolved the tenant before a password could be checked. In practice
  // it was the single most common reason a shop-floor worker could not sign in: twelve
  // characters, held by their employer, needed on a phone at the start of a shift.
  //
  // 0024 replaced that mechanism rather than removing a check. `user_directory` makes
  // an email name exactly one account anywhere in the system — the same property the
  // owner sign-in has always relied on — so the tenant is still known before the
  // password is verified, and this route still has no RLS problem to solve.
  // -------------------------------------------------------------------------
  fastify.post('/auth/login/employee', { config: { rateLimit: LOGIN_LIMIT } }, async (req, reply) => {
    const body = EmployeeLoginRequest.parse(req.body);

    const companyId = await resolveByEmail(body.email);
    if (!companyId) {
      await burnPasswordVerification();
      throw invalidCredentials();
    }

    /*
     * `skipCache`, matching the owner sign-in. The route this replaced went through
     * loadCompanyByCode, which never reads the cache at all — so serving a cached row
     * here would quietly weaken the guarantee that deactivating a company stops its
     * staff signing in on the very next request.
     */
    const company = await loadCompany(pool, companyCache, companyId, {
      skipCache: true,
    });
    if (!company || company.status !== 'active') {
      await burnPasswordVerification();
      throw invalidCredentials();
    }

    /*
     * A CACHED CLIENT MAY STILL SEND A CODE, and when it does it is still checked.
     *
     * This is a PWA: a phone whose service worker cached the old form keeps posting the
     * old body for as long as it takes to update. Ignoring the field would be the easy
     * read of "the code is no longer required", and it would mean an old client that
     * names the wrong company is signed into the right one anyway — a silent
     * disagreement between what somebody typed and what happened. So it is treated as
     * an assertion to verify, not as an input to resolve with.
     *
     * A mismatch answers like a wrong password, for the reason it always did: anything
     * else turns the form into a test for which company codes are real.
     */
    if (body.companyCode && normaliseCompanyCode(body.companyCode) !== company.companyCode) {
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

    /*
     * Checked AFTER the password, like the owner-account branch below it, so this is
     * never an oracle for which addresses have accounts in what state.
     *
     * 'deleted' is listed for completeness rather than because it is reachable: 0024's
     * trigger drops a removed account from user_directory, so the lookup above already
     * failed and this route returned "no such email" long before here. If that ever
     * changes, a removed person must still not be let in.
     */
    if (user.status === 'rejected' || user.status === 'inactive' || user.status === 'deleted') {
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
    const { accessToken, deviceHash, native } = await establishSession(
      reply,
      req,
      user,
      company.id,
      isNative(req),
    );
    await watchDeviceLogin(req, company, user.id, deviceHash);

    // A pending employee gets a real session on purpose — they need one to see the
    // pending page. requireApproved keeps them off everything else, server-side.
    return {
      accessToken,
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      user: await sessionUser(req, company.id, user),
      // NativeLoginResponse — only for the app, which has no cookie to hold these.
      ...(native ?? {}),
    };
  });

  // -------------------------------------------------------------------------
  // Refresh and logout
  // -------------------------------------------------------------------------
  fastify.post('/auth/refresh', async (req, reply) => {
    /**
     * `{ include: 'me' }` — ALSO RETURN WHAT /auth/me WOULD.
     *
     * Opening the console cost three round trips in a row before anything appeared: this
     * refresh, then /auth/me, then the screen's own data. The refresh already reads the
     * person's row to decide whether they may still sign in, so the session payload is the
     * same row with three more columns — the console asks for it here and skips /auth/me.
     *
     * Opt-in, so the silent refresh behind an expired token stays as small as it was.
     */
    const includeMe =
      typeof req.body === 'object' &&
      req.body !== null &&
      (req.body as { include?: unknown }).include === 'me';

    /*
     * THE COOKIE, OR — FOR THE VISION APP ONLY — THE BODY.
     *
     * `fromBody` decides everything about the answer: a session restored from the body
     * is answered in the body and sets no cookie, and one restored from the cookie is
     * answered exactly as it always was. The cookie is read FIRST and wins, so no
     * combination of headers turns a browser's httpOnly token into one script can read.
     */
    const cookie = req.cookies[REFRESH_COOKIE_NAME];
    const nativeBody =
      !cookie && isNative(req) ? NativeRefreshRequest.safeParse(req.body) : undefined;
    const fromBody = nativeBody?.success === true;
    const presented = cookie ?? (nativeBody?.success ? nativeBody.data.refreshToken : undefined);
    if (!presented) {
      // No session, so no hint may survive: it is what routes the browser away from the
      // landing page, and one left behind here is what makes a redirect loop.
      clearSessionHint(reply);
      throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
    }

    let claims;
    try {
      claims = verifyRefreshToken(env.JWT_SECRET, presented);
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
          /*
           * SLIDING EXPIRY: the row moves forward with the cookie re-issued below, so a
           * session in use never runs out. Harmless when a check further down refuses
           * the refresh — the old cookie keeps its old expiry, and the row is revoked
           * by whatever made the account unusable.
           */
          await client.query(
            `UPDATE refresh_sessions
                SET last_seen_at = now(),
                    expires_at = now() + make_interval(secs => $2)
              WHERE jti = $1`,
            [claims.jti, REFRESH_TOKEN_TTL_SECONDS],
          );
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

    /**
     * A DELEGATE SESSION RESTORES FROM `delegates`, not `users`.
     *
     * Told apart by which column the session row names — the CHECK constraint added in
     * 0019 guarantees exactly one of the two is set, so this is a fact about the row
     * rather than a guess from the token. The token is not trusted for it either way:
     * everything below is re-read from the database, which is what makes a disabled
     * account stop working at the next refresh rather than at the next sign-in.
     */
    const subject = await fastify.withCompany(claims.companyId, async (client) => {
      const { rows: owned } = await client.query<{ delegate_id: string | null }>(
        `SELECT delegate_id FROM refresh_sessions WHERE jti = $1`,
        [claims.jti],
      );

      if (owned[0]?.delegate_id) {
        const { rows } = await client.query<{
          name: string;
          email: string;
          permissions: string[];
          write_permissions: string[];
          is_active: boolean;
        }>(
          `SELECT name, email, permissions, write_permissions, is_active
             FROM delegates WHERE id = $1`,
          [claims.sub],
        );

        const row = rows[0];
        return row && row.is_active
          ? ({
              kind: 'delegate' as const,
              role: 'viewer' as const,
              employeeCode: null,
              permissions: row.permissions,
              delegate: row,
            })
          : null;
      }

      const { rows } = await client.query<
        Pick<LoginRow, 'id' | 'name' | 'email' | 'role' | 'status' | 'employee_code'>
      >(`SELECT id, name, email, role, employee_code, status FROM users WHERE id = $1`, [
        claims.sub,
      ]);

      const row = rows[0];
      /*
       * THE REFRESH PATH IS WHERE A DEACTIVATION ACTUALLY BITES for anybody already
       * signed in, so 'deleted' belongs here beside the other two. The status route
       * revokes their sessions outright, which is faster; this is the backstop for a
       * row changed by any other means.
       */
      if (
        !row ||
        row.status === 'inactive' ||
        row.status === 'rejected' ||
        row.status === 'deleted'
      ) {
        return null;
      }
      return {
        kind: 'user' as const,
        role: row.role,
        employeeCode: row.employee_code,
        permissions: undefined,
        user: row,
      };
    });

    if (!subject) {
      clearSessionHint(reply);
      throw new AppError(403, 'ACCOUNT_NOT_ACTIVE', 'This account is no longer active.');
    }

    /*
     * RENEWED on every restore (a browser's; the app has no hint), so the hint expires
     * with the session rather than outliving it — the console is opened far more often than it is signed into, and a
     * hint that lapsed first would put a signed-in person back on the landing page.
     *
     * The role is re-read from the row above, so an account changed from employee to
     * owner starts being routed to the owner console at the next refresh.
     */
    // The token half of the sliding expiry — same jti, fresh expiry. See renewRefreshToken.
    const renewed = renewRefreshToken(env.JWT_SECRET, claims).token;
    if (!fromBody) {
      setSessionHint(reply, subject.role === 'employee' ? 'employee' : 'owner');
      reply.setCookie(REFRESH_COOKIE_NAME, renewed, refreshCookieOptions(isProduction));
    }

    // Exactly the body /auth/me returns, built by the same two functions from the rows read
    // above — so the console cannot see a different session depending on which answered.
    const me = includeMe
      ? {
          user:
            subject.kind === 'delegate'
              ? await sessionDelegate(
                  req,
                  claims.companyId,
                  { id: claims.sub, name: subject.delegate.name, email: subject.delegate.email },
                  {
                    permissions: knownAreas(subject.delegate.permissions),
                    writePermissions: knownAreas(subject.delegate.write_permissions),
                  },
                )
              : await sessionUser(req, claims.companyId, subject.user),
          today: localDateFor(company.timezone),
        }
      : null;

    return {
      accessToken: signAccessToken(env.JWT_SECRET, {
        sub: claims.sub,
        role: subject.role,
        companyId: claims.companyId,
        employeeCode: subject.employeeCode,
        /*
         * Re-read from the row on every refresh, so a permission taken away lands
         * within fifteen minutes rather than at the delegate's next sign-in. Absent
         * for a real user, whose access is decided by their role.
         */
        ...(subject.permissions ? { permissions: subject.permissions } : {}),
      }),
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      ...(me ? { me } : {}),
      // NativeRefreshResponse. Only ever for a token that ARRIVED in the body.
      ...(fromBody ? { refreshToken: renewed } : {}),
    };
  });

  fastify.post('/auth/logout', async (req, reply) => {
    // The app signs out by sending the token it holds; the browser's is in its cookie.
    const cookie = req.cookies[REFRESH_COOKIE_NAME];
    const nativeBody = !cookie && isNative(req) ? NativeRefreshRequest.safeParse(req.body) : null;
    const presented = cookie ?? (nativeBody?.success ? nativeBody.data.refreshToken : undefined);
    if (presented) {
      try {
        const claims = verifyRefreshToken(env.JWT_SECRET, presented);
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

  // -------------------------------------------------------------------------
  // Delegate sign-in: email + password + a code to that same address
  //
  // The same two-leg shape as the owner's, and for the same reason: a password alone
  // is one leak away from an account, and this one can read a company's whole
  // attendance history. What it adds is a note to the OWNER that a sign-in happened —
  // they asked for visibility without having to relay a code every morning.
  //
  // EMAIL, NOT A USERNAME (0034). It used to be a username unique across the platform,
  // which meant "manager" belonged to whichever company asked first and every other
  // owner was refused for a reason that was about somebody else's company. An address
  // is already unique to a person, cannot be guessed from a dictionary, and is the one
  // thing a delegate is guaranteed to have — their code is sent to it.
  // -------------------------------------------------------------------------

  interface DelegateRow {
    id: string;
    company_id: string;
    name: string;
    email: string;
    password_hash: string;
    permissions: string[];
    write_permissions: string[];
    is_active: boolean;
    failed_logins: number;
    locked_until: Date | null;
  }

  /**
   * Resolves an email to its account and company, then reads the row inside a proper
   * context.
   *
   * The directory sits outside RLS precisely so this first step is possible — see 0034,
   * and 0004 before it. It holds no credentials, so everything that decides the login is
   * still read under a tenant transaction.
   *
   * THE ROW IS THEN READ BY ID, not by the address a second time. The directory's
   * primary key is what guarantees one address names one account; re-running the match
   * inside the company would be a second, weaker copy of that rule — and the one that
   * decided which company's data a session opens.
   */
  async function findDelegate(email: string): Promise<DelegateRow | null> {
    const { rows: directory } = await pool.query<{ delegate_id: string; company_id: string }>(
      `SELECT delegate_id, company_id FROM delegate_directory WHERE email = $1`,
      [email],
    );
    const entry = directory[0];
    if (!entry) return null;

    return fastify.withCompany(entry.company_id, async (client) => {
      const { rows } = await client.query<DelegateRow>(
        `SELECT id, company_id, name, email, password_hash, permissions, write_permissions,
                is_active, failed_logins, locked_until
           FROM delegates WHERE id = $1`,
        [entry.delegate_id],
      );
      return rows[0] ?? null;
    });
  }

  /** The same 5-failure, doubling lockout `users` gets. A password is a password. */
  async function recordDelegateFailure(row: DelegateRow): Promise<void> {
    const failures = row.failed_logins + 1;
    const lockMinutes =
      failures < MAX_FAILED_LOGINS ? 0 : Math.min(2 ** (failures - MAX_FAILED_LOGINS), 60);

    await fastify.withCompany(row.company_id, async (client) => {
      await client.query(
        `UPDATE delegates
            SET failed_logins = $1,
                locked_until = CASE WHEN $2 > 0
                                    THEN now() + make_interval(mins => $2)
                                    ELSE locked_until END
          WHERE id = $3`,
        [failures, lockMinutes, row.id],
      );
    });
  }

  fastify.post('/auth/login/delegate', { config: { rateLimit: LOGIN_LIMIT } }, async (req) => {
    const body = DelegateLoginRequest.parse(req.body);
    const row = await findDelegate(body.email);

    /*
     * An unknown address costs the same as a wrong password — the burn is what stops
     * this route answering "does this account exist" through a stopwatch. It matters
     * more now that the identifier is somebody's email: "is this person a delegate
     * somewhere" must not be a question the sign-in form answers.
     */
    if (!row || !row.is_active) {
      await burnPasswordVerification();
      throw invalidCredentials();
    }

    if (row.locked_until && row.locked_until > new Date()) {
      /*
       * HOW LONG, AND WHAT ACTUALLY ENDS IT. This said "try again shortly, or ask the
       * owner to reset this account" — and "shortly" is up to an hour, because the lock
       * doubles with every further wrong password. Somebody typing the RIGHT password
       * into a locked account got the same sentence each time and no way to tell that
       * waiting was the fix, or for how long.
       *
       * It also names the one thing the owner can do, in the words on their screen:
       * setting a new password clears the lock at once (see /owner/permissions/:id/password).
       * "Reset this account" described nothing they could find.
       */
      const minutes = Math.max(
        1,
        Math.ceil((row.locked_until.getTime() - Date.now()) / 60_000),
      );
      throw new AppError(
        423,
        'ACCOUNT_LOCKED',
        `Too many wrong passwords, so this account is locked for about ${minutes} more ` +
          `minute${minutes === 1 ? '' : 's'} — even the right password is refused until ` +
          'then. To get in sooner, ask the owner to set a new password for this account ' +
          'on their Permissions screen; that unlocks it straight away.',
      );
    }

    if (!(await verifyPassword(row.password_hash, body.password))) {
      await recordDelegateFailure(row);
      throw invalidCredentials();
    }

    const company = await loadCompany(pool, companyCache, row.company_id, { skipCache: true });
    if (!company || company.status !== 'active') {
      throw new AppError(403, 'COMPANY_INACTIVE', 'This company account is not active.');
    }

    // Password correct; now the second factor. Nothing is issued yet.
    const otp = await issueOtp(pool, env.OTP_PEPPER, row.email, 'login');
    if (!otp.ok) {
      throw new AppError(
        429,
        otp.reason === 'cooldown' ? 'RESEND_TOO_SOON' : 'TOO_MANY_CODES',
        otp.reason === 'cooldown'
          ? `A code was sent less than a minute ago — check your inbox, or try again in ${otp.retryAfterSeconds} seconds.`
          : 'Too many codes were requested. Wait about 15 minutes, then sign in again.',
      );
    }

    try {
      const message = otpMessage(otp.code, 'login', 'LiveAttendance');
      await mailer.send({ to: row.email, ...message });
    } catch (err) {
      await pool
        .query(
          `UPDATE otp_challenges SET consumed_at = now()
            WHERE email = $1 AND purpose = 'login' AND consumed_at IS NULL`,
          [row.email],
        )
        .catch(() => {});
      req.log.error({ err }, 'could not send the delegate login code');
      throw new AppError(
        502,
        'EMAIL_SEND_FAILED',
        'We could not send the verification email just now. Try again in a moment.',
      );
    }

    return {
      mfaRequired: true,
      // As on the owner leg: the receipt for the password, without which the verify
      // route refuses to run. See readMfaTicket.
      mfaToken: signMfaToken(env.JWT_SECRET, {
        sub: row.id,
        companyId: row.company_id,
        kind: 'delegate',
      }),
      expiresIn: otp.expiresIn,
      resendAfter: otp.resendAfter,
    };
  });

  fastify.post(
    '/auth/login/delegate/verify',
    { config: { rateLimit: LOGIN_LIMIT } },
    async (req, reply) => {
      const body = DelegateLoginVerifyRequest.parse(req.body);
      const ticket = readMfaTicket(body.mfaToken, 'delegate');

      const row = await findDelegate(body.email);
      if (!row || !row.is_active) throw invalidCredentials();

      // Checked before the code is spent, so a mismatched pair cannot burn an attempt
      // on a challenge belonging to somebody else.
      if (ticket.sub !== row.id || ticket.companyId !== row.company_id) {
        throw invalidCredentials();
      }

      const company = await loadCompany(pool, companyCache, row.company_id, {
        skipCache: true,
      });
      if (!company || company.status !== 'active') {
        throw new AppError(403, 'COMPANY_INACTIVE', 'This company account is not active.');
      }

      const result = await verifyOtp(pool, env.OTP_PEPPER, row.email, 'login', body.code);
      if (!result.ok) {
        throw new AppError(
          result.reason === 'exhausted' ? 429 : 400,
          result.reason === 'exhausted' ? 'OTP_ATTEMPTS_EXHAUSTED' : 'OTP_INCORRECT',
          result.reason === 'exhausted'
            ? 'Too many incorrect codes. Sign in again to get a new one.'
            : `That code is not correct. ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? '' : 's'} left.`,
        );
      }

      /**
       * The view list travels in the token as it stands now. The GUARD does not use it:
       * `requireOwner` re-reads both lists from the row on every request, together with
       * whether the account is still switched on, so a screen taken away — or change
       * access taken away — bites on the delegate's next request.
       */
      const accessToken = signAccessToken(env.JWT_SECRET, {
        sub: row.id,
        role: 'viewer',
        companyId: row.company_id,
        employeeCode: null,
        permissions: row.permissions,
      });

      const refresh = signRefreshToken(env.JWT_SECRET, {
        sub: row.id,
        companyId: row.company_id,
      });

      /*
       * `withCompany`, not `withTenant`. A delegate's own transactions are opened READ
       * ONLY, so the one write their session needs — the session row itself — cannot
       * happen inside one. This is the system context the sync drain uses; the row it
       * writes still names the delegate, so `self_only` matches it on every later read.
       */
      await fastify.withCompany(row.company_id, async (client) => {
        await client.query(
          `INSERT INTO refresh_sessions
             (jti, company_id, delegate_id, expires_at, user_agent, ip, last_seen_at)
           VALUES ($1, $2, $3, $4, $5, $6, now())`,
          [
            refresh.jti,
            row.company_id,
            row.id,
            refresh.expiresAt,
            String(req.headers['user-agent'] ?? ''),
            req.ip,
          ],
        );
        await client.query(
          `UPDATE delegates
              SET failed_logins = 0, locked_until = NULL, last_login_at = now()
            WHERE id = $1`,
          [row.id],
        );
      });

      reply.setCookie(REFRESH_COOKIE_NAME, refresh.token, refreshCookieOptions(isProduction));
      setSessionHint(reply, 'owner');

      /**
       * THE OWNER IS TOLD, and this is the visibility half of the feature.
       *
       * Fire and forget: a mail server having a bad minute must not stop a supervisor
       * signing in to look at a rota. The sign-in is already recorded on the delegate
       * row and in refresh_sessions, so the email is a courtesy rather than the record.
       */
      void (async () => {
        try {
          const { rows: owner } = await pool.query<{ email: string }>(
            `SELECT email FROM owner_directory WHERE company_id = $1`,
            [row.company_id],
          );
          if (!owner[0]) return;
          await mailer.send({
            to: owner[0].email,
            ...delegateSignInMessage(
              row.name,
              row.email,
              String(req.headers['user-agent'] ?? 'an unknown device'),
            ),
          });
        } catch (err) {
          req.log.warn({ err }, 'could not notify the owner of a delegate sign-in');
        }
      })();

      return {
        accessToken,
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        user: {
          id: row.id,
          name: row.name,
          email: row.email,
          role: 'viewer' as const,
          permissions: row.permissions,
          writePermissions: knownAreas(row.write_permissions),
          companyId: row.company_id,
          companyName: company.name,
        },
      };
    },
  );

  // -------------------------------------------------------------------------
  // Forgotten passwords
  //
  // THE SHAPE OF THE ANSWER IS THE SECURITY PROPERTY. Both routes below reply the
  // same way whether or not the account exists — same status, same body, same rough
  // timing — because a "no such account" here is a free membership oracle: anyone
  // could learn which of a leaked email list works at this company, and for the owner
  // route, whether a given business uses the product at all.
  //
  // That is also why the work is done even when there is nobody to do it for: the
  // password verification burn on the login routes exists for the same reason, and a
  // reset that returned instantly for unknown emails and slowly for real ones would
  // hand the same answer back through a stopwatch.
  // -------------------------------------------------------------------------

  /**
   * Which account is being reset, if any.
   *
   * EVERY ACCOUNT IS NOW RESOLVED BY EMAIL ALONE, owner and employee alike, through the
   * same `user_directory` the sign-in uses. Before 0024 an employee had to supply their
   * company code here, because the same address at two employers was ambiguous and
   * picking either would land a reset on the wrong person's account. Global uniqueness
   * removed the ambiguity, and with it the field — which matters most on exactly this
   * form: somebody who has forgotten their password has very often mislaid the code too.
   *
   * The code is still honoured when a cached client sends one. It narrows the lookup to
   * that company and nothing else; a code naming a different company than the email
   * resolves to yields no account, which this route reports as it reports everything —
   * by saying nothing at all (§3.6).
   */
  async function findAccountForReset(
    email: string,
    companyCode: string | undefined,
  ): Promise<{ companyId: string; user: LoginRow } | null> {
    if (companyCode) {
      const company = await loadCompanyByCode(
        pool,
        companyCache,
        normaliseCompanyCode(companyCode),
      );
      if (!company) return null;
      const user = await findUser(company.id, email);
      return user ? { companyId: company.id, user } : null;
    }

    const companyId = await resolveByEmail(email);
    if (!companyId) return null;

    const user = await findUser(companyId, email);
    return user ? { companyId, user } : null;
  }

  fastify.post('/auth/password/forgot', { config: { rateLimit: OTP_LIMIT } }, async (req) => {
    const body = ForgotPasswordRequest.parse(req.body);
    const found = await findAccountForReset(body.email, body.companyCode);

    /*
     * A code is only ever issued to an address that has an account — but the CALLER is
     * not told which case they are in. The early return is deliberately below the
     * lookup, so the database work happens either way.
     */
    if (found) {
      const otp = await issueOtp(pool, env.OTP_PEPPER, body.email, 'password_change');

      if (otp.ok) {
        try {
          const message = otpMessage(otp.code, 'password_change', 'LiveAttendance');
          await mailer.send({ to: body.email, ...message });
        } catch (err) {
          /*
           * Consumed before failing, exactly as the login route does: a dead challenge
           * would hold the 60-second cooldown against the retry, so the person would be
           * told to wait for a code that was never sent.
           */
          await pool
            .query(
              `UPDATE otp_challenges SET consumed_at = now()
                WHERE email = $1 AND purpose = 'password_change' AND consumed_at IS NULL`,
              [body.email],
            )
            .catch(() => {});
          req.log.error({ err }, 'could not send the password reset email');
        }
      }
      /*
       * A THROTTLED ISSUANCE IS NOT REPORTED HERE, which differs from the login route
       * on purpose. There, the person has already proved the password and a loud 429 is
       * useful. Here, "you asked too recently" for one address and a bland 200 for
       * another is the enumeration oracle this route is built to avoid.
       */
    }

    return {
      ok: true,
      /*
       * The same sentence in both cases, and it is careful to promise nothing: "if that
       * account exists". Anything warmer — "check your inbox" — asserts a code was sent
       * and quietly confirms the address.
       */
      message:
        'If that account exists, we have emailed a six-digit code. It expires in ten ' +
        'minutes and can be used once.',
    };
  });

  fastify.post('/auth/password/reset', { config: { rateLimit: LOGIN_LIMIT } }, async (req) => {
    const body = ResetPasswordRequest.parse(req.body);
    const found = await findAccountForReset(body.email, body.companyCode);

    /*
     * The code is verified BEFORE the account is known to exist, so an unknown email
     * and a wrong code cost the same work and give the same answer. Verification is
     * attempt-limited by the challenge itself, so this cannot be used to grind codes.
     */
    const result = await verifyOtp(pool, env.OTP_PEPPER, body.email, 'password_change', body.code);

    if (!result.ok || !found) {
      /*
       * ONE ANSWER FOR THREE CASES: a wrong code, an expired code, and a code that was
       * right for an email with no account behind it. Only the attempt-exhausted case
       * is distinguished, because that is a fact about the caller's own attempts rather
       * than about whether the account exists.
       *
       * `!result.ok &&` is load-bearing rather than defensive: `reason` exists only on
       * the failure branch of VerifyResult, so reading it off the union would be a type
       * error — and reaching it means the code was fine but the account was not, which
       * must answer exactly like a wrong code.
       */
      const exhausted = !result.ok && result.reason === 'exhausted';
      throw new AppError(
        exhausted ? 429 : 400,
        exhausted ? 'OTP_ATTEMPTS_EXHAUSTED' : 'OTP_INCORRECT',
        exhausted
          ? 'Too many incorrect codes. Start again to get a new one.'
          : 'That code is not correct, or it has expired. Start again to get a new one.',
      );
    }

    const hash = await hashPassword(body.newPassword);

    /**
     * AS THE USER, NOT AS THE SYSTEM — and this was a real bug, caught by the test that
     * asserts the sessions actually die.
     *
     * `refresh_sessions` carries `self_only`, a RESTRICTIVE policy FOR ALL requiring
     * `user_id = app_user_id()`. `withCompany` sets a company and `app.role = 'system'`
     * and NO user id, so the revocation below matched zero rows — and RLS filters
     * rather than raising, so it reported success having revoked nothing. A reset that
     * leaves every session alive protects nobody from the one case it exists for, and
     * nothing about it looked wrong.
     *
     * `withTenant` with the account's own id satisfies the policy. The role passed is
     * the account's real one; `today` is not consulted by anything on this path.
     */
    await fastify.withTenant(
      {
        companyId: found.companyId,
        userId: found.user.id,
        role: found.user.role,
        today: localDateFor('UTC'),
      },
      async (client) => {
        await client.query(
          /*
           * The lockout is cleared with the password. Somebody who was locked out by
           * failed attempts and then proved control of the mailbox has answered the
           * question the lockout was asking — leaving it in place would tell them to
           * try again in an hour with the password they just set.
           */
          `UPDATE users
              SET password_hash = $1, failed_logins = 0, locked_until = NULL,
                  updated_at = now()
            WHERE id = $2`,
          [hash, found.user.id],
        );

        /**
         * EVERY SESSION GOES, INCLUDING ONES THIS PERSON IS HAPPILY USING.
         *
         * A reset exists for the case where somebody else has the password. Leaving the
         * refresh tokens alive would mean the intruder keeps their session for its full
         * lifetime. The cost is signing in again on your other devices, which is the
         * correct price and is what the screen says will happen.
         */
        const { rowCount } = await client.query(
          `UPDATE refresh_sessions SET revoked_at = now()
            WHERE user_id = $1 AND revoked_at IS NULL`,
          [found.user.id],
        );
        req.log.info(
          { userId: found.user.id, revoked: rowCount ?? 0 },
          'password reset: sessions revoked',
        );
      },
    );

    return {
      ok: true,
      /*
       * WHICH SIGN-IN TO SEND THEM TO, and it is safe to say here in a way it would not
       * have been one step earlier.
       *
       * The forgot step must never hint that an account exists; this one is past that
       * gate entirely — the caller has produced a code emailed to that address and had
       * a password accepted, so they know the account exists better than this response
       * could tell them.
       *
       * It is here because the company code left this form. That field was doubling as
       * the answer to "owner or staff", and without it the screen would otherwise finish
       * a successful reset by guessing which of the two sign-in pages to open.
       */
      role: found.user.role,
      message: 'Your password has been changed. Sign in with it — other devices have been signed out.',
    };
  });

  /**
   * Resetting the password from inside the console — the signed-in path, from the rail.
   *
   * THE EMAILED CODE IS THE PROOF, and it is the only one asked for. The old password
   * used to be required as well, on the argument that it proved the person at the
   * keyboard was the account holder; the code proves that too, and proves it against an
   * attacker who has both the screen AND the password, which is the case the old check
   * could not see. What the old check did do reliably was strand people who came here
   * precisely because they could no longer remember it.
   */
  fastify.post(
    '/auth/password/change',
    { preHandler: fastify.requireAuth, config: { rateLimit: LOGIN_LIMIT } },
    async (req) => {
      const tenant = req.tenant;
      if (!tenant) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
      const body = ChangePasswordRequest.parse(req.body);

      const current = await fastify.withTenant(tenant, async (client) => {
        const { rows } = await client.query<{ email: string }>(
          `SELECT email FROM users WHERE id = $1`,
          [tenant.userId],
        );
        return rows[0] ?? null;
      });
      if (!current) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');

      /*
       * THE ADDRESS COMES FROM THE ROW, never from the request — the code is only worth
       * anything if it was sent to the account being changed, and letting the caller name
       * the mailbox would let them nominate one they can read.
       */
      const result = await verifyOtp(
        pool,
        env.OTP_PEPPER,
        current.email,
        'password_change',
        body.code,
      );
      if (!result.ok) {
        throw new AppError(
          result.reason === 'exhausted' ? 429 : 400,
          result.reason === 'exhausted' ? 'OTP_ATTEMPTS_EXHAUSTED' : 'OTP_INCORRECT',
          result.reason === 'exhausted'
            ? 'Too many incorrect codes. Request another and try again.'
            : `That code is not correct. ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? '' : 's'} left.`,
        );
      }

      const hash = await hashPassword(body.newPassword);

      /*
       * WHICH SESSION IS THIS ONE — read from the refresh cookie rather than tracked on
       * the request. The access token carries no jti; the refresh token does, and its
       * declaration says why: "stored so logout and password change can revoke it".
       * This is that use, finally implemented.
       *
       * A cookie that will not verify leaves `keep` null, and then everything is
       * revoked — including this browser. That is the safe direction: an unverifiable
       * session is not one to spare.
       */
      let keep: string | null = null;
      const cookie = req.cookies[REFRESH_COOKIE_NAME];
      if (cookie) {
        try {
          keep = verifyRefreshToken(env.JWT_SECRET, cookie).jti;
        } catch {
          keep = null;
        }
      }

      await fastify.withTenant(tenant, async (client) => {
        await client.query(
          `UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2`,
          [hash, tenant.userId],
        );
        /*
         * OTHER sessions only — this one keeps working. The person is standing here and
         * has proved control of the mailbox; signing them out of the screen they are looking at
         * teaches them that changing a password is disruptive, which is how people stop
         * doing it. Every other device goes, which is the part that matters.
         */
        await client.query(
          `UPDATE refresh_sessions SET revoked_at = now()
            WHERE user_id = $1 AND revoked_at IS NULL
              AND ($2::uuid IS NULL OR jti <> $2::uuid)`,
          [tenant.userId, keep],
        );
      });

      return { ok: true, message: 'Password changed. Your other devices have been signed out.' };
    },
  );

  // -------------------------------------------------------------------------
  // Changing the address an owner signs in with.
  //
  // TWO STEPS, AND NOTHING CHANGES UNTIL THE SECOND. Step one checks the password and
  // sends a code to the NEW address; step two checks the password again, takes the code,
  // and only then moves the account. An address that cannot receive the code is never
  // saved — which is the whole point, because this address is where every later sign-in
  // code and every password reset goes. See `EmailChangeRequest`.
  //
  // OWNER ONLY, for now. A member of staff's address is part of the record their
  // employer approved, and nothing lets them change it; that is a decision for the day it
  // is asked for, not one to make by leaving this open.
  // -------------------------------------------------------------------------

  /**
   * The account behind the session, with the password checked.
   *
   * SHARED BY BOTH STEPS, so neither can drift into trusting the other to have done it.
   * 403 and not 401: the session is perfectly valid — a 401 here would send the console
   * off to refresh a token that was never the problem.
   */
  async function ownerWithPassword(req: FastifyRequest, password: string) {
    const tenant = req.tenant;
    if (!tenant) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
    if (tenant.role !== 'owner') {
      throw new AppError(
        403,
        'OWNER_ONLY',
        'Only the owner can change their sign-in email here. Ask your employer to update yours.',
      );
    }

    const account = await fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{ name: string; email: string; password_hash: string }>(
        `SELECT name, email, password_hash FROM users WHERE id = $1`,
        [tenant.userId],
      );
      return rows[0] ?? null;
    });
    if (!account) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');

    if (!(await verifyPassword(account.password_hash, password))) {
      throw new AppError(
        403,
        'WRONG_PASSWORD',
        'That is not your current password. Check it and try again.',
      );
    }

    return { tenant, name: account.name, email: String(account.email) };
  }

  /** Refuses an address somebody already signs in with — the wizard's own check. */
  async function assertEmailFree(email: string): Promise<void> {
    const { rows } = await pool.query(`SELECT 1 FROM user_directory WHERE email = $1`, [email]);
    if (rows.length > 0) {
      throw new AppError(
        409,
        'EMAIL_TAKEN',
        'That email address is already registered. Use a different one.',
      );
    }
  }

  fastify.post(
    '/auth/email/change',
    { preHandler: fastify.requireAuth, config: { rateLimit: LOGIN_LIMIT } },
    async (req) => {
      const body = EmailChangeRequest.parse(req.body);
      const account = await ownerWithPassword(req, body.password);

      if (body.newEmail === account.email.toLowerCase()) {
        throw new AppError(400, 'SAME_EMAIL', 'That is already your sign-in email.');
      }
      // Said now rather than discovered at step two, after a code has been fetched from
      // a mailbox for nothing.
      await assertEmailFree(body.newEmail);

      const result = await issueOtp(pool, env.OTP_PEPPER, body.newEmail, 'email_change');
      if (!result.ok) {
        throw new AppError(
          429,
          result.reason === 'cooldown' ? 'RESEND_TOO_SOON' : 'TOO_MANY_CODES',
          result.reason === 'cooldown'
            ? `Wait ${result.retryAfterSeconds} seconds before asking for another code.`
            : 'Too many codes requested. Try again in about 15 minutes.',
        );
      }

      try {
        await mailer.send({
          to: body.newEmail,
          ...otpMessage(result.code, 'email_change', 'LiveAttendance'),
        });
      } catch (err) {
        // The same release as /auth/otp/request: a challenge nobody can answer must not
        // hold the resend cooldown against the retry.
        await pool
          .query(
            `UPDATE otp_challenges SET consumed_at = now()
              WHERE email = $1 AND purpose = 'email_change' AND consumed_at IS NULL`,
            [body.newEmail],
          )
          .catch(() => {});

        req.log.error({ err }, 'could not send the email-change code');
        throw new AppError(
          502,
          'EMAIL_SEND_FAILED',
          'We could not send a code to that address just now. Check it and try again.',
        );
      }

      return { ok: true, expiresIn: result.expiresIn, resendAfter: result.resendAfter };
    },
  );

  fastify.post(
    '/auth/email/change/verify',
    { preHandler: fastify.requireAuth, config: { rateLimit: LOGIN_LIMIT } },
    async (req) => {
      const body = EmailChangeVerifyRequest.parse(req.body);
      // AGAIN, and before the code is looked at — see `EmailChangeVerifyRequest` for the
      // attack this closes. A wrong password must not cost the challenge an attempt.
      const account = await ownerWithPassword(req, body.password);
      const { tenant } = account;

      const result = await verifyOtp(
        pool,
        env.OTP_PEPPER,
        body.newEmail,
        'email_change',
        body.code,
      );
      if (!result.ok) {
        throw new AppError(
          result.reason === 'exhausted' ? 429 : 400,
          result.reason === 'exhausted' ? 'OTP_ATTEMPTS_EXHAUSTED' : 'OTP_INCORRECT',
          result.reason === 'exhausted'
            ? 'Too many incorrect codes. Request another and try again.'
            : `That code is not correct. ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? '' : 's'} left.`,
        );
      }

      // Which session to spare — the same reading of the refresh cookie the password
      // change makes, and the same safe direction when it will not verify.
      let keep: string | null = null;
      const cookie = req.cookies[REFRESH_COOKIE_NAME];
      if (cookie) {
        try {
          keep = verifyRefreshToken(env.JWT_SECRET, cookie).jti;
        } catch {
          keep = null;
        }
      }

      try {
        await fastify.withTenant(tenant, async (client) => {
          /*
           * `email_verified` is set because it now IS: a code has just come back from
           * this address. The two directory tables follow by trigger (0004, 0024) — the
           * application never writes to either — and the second of them is what raises
           * the unique violation caught below.
           */
          await client.query(
            `UPDATE users SET email = $1, email_verified = true, updated_at = now() WHERE id = $2`,
            [body.newEmail, tenant.userId],
          );

          await writeAudit(client, tenant.companyId, {
            actorId: tenant.userId,
            actorName: account.name,
            actorRole: 'owner',
            action: 'owner.email.change',
            entity: 'users',
            entityId: tenant.userId,
            before: { email: account.email },
            after: { email: body.newEmail },
            ip: req.ip,
            userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
          });

          /*
           * EVERY OTHER DEVICE IS SIGNED OUT, as on a password change and for the same
           * reason: the address is half of how this account is entered, and a session
           * opened under the old one should not outlive it. This screen keeps working.
           */
          await client.query(
            `UPDATE refresh_sessions SET revoked_at = now()
              WHERE user_id = $1 AND revoked_at IS NULL
                AND ($2::uuid IS NULL OR jti <> $2::uuid)`,
            [tenant.userId, keep],
          );
        });
      } catch (err) {
        /*
         * Somebody registered the address between step one and step two. Rare, and it
         * must not be a 500: the code was right, the address is simply no longer free.
         */
        if ((err as { code?: string }).code === '23505') {
          throw new AppError(
            409,
            'EMAIL_TAKEN',
            'That email address is already registered. Use a different one.',
          );
        }
        throw err;
      }

      // To the OLD address, after the commit, and never allowed to fail the request —
      // the change has happened whether or not the receipt can be delivered.
      void mailer
        .send({ to: account.email, ...emailChangedMessage(body.newEmail) })
        .catch((err: unknown) => {
          req.log.warn({ err }, 'could not notify the old address of an email change');
        });

      return {
        ok: true,
        email: body.newEmail,
        message:
          'Your sign-in email has been changed. Use it the next time you sign in — ' +
          'your other devices have been signed out.',
      };
    },
  );

  /**
   * The delegate half of `sessionUser`, in the same shape.
   *
   * SAME KEYS, DELIBERATELY. Both consoles read one payload and neither should have to
   * ask what kind of account it belongs to just to draw a header. The values that have no
   * delegate equivalent are honest nulls rather than absent: a delegate has no employee
   * code and no profile photograph, and saying so is different from leaving the client to
   * guess from `undefined`.
   *
   * `status: 'approved'` is the closest true statement in a vocabulary built for staff.
   * The account is active — an inactive one is refused above — and the alternative,
   * 'pending', is a state the shells respond to by redirecting to an approval-waiting
   * screen that has nothing to do with a delegate.
   */
  async function sessionDelegate(
    req: FastifyRequest,
    companyId: string,
    delegate: { id: string; name: string; email: string },
    access: { permissions: readonly string[]; writePermissions: readonly string[] },
  ) {
    const company = await loadCompany(pool, companyCache, companyId);
    return {
      id: delegate.id,
      name: delegate.name,
      email: delegate.email,
      role: 'viewer' as const,
      status: 'approved' as const,
      employeeCode: null,
      photoUrl: null,
      companyId,
      companyName: company?.name ?? '',
      companyCode: company?.companyCode ?? '',
      companyLogoUrl: await signCompanyLogo(req, company?.logoKey),
      timezone: company?.timezone ?? env.DEFAULT_TIMEZONE,
      /**
       * Which console areas they may open, and on which they may also change things —
       * handed to the client so the navigation stops offering screens the server will
       * refuse, and so a screen they may only view can say so before they try.
       */
      permissions: access.permissions,
      writePermissions: access.writePermissions,
    };
  }

  /** Who am I — used by the web app on load to restore session state. */
  fastify.get('/auth/me', { preHandler: fastify.requireAuth }, async (req) => {
    const tenant = req.tenant;
    if (!tenant) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');

    /**
     * A DELEGATE IS RESOLVED FROM `delegates`, because they have no row in `users`.
     *
     * This route used to have no such branch, and the consequence was that delegate
     * sign-in did not work AT ALL: both login legs succeeded, `/auth/refresh` issued a
     * perfectly good token — it has had this branch since 0019 — and then the console's
     * very first call landed on the query below, found nothing for an id that was never
     * going to be in `users`, and threw 401. The shell read that as a dead session and
     * showed "Please sign in. Your session has ended." to somebody who had signed in
     * seconds earlier, on a session the server had just minted.
     *
     * `withCompany` rather than `withTenant`, and that is required rather than
     * incidental: `delegates` carries a RESTRICTIVE `owner_or_system` policy (0019), so a
     * transaction running as `viewer` cannot see the table at all — deliberately, since
     * reading it would tell one delegate which other accounts exist and what each may
     * see. `withCompany` sets `app.role = 'system'`, which is the same context
     * `/auth/refresh` uses for exactly this lookup, and it is scoped here to a single row
     * by primary key.
     */
    if (tenant.role === 'viewer') {
      const delegate = await fastify.withCompany(tenant.companyId, async (client) => {
        const { rows } = await client.query<{
          id: string;
          name: string;
          email: string;
          is_active: boolean;
          permissions: string[];
          write_permissions: string[];
        }>(
          `SELECT id, name, email, is_active, permissions, write_permissions
             FROM delegates WHERE id = $1`,
          [tenant.userId],
        );
        return rows[0] ?? null;
      });

      // Re-read rather than trusted from the token, so an account the owner switched off
      // stops working at the next console load rather than at the next sign-in.
      if (!delegate || !delegate.is_active) {
        throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
      }

      return {
        /*
         * From the row, not the token — the guard decides on the row, so the menu built
         * from this must agree with it rather than with a token up to fifteen minutes old.
         * Filtered to screens that exist, as the guard does.
         */
        user: await sessionDelegate(req, tenant.companyId, delegate, {
          permissions: knownAreas(delegate.permissions),
          writePermissions: knownAreas(delegate.write_permissions),
        }),
        today: localDateFor(req.company?.timezone ?? env.DEFAULT_TIMEZONE),
      };
    }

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

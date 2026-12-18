import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import type { Pool } from "pg";
import {
  EmployeeDetailsRequest,
  EmployeeJoinRequest,
  ONBOARDING_TOKEN_TTL_SECONDS,
  OwnerCompleteRequest,
  OwnerDetailsRequest,
  QrJoinRequest,
  QrJoinToken,
  nationalHolidaysFor,
} from "@liveattendance/shared";

import type { Env } from "../env.js";
import { AppError } from "../plugins/errorHandler.plugin.js";
import {
  JOIN_LIMIT,
  QR_JOIN_LIMIT,
  QR_JOIN_LOOKUP_LIMIT,
  SIGNUP_LIMIT,
} from "../plugins/rateLimit.plugin.js";
import { companyForJoinToken } from "../services/joinLink.service.js";
import {
  encryptField,
  hashPassword,
  lastFour,
} from "../services/crypto.service.js";
import {
  signAccessToken,
  signOnboardingToken,
  verifyOnboardingToken,
  TokenError,
} from "../services/token.service.js";
import {
  generateCompanyCode,
  normaliseCompanyCode,
} from "../services/idgen.service.js";
import {
  loadCompanyByCode,
  type CompanyCache,
} from "../services/company.service.js";
import { writeAudit } from "../services/audit.service.js";
import {
  approvalRequestMessage,
  type Mailer,
} from "../services/mail.service.js";
import { joinRequestedPush, type Push } from "../services/push.service.js";

interface Options {
  pool: Pool;
  env: Env;
  mailer: Mailer;
  /**
   * The second half of "somebody wants to join".
   *
   * NOT A REPLACEMENT FOR THE EMAIL, and both are sent. They fail in different ways and
   * reach different places: the email survives a phone that has never registered a
   * device, and the push reaches an owner who does not read email on the shop floor. An
   * owner who gets both sees one message and one notification about the same request,
   * which is the price of the request never being missed.
   */
  push: Push;
  companyCache: CompanyCache;
}

/** Draft rows are keyed by (email, kind); the token carries the same pair implicitly. */
async function loadDraft(
  pool: Pool,
  email: string,
  kind: "owner" | "employee",
) {
  const { rows } = await pool.query<{
    id: string;
    email: string;
    payload: Record<string, unknown>;
    password_hash: string;
    aadhaar_cipher: Buffer | null;
    aadhaar_last4: string | null;
    email_verified: boolean;
    expired: boolean;
  }>(
    `SELECT id, email, payload, password_hash, aadhaar_cipher, aadhaar_last4,
            email_verified, (expires_at <= now()) AS expired
       FROM pending_signups WHERE email = $1 AND kind = $2`,
    [email, kind],
  );
  return rows[0] ?? null;
}

function draftOrThrow<T>(draft: T | null, expired?: boolean): T {
  if (!draft || expired) {
    throw new AppError(
      410,
      "ONBOARDING_EXPIRED",
      "This sign-up has expired. Start again from the first step.",
    );
  }
  return draft;
}

/**
 * Is this email already spoken for, anywhere in the system?
 *
 * ONE QUERY FOR BOTH WIZARDS, and it reads `user_directory` rather than `users` for two
 * reasons. It is outside RLS, so it answers before a tenant exists — which is the whole
 * situation a signup form is in. And its primary key is the very constraint that would
 * reject the insert later, so a "yes" here and a 23505 at commit cannot disagree.
 *
 * A REMOVED ACCOUNT IS NOT IN IT. That is what makes a deleted person's address usable
 * again: 0024's trigger drops their row, and this check — like the constraint behind
 * it — sees a free address.
 */
async function emailIsTaken(pool: Pool, email: string): Promise<boolean> {
  const { rows } = await pool.query(`SELECT 1 FROM user_directory WHERE email = $1`, [
    email,
  ]);
  return rows.length > 0;
}

/**
 * The same collision, arriving as an error instead of an answer.
 *
 * Between the check above and the INSERT that commits, somebody else can take the
 * address — the two signups are separate transactions and nothing serialises them. The
 * database is what actually decides, and it says so with a unique violation raised by
 * 0024's trigger. Translating it here is what turns a genuine race into the same
 * sentence a person would have seen a moment earlier, rather than a 500.
 */
function isEmailCollision(err: unknown): boolean {
  const e = err as { code?: string; constraint?: string };
  return (
    e?.code === '23505' &&
    (e.constraint === 'user_directory_pkey' ||
      e.constraint === 'users_owner_email_unique' ||
      e.constraint === 'user_directory_user_id_key')
  );
}

const EMAIL_IN_USE = new AppError(
  409,
  'EMAIL_IN_USE',
  'An account already exists for this email. Sign in instead, or use a different address.',
);

/**
 * Runs the join insert and turns a cross-company email collision into the sentence a
 * person can act on.
 *
 * A THIN WRAPPER RATHER THAN A TRY BLOCK INLINE, because the insert it guards is thirty
 * lines of column list and the one thing worth reading about it — that a 23505 here
 * means a different company's employee already holds this address — should not be
 * thirty lines below the statement that raises it.
 */
async function runJoinInsert<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isEmailCollision(err)) {
      throw new AppError(
        409,
        'EMAIL_IN_USE',
        'That email is already registered to another account. Sign in with it, or ' +
          'use a different address to join this company.',
      );
    }
    throw err;
  }
}

function readOnboardingToken(secret: string, token: string) {
  try {
    return verifyOnboardingToken(secret, token);
  } catch (e) {
    if (e instanceof TokenError) {
      throw new AppError(
        410,
        "ONBOARDING_EXPIRED",
        "This sign-up has expired. Start again from the first step.",
      );
    }
    throw e;
  }
}

export async function onboardingRoutes(
  fastify: FastifyInstance,
  opts: Options,
): Promise<void> {
  const { pool, env, mailer, push, companyCache } = opts;

  /**
   * WHAT EVERY WAY OF ASKING TO JOIN ENDS IN: a 'pending' employee row, or a sentence
   * saying why there cannot be one. Shared by the company-code form and the QR join
   * page, so the two cannot drift into different rules about who may ask.
   */
  async function insertJoinRequest(
    company: { id: string },
    person: {
      name: string;
      email: string;
      passwordHash: string;
      aadhaarCipher: Buffer | null;
      aadhaarLast4: string | null;
      addressState: string | null;
      addressDistrict: string | null;
      addressFull: string | null;
    },
  ): Promise<{ id: string; created_at: Date }> {
    // withCompany, not withTenant: the person joining has no account yet, so there
    // is no user id or role to set. tenant_isolation's WITH CHECK only needs
    // company_id, and inventing a fake owner context to satisfy a signature would
    // put a role claim in the transaction that nothing verified.
    /*
     * TWO KINDS OF CONFLICT REACH THIS INSERT NOW, and they are not the same event.
     *
     * `ON CONFLICT (company_id, email) DO NOTHING` catches the one this route has
     * always handled: the address is already known TO THIS COMPANY, which the block
     * below reads back and explains — already a member, already asked, rejected,
     * inactive, or the owner themselves.
     *
     * Since 0024 there is a second: the address belongs to somebody at ANOTHER
     * company. ON CONFLICT cannot absorb that one — it is raised by an AFTER trigger
     * on user_directory, after the row has been accepted here — so it arrives as a
     * thrown 23505 and would otherwise surface as a 500 on a signup form.
     */
    const created = await runJoinInsert(async () =>
      fastify.withCompany(company.id, async (client) => {
      const { rows } = await client.query<{ id: string; created_at: Date }>(
        `INSERT INTO users
             (company_id, role, status, name, email, password_hash,
              aadhaar_cipher, aadhaar_last4, address_state, address_district, address_full)
           VALUES ($1, 'employee', 'pending', $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (company_id, email) DO NOTHING
           RETURNING id, created_at`,
        [
          company.id,
          person.name,
          person.email,
          person.passwordHash,
          person.aadhaarCipher,
          person.aadhaarLast4,
          // Undefined since the address left the signup form — coalesced to NULL so
          // the column stores "not given yet" rather than a Postgres parameter error.
          person.addressState,
          person.addressDistrict,
          person.addressFull,
        ],
      );
      return rows[0] ?? null;
      }),
    );

    if (!created) {
      /**
       * The insert conflicted on (company_id, email) — but that says nothing about
       * WHY, and there are three very different reasons.
       *
       * This used to report "you have already asked to join" for all of them. The
       * common case in practice is the third one: somebody signs up as staff using
       * the email that already owns the company, is told a request is waiting, and
       * the owner's Requests page correctly shows nothing — because nothing was ever
       * created. Two screens telling opposite stories, and no way to act on either.
       *
       * Read the row back and say what is actually true.
       */
      const existing = await fastify.withCompany(company.id, async (client) => {
        const { rows } = await client.query<{ role: string; status: string }>(
          `SELECT role, status FROM users WHERE company_id = $1 AND email = $2`,
          [company.id, person.email],
        );
        return rows[0] ?? null;
      });

      if (existing?.role === "owner") {
        throw new AppError(
          409,
          "EMAIL_IS_OWNER",
          "That email already owns this company, so it cannot also join as staff. " +
            "Sign in as the owner, or use a different email address.",
        );
      }
      if (existing?.status === "approved") {
        throw new AppError(
          409,
          "ALREADY_A_MEMBER",
          "That email is already on this company's roster. Sign in instead of signing up.",
        );
      }
      if (existing?.status === "rejected") {
        throw new AppError(
          409,
          "REQUEST_REJECTED",
          "A previous request from this email was rejected. Ask your employer to " +
            "add you before trying again.",
        );
      }
      if (existing?.status === "inactive") {
        throw new AppError(
          409,
          "ACCOUNT_INACTIVE",
          "That email belongs to an account that is no longer active here. Ask your " +
            "employer to reactivate it.",
        );
      }

      // Genuinely a repeat request, which is what the original message described.
      throw new AppError(
        409,
        "ALREADY_REQUESTED",
        "You have already asked to join this company. Wait for the owner to approve it.",
      );
    }

    return created;
  }

  /** Tells the owner somebody is waiting — by email and by push, for the reasons on `push`. */
  async function announceJoinRequest(
    log: FastifyBaseLogger,
    company: { id: string; name: string },
    ownerEmail: string,
    name: string,
  ): Promise<void> {
    const message = approvalRequestMessage(
      name,
      company.name,
      env.NODE_ENV === "production"
        ? "LiveAttendance"
        : "LiveAttendance (dev)",
    );
    if (ownerEmail) {
      await mailer
        .send({ to: ownerEmail, ...message })
        // The request is already committed. A mail failure must not undo it or
        // return an error that makes the employee re-submit and hit the conflict.
        .catch((err: unknown) =>
          log.error({ err }, "owner approval email failed"),
        );
    }

    // Not awaited, unlike the mail above — the mailer's own error is caught and
    // logged, whereas `notify` never rejects at all, so there is nothing here to
    // wait for except latency on a response the new employee is watching.
    void push.notifyOwner(
      company.id,
      joinRequestedPush(name, company.name),
    );
  }

  // -------------------------------------------------------------------------
  // OWNER — step 1 of 4: details
  //
  // v1 had a fifth step asking the owner to paste a MongoDB connection string.
  // It is gone with the architecture; §7's RLS replaced the model it served.
  // -------------------------------------------------------------------------
  fastify.post(
    "/onboarding/owner/details",
    { config: { rateLimit: SIGNUP_LIMIT } },
    async (req, reply) => {
      const body = OwnerDetailsRequest.parse(req.body);

      /*
       * WIDENED FROM owner_directory TO user_directory BY 0024.
       *
       * It used to ask only whether the address already owned a company, because that
       * was the only globally unique thing about a user. An address already in use by
       * an EMPLOYEE — of this company or any other — passed this check and then failed
       * four steps later at the insert, after the person had entered everything.
       *
       * Now one email means one account of either kind, and the question is asked once,
       * on the first form, where the answer is still actionable.
       */
      if (await emailIsTaken(pool, body.email)) throw EMAIL_IN_USE;

      const {
        password: _password,
        confirmPassword: _confirm,
        ...payload
      } = body;

      await pool.query(
        `INSERT INTO pending_signups (email, kind, payload, password_hash, expires_at)
         VALUES ($1, 'owner', $2, $3, now() + make_interval(secs => $4))
         ON CONFLICT (email, kind) DO UPDATE
           SET payload = EXCLUDED.payload,
               password_hash = EXCLUDED.password_hash,
               -- Restarting step 1 always re-verifies. The address may have changed.
               email_verified = false,
               updated_at = now(),
               expires_at = EXCLUDED.expires_at`,
        [
          body.email,
          JSON.stringify(payload),
          await hashPassword(body.password),
          ONBOARDING_TOKEN_TTL_SECONDS,
        ],
      );

      return reply.status(201).send({
        onboardingToken: signOnboardingToken(env.JWT_SECRET, {
          email: body.email,
          step: 2,
        }),
        step: 2,
      });
    },
  );

  // -------------------------------------------------------------------------
  // OWNER — step 3 of 4: review and edit
  //
  // §3.3: "Changing the email invalidates verification -> back to step 2."
  // -------------------------------------------------------------------------
  fastify.get("/onboarding/owner/details", async (req) => {
    const token = String((req.query as { token?: string }).token ?? "");
    const claims = readOnboardingToken(env.JWT_SECRET, token);
    const draft = draftOrThrow(await loadDraft(pool, claims.email, "owner"));
    draftOrThrow(draft, draft.expired);

    return {
      details: { ...draft.payload, email: draft.email },
      emailVerified: draft.email_verified,
    };
  });

  fastify.patch("/onboarding/owner/details", async (req) => {
    const { onboardingToken, ...raw } = req.body as {
      onboardingToken?: string;
    };
    const claims = readOnboardingToken(
      env.JWT_SECRET,
      String(onboardingToken ?? ""),
    );

    const existing = draftOrThrow(await loadDraft(pool, claims.email, "owner"));
    draftOrThrow(existing, existing.expired);

    // Re-validate the whole object rather than merging blindly: a PATCH that skips
    // validation is a PATCH that can write a 400-character company name.
    const merged = OwnerDetailsRequest.parse({
      ...existing.payload,
      email: existing.email,
      ...raw,
      // The password is not re-collected on the review screen, and the stored hash is
      // one-way. These satisfy the schema's shape without ever being used.
      password: "unchanged-placeholder-value",
      confirmPassword: "unchanged-placeholder-value",
    });

    const emailChanged = merged.email !== existing.email;
    const { password: _p, confirmPassword: _c, ...payload } = merged;

    await pool.query(
      `UPDATE pending_signups
          SET email = $1, payload = $2,
              email_verified = CASE WHEN $3 THEN false ELSE email_verified END,
              updated_at = now()
        WHERE id = $4`,
      [merged.email, JSON.stringify(payload), emailChanged, existing.id],
    );

    return {
      onboardingToken: signOnboardingToken(env.JWT_SECRET, {
        email: merged.email,
        step: emailChanged ? 2 : 4,
      }),
      step: emailChanged ? 2 : 4,
      emailChanged,
    };
  });

  // -------------------------------------------------------------------------
  // OWNER — step 4 of 4: complete. §3.4, ONE transaction.
  //
  // PostgreSQL rolls DDL and DML back together, so a failure anywhere leaves
  // nothing behind and no manual teardown path is needed. v1 had one; it is gone.
  // -------------------------------------------------------------------------
  fastify.post(
    "/onboarding/owner/complete",
    { config: { rateLimit: SIGNUP_LIMIT } },
    async (req, reply) => {
      const body = OwnerCompleteRequest.parse(req.body);
      const claims = readOnboardingToken(env.JWT_SECRET, body.onboardingToken);

      const draft = draftOrThrow(await loadDraft(pool, claims.email, "owner"));
      draftOrThrow(draft, draft.expired);

      if (!draft.email_verified) {
        throw new AppError(
          403,
          "EMAIL_NOT_VERIFIED",
          "Verify your email address before finishing sign-up.",
        );
      }

      const details = draft.payload as Record<
        string,
        string | number | undefined
      >;
      const prefix = env.DEFAULT_EMPLOYEE_ID_PREFIX;
      const start = env.DEFAULT_EMPLOYEE_ID_START;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        // company_code is UNIQUE. A collision is astronomically unlikely at 32^12,
        // but retrying costs nothing and avoids a 500 on the one signup a decade
        // that would hit it.
        //
        // The SAVEPOINT is load-bearing: in PostgreSQL a failed statement aborts the
        // whole transaction, so without one the retry would run inside an aborted
        // transaction and fail with 25P02 rather than actually retrying.
        let companyId: string | null = null;
        let companyCode = "";
        for (let attempt = 0; attempt < 3 && !companyId; attempt++) {
          companyCode = generateCompanyCode();
          await client.query("SAVEPOINT company_insert");
          try {
            const { rows } = await client.query<{ id: string }>(
              `INSERT INTO companies
                 (company_code, name, address_line1, address_line2, address_city,
                  address_state, address_pincode, address_country, gstin,
                  organization_size, timezone)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
              [
                companyCode,
                details.companyName,
                // `|| null`, not `?? null`: these are optional, and a client that
                // sends an empty string for one means "not given" — but `??` only
                // catches undefined, so `''` would be stored as an empty string. The
                // column would then read as "an address was supplied and it is blank",
                // which is a different claim, and the profile page would render an
                // empty <address> block for it.
                details.addressLine1 || null,
                details.addressLine2 || null,
                details.addressCity || null,
                details.addressState || null,
                details.addressPincode || null,
                details.addressCountry || "IN",
                details.gstin || null,
                // Stays `??`: organizationSize is a number, and `||` would silently
                // replace a legitimate 0 with the default.
                details.organizationSize ?? env.DEFAULT_ORG_SIZE,
                env.DEFAULT_TIMEZONE,
              ],
            );
            companyId = rows[0]?.id ?? null;
            await client.query("RELEASE SAVEPOINT company_insert");
          } catch (e) {
            await client.query("ROLLBACK TO SAVEPOINT company_insert");
            if ((e as { code?: string }).code !== "23505") throw e;
          }
        }
        if (!companyId) {
          throw new AppError(
            500,
            "CODE_ALLOCATION_FAILED",
            "Could not allocate a company code. Try again.",
          );
        }

        // Everything below is tenant-scoped, so the transaction needs its context.
        await client.query(
          `SELECT set_config('app.company_id', $1, true),
                  set_config('app.role', 'owner', true)`,
          [companyId],
        );

        await client.query(
          `INSERT INTO attendance_rules
             (company_id, week_off_days, half_day_after, absent_after,
              geofence_radius_m, geofence_strict, emp_id_prefix, emp_id_start,
              emp_id_next, default_pf_percent, default_allowance, paid_leave_per_month)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11)`,
          [
            companyId,
            env.DEFAULT_WEEK_OFF_DAYS,
            env.DEFAULT_HALF_DAY_AFTER,
            env.DEFAULT_ABSENT_AFTER,
            env.DEFAULT_GEOFENCE_RADIUS_M,
            env.DEFAULT_GEOFENCE_STRICT,
            prefix,
            start,
            env.DEFAULT_PF_PERCENT,
            env.DEFAULT_ALLOWANCE,
            env.DEFAULT_PAID_LEAVE_PER_MONTH,
          ],
        );

        // The owner takes the base code: prefix GFD + start 1000 -> GFD1000, so the
        // first hire is GFD1001.
        const ownerCode = `${prefix}${start}`;
        const { rows: userRows } = await client.query<{ id: string }>(
          `INSERT INTO users
             (company_id, role, status, employee_code, name, email, password_hash,
              email_verified, joining_date, approved_at)
           VALUES ($1, 'owner', 'approved', $2, $3, $4, $5, true, current_date, now())
           RETURNING id`,
          [
            companyId,
            ownerCode,
            details.ownerName,
            draft.email,
            draft.password_hash,
          ],
        );
        const ownerId = userRows[0]?.id;
        if (!ownerId) throw new Error("Owner insert returned no id");

        await client.query(
          `UPDATE attendance_rules SET emp_id_next = emp_id_start + 1 WHERE company_id = $1`,
          [companyId],
        );

        // Only the three gazetted fixed-date holidays. Festival dates are lunar and
        // regional; seeding guesses would put wrong holidays on real calendars and
        // silently change day_status.
        const year = Number(new Date().getUTCFullYear());
        for (const holiday of [
          ...nationalHolidaysFor(year),
          ...nationalHolidaysFor(year + 1),
        ]) {
          await client.query(
            `INSERT INTO holidays (company_id, holiday_date, name, holiday_type, is_paid)
             VALUES ($1, $2, $3, 'national', true)
             ON CONFLICT (company_id, holiday_date) DO NOTHING`,
            [companyId, holiday.date, holiday.name],
          );
        }

        await writeAudit(client, companyId, {
          actorId: ownerId,
          actorName: String(details.ownerName ?? ""),
          actorRole: "owner",
          action: "company.create",
          entity: "companies",
          entityId: companyId,
          after: { name: details.companyName, companyCode },
          ip: req.ip,
          userAgent: req.headers["user-agent"] ?? null,
        });

        await client.query("COMMIT");

        // Outside the transaction: if this failed inside it, a stuck draft row would
        // roll back a successfully provisioned company.
        await pool.query(`DELETE FROM pending_signups WHERE id = $1`, [
          draft.id,
        ]);

        return reply.status(201).send({
          companyCode,
          companyName: String(details.companyName ?? ""),
          ownerEmployeeCode: ownerCode,
          accessToken: signAccessToken(env.JWT_SECRET, {
            sub: ownerId,
            role: "owner",
            companyId,
            employeeCode: ownerCode,
          }),
        });
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        // Somebody claimed the address between step 1's check and this commit. The
        // rollback above already undid the company, its rules and its holidays, so
        // there is nothing half-provisioned left behind — only a wizard to restart.
        if (isEmailCollision(e)) throw EMAIL_IN_USE;
        throw e;
      } finally {
        client.release();
      }
    },
  );

  // -------------------------------------------------------------------------
  // EMPLOYEE — step 1 of 4: personal details
  // -------------------------------------------------------------------------
  fastify.post(
    "/onboarding/employee/details",
    { config: { rateLimit: SIGNUP_LIMIT } },
    async (req, reply) => {
      const body = EmployeeDetailsRequest.parse(req.body);

      /*
       * NO "IS THIS EMAIL TAKEN" CHECK HERE, and its absence is deliberate — it was
       * written, and removed.
       *
       * Employee emails became globally unique in 0024, so the temptation is to refuse a
       * duplicate on the first form rather than at step 3. But this step does not yet
       * know which company they are joining — the code arrives two steps later — so the
       * only refusal available here is the generic one, and it would replace three
       * messages that actually help:
       *
       *   "You have already asked to join. Wait for the owner to approve it."
       *   "That email already owns this company; sign in as the owner."
       *   "A previous request from this email was rejected."
       *
       * All three are produced by the join step, which knows the company and reads the
       * row back to say what is true of it. A cross-company collision — the one case
       * that step could not previously explain — is now caught there too, by
       * runJoinInsert. So every path already ends in a sentence someone can act on, and
       * an earlier, vaguer one is worth less than the two steps it saves.
       */
      const { password, confirmPassword: _c, aadhaar, ...payload } = body;

      await pool.query(
        `INSERT INTO pending_signups
           (email, kind, payload, password_hash, aadhaar_cipher, aadhaar_last4, expires_at)
         VALUES ($1, 'employee', $2, $3, $4, $5, now() + make_interval(secs => $6))
         ON CONFLICT (email, kind) DO UPDATE
           SET payload = EXCLUDED.payload,
               password_hash = EXCLUDED.password_hash,
               aadhaar_cipher = EXCLUDED.aadhaar_cipher,
               aadhaar_last4 = EXCLUDED.aadhaar_last4,
               updated_at = now(),
               expires_at = EXCLUDED.expires_at`,
        [
          body.email,
          JSON.stringify(payload),
          await hashPassword(password),
          aadhaar ? encryptField(aadhaar, env.FIELD_ENCRYPTION_KEY) : null,
          aadhaar ? lastFour(aadhaar) : null,
          ONBOARDING_TOKEN_TTL_SECONDS,
        ],
      );

      return reply.status(201).send({
        onboardingToken: signOnboardingToken(env.JWT_SECRET, {
          email: body.email,
          step: 2,
        }),
        step: 2,
      });
    },
  );

  fastify.get("/onboarding/employee/details", async (req) => {
    const token = String((req.query as { token?: string }).token ?? "");
    const claims = readOnboardingToken(env.JWT_SECRET, token);
    const draft = draftOrThrow(await loadDraft(pool, claims.email, "employee"));
    draftOrThrow(draft, draft.expired);
    return { details: { ...draft.payload, email: draft.email } };
  });

  // -------------------------------------------------------------------------
  // EMPLOYEE — step 3 of 4: join
  //
  // Rate limited to 5 per IP per hour: this endpoint takes a company code, so an
  // unlimited one is a company-code oracle.
  // -------------------------------------------------------------------------
  fastify.post(
    "/onboarding/employee/join",
    { config: { rateLimit: JOIN_LIMIT } },
    async (req, reply) => {
      const body = EmployeeJoinRequest.parse(req.body);
      const claims = readOnboardingToken(env.JWT_SECRET, body.onboardingToken);

      const draft = draftOrThrow(
        await loadDraft(pool, claims.email, "employee"),
      );
      draftOrThrow(draft, draft.expired);

      const company = await loadCompanyByCode(
        pool,
        companyCache,
        normaliseCompanyCode(body.companyCode),
      );

      // Uniform message whether the code is wrong, the company is inactive, or the
      // company email does not match — three different failures must not be three
      // distinguishable responses on an endpoint that takes a guessable identifier.
      const UNIFORM = new AppError(
        404,
        "COMPANY_NOT_FOUND",
        "No active company matches that code and email. Check both with your employer.",
      );
      if (!company || company.status !== "active") throw UNIFORM;

      const { rows: ownerRows } = await pool.query<{ email: string }>(
        `SELECT email FROM owner_directory WHERE company_id = $1`,
        [company.id],
      );
      if (
        ownerRows[0]?.email?.toLowerCase() !== body.companyEmail.toLowerCase()
      )
        throw UNIFORM;

      const details = draft.payload as Record<string, string | undefined>;

      const created = await insertJoinRequest(company, {
        name: String(details.name ?? ""),
        email: draft.email,
        passwordHash: draft.password_hash,
        aadhaarCipher: draft.aadhaar_cipher,
        aadhaarLast4: draft.aadhaar_last4,
        addressState: details.addressState ?? null,
        addressDistrict: details.addressDistrict ?? null,
        addressFull: details.addressFull ?? null,
      });

      await pool.query(`DELETE FROM pending_signups WHERE id = $1`, [draft.id]);

      await announceJoinRequest(req.log, company, ownerRows[0]?.email ?? "", String(details.name ?? ""));

      return reply.status(201).send({
        companyName: company.name,
        requestedAt: created.created_at.toISOString(),
        status: "pending" as const,
      });
    },
  );

  // -------------------------------------------------------------------------
  // EMPLOYEE — joining by QR code (0042)
  //
  // The owner's QR opens /join/<token>. One form — name, email, password — and the
  // request lands in the same approval queue as the four-step flow above, through the
  // same insert and the same explanations. The token stands in for the company code AND
  // the owner's email: it is unguessable and the owner can replace it at any time.
  // -------------------------------------------------------------------------

  /** One answer for a bad token, a replaced one and an inactive company alike. */
  const JOIN_LINK_INVALID = new AppError(
    404,
    "JOIN_LINK_INVALID",
    "This join code is no longer valid. Ask your employer for their current QR code.",
  );

  async function companyForLink(token: unknown) {
    const parsed = QrJoinToken.safeParse(token);
    if (!parsed.success) throw JOIN_LINK_INVALID;
    const company = await companyForJoinToken(pool, parsed.data);
    if (!company) throw JOIN_LINK_INVALID;
    return company;
  }

  /** What the join page shows before anything is typed: whose company this is. */
  fastify.get(
    "/onboarding/join/:token",
    { config: { rateLimit: QR_JOIN_LOOKUP_LIMIT } },
    async (req) => {
      const company = await companyForLink((req.params as { token?: string }).token);
      return { companyName: company.name };
    },
  );

  fastify.post(
    "/onboarding/join/:token",
    { config: { rateLimit: QR_JOIN_LIMIT } },
    async (req, reply) => {
      const company = await companyForLink((req.params as { token?: string }).token);
      const body = QrJoinRequest.parse(req.body);

      const created = await insertJoinRequest(company, {
        name: body.name,
        email: body.email,
        passwordHash: await hashPassword(body.password),
        aadhaarCipher: null,
        aadhaarLast4: null,
        addressState: null,
        addressDistrict: null,
        addressFull: null,
      });

      await announceJoinRequest(req.log, company, company.ownerEmail ?? "", body.name);

      return reply.status(201).send({
        companyName: company.name,
        requestedAt: created.created_at.toISOString(),
        status: "pending" as const,
      });
    },
  );
}

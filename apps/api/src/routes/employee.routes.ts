import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import Decimal from 'decimal.js';
import {
  CheckoutClaimAnswer,
  EmployeeSelfUpdateRequest,
  FaceEnrolRequest,
  FaceUploadRequest,
  IsoDate,
  LateReasonRequest,
  LeaveRequestCreate,
  PhotoChangeRequestCreate,
  Uuid,
} from '@liveattendance/shared';

import { AppError } from '../plugins/errorHandler.plugin.js';
import type { Env } from '../env.js';
import {
  assertKeyBelongsToCompany,
  PhotoKeyError,
  profileKeyOwner,
  type Storage,
} from '../services/storage.service.js';
import { fetchAttendanceEvidence } from '../db/queries/evidence.queries.js';
import { endOfMonth, localDayOfWeek, unrecordedDay } from '../services/attendance.service.js';
import { fetchCompanyAddress, localDateFor } from '../services/company.service.js';
import { loadRules, rulesForUser, type RulesCache } from '../services/rules.service.js';
import { computeSalary, resolveSalaryRange } from '../services/salary.service.js';
import { createLeaveRequest, fetchLeaveRequests } from '../db/queries/leave.queries.js';
import {
  createPhotoChangeRequest,
  fetchMyPhotoChangeRequests,
  fileUploadedPhoto,
  PhotoRequestConflictError,
  spendPhotoChangeApproval,
} from '../db/queries/photoRequest.queries.js';
import { writeAudit } from '../services/audit.service.js';
import {
  checkoutClaimAnsweredPush,
  leaveRequestedPush,
  photoRequestedPush,
  type Push,
} from '../services/push.service.js';

/**
 * THE SHIFT THAT IS STILL RUNNING, whatever day it started on.
 *
 * The punch card used to be driven by TODAY'S ROW, and that is exactly why somebody
 * working until 01:00 could not end their day: at half past midnight the app looked at
 * the new calendar date, found no check-in, and offered CHECK IN — so the only button
 * available was the one that would break the record further.
 *
 * ONE ROW, ORDERED NEWEST FIRST, with no date predicate at all. It cannot drag in a
 * forgotten shift from last week, because the night sweep closes every open shift once
 * its cut-off has passed (jobs/closeOpenShifts) — so a `live` row is either today's or
 * last night's, by construction.
 */
async function openShiftFor(
  client: PoolClient,
  userId: string,
): Promise<{ id: string; workDate: string; firstIn: string; workedMinutes: number } | null> {
  const { rows } = await client.query<{
    id: string;
    work_date: string;
    first_in: string;
    worked_minutes: number;
  }>(
    `SELECT id, work_date::text AS work_date, first_in, worked_minutes
       FROM attendance
      WHERE user_id = $1 AND live_status = 'live' AND first_in IS NOT NULL
      ORDER BY work_date DESC
      LIMIT 1`,
    [userId],
  );
  const row = rows[0];
  return row
    ? {
        id: row.id,
        workDate: row.work_date,
        firstIn: new Date(row.first_in).toISOString(),
        workedMinutes: row.worked_minutes,
      }
    : null;
}

interface Options {
  rulesCache: RulesCache;
  /** Needed to sign a short-lived URL for the profile photo. */
  storage: Storage;
  /**
   * Tells the owner's phone that something is waiting for them.
   *
   * BOTH USES BELOW ARE FIRE-AND-FORGET, AFTER THE COMMIT. The request row is the
   * record; the notification is a courtesy on top of it, and an employee whose leave was
   * saved must not be shown an error because a push service was slow. See push.service.ts
   * — `notify` already swallows its own failures, and the `void` at each call site is
   * what stops the response waiting on it.
   */
  push: Push;
  /** For PHOTO_RETENTION_DAYS — what "the photo was deleted on schedule" means. */
  env: Env;
}

/**
 * The employee console API (§9).
 *
 * EVERY QUERY HERE NAMES THE USER. It used to lean on the `self_or_owner` RLS policy
 * instead, on the reasoning that the policy is the filter and a hand-written
 * `WHERE user_id = ...` would only hide a missing context. That reasoning had a hole:
 * the policy reads `app_is_owner() OR user_id = app_user_id()`, so it stops narrowing
 * for an owner — and the owner is an employee of their own company. Their "your own
 * record only" pages quietly filled with everyone's rows.
 *
 * RLS still bounds the COMPANY and is what makes a missing context fail closed. These
 * filters bound the PERSON. Both, not either.
 *
 * Every route is behind `requireApproved`, so a pending employee reaches none of them
 * — enforced on the SERVER, not by hiding links.
 */
export async function employeeRoutes(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { rulesCache, storage, push, env } = opts;
  const approved = { preHandler: fastify.requireApproved };

  function context(req: FastifyRequest) {
    const tenant = req.tenant;
    const company = req.company;
    if (!tenant || !company) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
    return { tenant, company };
  }

  /**
   * A short-lived link to the company's logo, or null.
   *
   * NEVER THROWS. The logo is chrome — it belongs on the payslip and in the header — and
   * a storage hiccup must cost the mark, not the salary figures underneath it. Every
   * screen already renders the platform logo when this is null, which is also what a
   * company that has not set one gets.
   */
  async function signCompanyLogo(
    req: FastifyRequest,
    logoKey: string | null,
  ): Promise<string | null> {
    if (!logoKey) return null;
    try {
      return await storage.createDownloadUrl(logoKey);
    } catch (err) {
      req.log.warn({ err }, 'could not sign the company logo URL');
      return null;
    }
  }

  /** Who is doing this, for the audit row. The name is read, never taken from a token. */
  async function actor(req: FastifyRequest) {
    const { tenant } = context(req);
    const name = await fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{ name: string }>(
        `SELECT name FROM users WHERE id = $1`,
        [tenant.userId],
      );
      return rows[0]?.name ?? '';
    });
    return {
      id: tenant.userId,
      name,
      role: tenant.role,
      ip: req.ip,
      userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
    };
  }

  // -------------------------------------------------------------------------
  // §9 Pending — the ONE screen a pending employee can reach.
  //
  // Behind requireAuth rather than requireApproved, because being pending is
  // precisely the state it reports. Everything else is behind requireApproved.
  // -------------------------------------------------------------------------
  fastify.get('/me/status', { preHandler: fastify.requireAuth }, async (req) => {
    const { tenant, company } = context(req);

    const row = await fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{
        status: string;
        created_at: Date;
        rejection_reason: string | null;
      }>(`SELECT status, created_at, rejection_reason FROM users WHERE id = $1`, [tenant.userId]);
      return rows[0] ?? null;
    });

    if (!row) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');

    return {
      status: row.status,
      companyName: company.name,
      requestedAt: new Date(row.created_at).toISOString(),
      rejectionReason: row.rejection_reason,
    };
  });

  // -------------------------------------------------------------------------
  // §9 Profile — compensation READ-ONLY.
  // -------------------------------------------------------------------------
  fastify.get('/me/profile', approved, async (req) => {
    const { tenant, company } = context(req);

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query(
        `SELECT id, name, email, phone, employee_code, department, joining_date,
                address_state, address_district, address_full, aadhaar_last4, photo_key
           FROM users WHERE id = $1`,
        [tenant.userId],
      );
      const user = rows[0];
      if (!user) throw new AppError(404, 'NOT_FOUND', 'Profile not found.');

      /**
       * A SIGNED, SHORT-LIVED URL — never the key, and never a public object.
       *
       * The bucket stays private, so a photo is only ever reachable through a link
       * this server minted for this caller, and that link expires in minutes. Handing
       * out the key instead would be handing out permanent access to anyone the URL
       * was ever forwarded to.
       *
       * A signing failure is not a profile failure: the page renders with initials.
       */
      let photoUrl: string | null = null;
      if (user.photo_key) {
        try {
          photoUrl = await storage.createDownloadUrl(String(user.photo_key));
        } catch (err) {
          req.log.warn({ err }, 'could not sign the profile photo URL');
        }
      }

      /**
       * NAMED, not left to RLS.
       *
       * `self_or_owner` reads `app_is_owner() OR user_id = app_user_id()`, so it stops
       * narrowing the moment the caller is an owner — and the owner is an employee of
       * their own company, with a code and a punch card, so they use this console too.
       * Relying on the policy alone handed them whichever colleague's row sorted first
       * under the heading "your pay".
       *
       * RLS still bounds the company; this bounds the person. Every /me/ query names
       * the user for the same reason.
       */
      const { rows: compensation } = await client.query(
        `SELECT monthly_salary, pf_percent, allowance, effective_from
           FROM compensation
          WHERE user_id = $1 AND effective_from <= current_date
          ORDER BY effective_from DESC LIMIT 1`,
        [tenant.userId],
      );

      return {
        user: {
          name: user.name,
          email: String(user.email),
          phone: user.phone,
          employeeCode: user.employee_code,
          department: user.department,
          joiningDate: user.joining_date,
          addressState: user.address_state,
          addressDistrict: user.address_district,
          addressFull: user.address_full,
          // Only the last four are ever returned, and never from a list endpoint.
          aadhaarLast4: user.aadhaar_last4,
          photoUrl,
        },
        company: {
          name: company.name,
          companyCode: company.companyCode,
          timezone: company.timezone,
          logoUrl: await signCompanyLogo(req, company.logoKey),
        },
        /**
         * READ-ONLY, and not merely in the UI: the update route below accepts no
         * compensation field at all, and the app role has no UPDATE grant on the
         * table. Salary is never employee-editable.
         */
        compensation: compensation[0]
          ? {
              monthlySalary: compensation[0].monthly_salary,
              pfPercent: String(compensation[0].pf_percent),
              allowance: String(compensation[0].allowance),
              effectiveFrom: compensation[0].effective_from,
            }
          : null,
      };
    });
  });

  /** Editable: photo, phone, address. Nothing else — see EmployeeSelfUpdateRequest. */
  fastify.patch('/me/profile', approved, async (req) => {
    const { tenant } = context(req);
    const body = EmployeeSelfUpdateRequest.parse(req.body);

    await fastify.withTenant(tenant, async (client) => {
      await client.query(
        `UPDATE users
            SET phone            = COALESCE($2, phone),
                address_state    = COALESCE($3, address_state),
                address_district = COALESCE($4, address_district),
                address_full     = COALESCE($5, address_full),
                photo_key        = COALESCE($6, photo_key),
                updated_at = now()
          WHERE id = $1`,
        [
          tenant.userId,
          /*
           * `||`, not `??`. A key that is ABSENT means "leave it alone" and COALESCE
           * handles that; a key present and BLANK means "clear it", which only reaches
           * the column as NULL if the empty string is mapped here. With `??` the
           * profile form would store '' and the page would then render an address line
           * that exists and is empty — a different claim from "not given".
           *
           * `photoKey` keeps `??` because it is never sent blank: it is a storage key
           * or it is not there at all.
           */
          body.phone || null,
          body.addressState || null,
          body.addressDistrict || null,
          body.addressFull || null,
          body.photoKey ?? null,
        ],
      );
    });

    return { ok: true };
  });

  /**
   * The eye, on the employee's own record.
   *
   * The same query the owner's console uses, scoped to this user by an explicit
   * `userId` — `self_or_owner` stops narrowing for an owner, and an owner is an
   * employee of their own company, so relying on the policy alone would let them open
   * anybody's day through the self-service route.
   *
   * Offered at all because the photograph is of THEM. A record kept about somebody that
   * they cannot see is the thing the privacy policy promises this is not, and an
   * employee disputing a punch needs the same evidence their employer is looking at.
   */
  fastify.get('/me/attendance/:id/evidence', approved, async (req) => {
    const { tenant, company } = context(req);
    const { id } = req.params as { id: string };

    const evidence = await fastify.withTenant(tenant, (client) =>
      fetchAttendanceEvidence(client, {
        attendanceId: id,
        retentionDays: env.PHOTO_RETENTION_DAYS,
        userId: tenant.userId,
      }),
    );
    if (!evidence) throw new AppError(404, 'NOT_FOUND', 'No such attendance record.');

    const punches = [];
    for (const { photoKey, ...rest } of evidence.punches) {
      let photoUrl: string | null = null;
      if (photoKey) {
        try {
          photoUrl = await storage.createDownloadUrl(photoKey);
        } catch (err) {
          // A photo that will not sign costs that punch its picture, not the whole
          // day its times, distances and verification state.
          req.log.warn({ err }, 'could not sign a punch photo');
        }
      }
      punches.push({ ...rest, photoUrl });
    }

    return {
      attendanceId: evidence.attendanceId,
      employeeName: evidence.employeeName,
      employeeCode: evidence.employeeCode,
      workDate: evidence.workDate,
      dayStatus: evidence.dayStatus,
      timezone: company.timezone,
      // Not signed here. On your own record the enrolled photo is already on your
      // profile page, and the question this screen answers is what was recorded today.
      profilePhotoUrl: null,
      punches,
    };
  });

  // -------------------------------------------------------------------------
  // Face attendance — enrolment and the stored template
  // -------------------------------------------------------------------------

  /**
   * What this device needs to verify the person in front of it.
   *
   * Returns the caller's OWN descriptor. That is deliberate and is what keeps this a
   * 1:1 verification rather than a 1:N identification: the session already says who
   * they claim to be, and the face check only confirms it. Shipping the whole roster's
   * templates to a browser so it could work out who somebody is would be a far larger
   * exposure to solve a question nobody asked.
   */
  fastify.get('/me/face', approved, async (req) => {
    const { tenant } = context(req);

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{
        face_descriptor: number[] | null;
        face_enrolled_at: Date | null;
        photo_key: string | null;
        name: string;
        employee_code: string | null;
        department: string | null;
        joining_date: string | null;
      }>(
        `SELECT face_descriptor, face_enrolled_at, photo_key,
                name, employee_code, department, joining_date::text AS joining_date
           FROM users WHERE id = $1`,
        [tenant.userId],
      );

      const row = rows[0];

      /**
       * THE PHOTO ITSELF, signed — not just a boolean.
       *
       * The profile screen shows what is on file next to the camera that would replace
       * it, and the punch gate needs to know whether there is anything to match
       * against before it opens a scanner at all. A short-lived signed link, because
       * the bucket is private and a key would be permanent access.
       */
      let photoUrl: string | null = null;
      if (row?.photo_key) {
        try {
          photoUrl = await storage.createDownloadUrl(String(row.photo_key));
        } catch (err) {
          req.log.warn({ err }, 'could not sign the face photo URL');
        }
      }

      // Where a replacement stands, if one was ever asked for. Only the newest matters
      // — the unique index allows at most one open at a time.
      const requests = await fetchMyPhotoChangeRequests(client, tenant.userId);
      const open = requests.find(
        (r) => r.status === 'pending' || r.status === 'approved',
      );

      let proposedPhotoUrl: string | null = null;
      if (open?.proposedPhotoKey) {
        try {
          proposedPhotoUrl = await storage.createDownloadUrl(open.proposedPhotoKey);
        } catch (err) {
          req.log.warn({ err }, 'could not sign the uploaded photo URL');
        }
      }

      return {
        enrolled: Boolean(row?.face_descriptor),
        enrolledAt: row?.face_enrolled_at ? row.face_enrolled_at.toISOString() : null,
        descriptor: row?.face_descriptor ?? null,
        hasPhoto: Boolean(row?.photo_key),
        photoUrl,
        /**
         * Whether this person may capture right now, and why not if they may not.
         *
         * Computed on the SERVER. The screen needs it to decide what to offer, but the
         * enrolment route re-derives the same answer rather than trusting this — a
         * flag sent to a browser is a suggestion, and the control it stands for is the
         * one that stops somebody enrolling a colleague's face.
         */
        canCapture:
          !row?.face_descriptor ||
          tenant.role === 'owner' ||
          open?.status === 'approved',
        photoRequest: open
          ? {
              id: open.id,
              status: open.status,
              createdAt: open.createdAt,
              /**
               * 'upload' when a photo from the gallery is waiting on it, so the screen
               * can show the person WHICH photo they sent rather than a bare "pending".
               */
              kind: open.proposedPhotoKey ? ('upload' as const) : ('live' as const),
              proposedPhotoUrl: proposedPhotoUrl,
            }
          : null,
        /** Owners answer to nobody, so they are never sent to a queue. */
        needsApprovalToChange: tenant.role !== 'owner',
        /**
         * The record this face will be attached to, sent alongside.
         *
         * Enrolment is not a form to fill in — the person already exists, with a name,
         * a code and a department. Showing those back before the camera opens is what
         * makes "no photo on file" read as *your* record missing a photo rather than
         * as a stranger being asked for a selfie, and it lets them catch immediately
         * if they are signed in as somebody else.
         */
        person: {
          name: row?.name ?? '',
          employeeCode: row?.employee_code ?? null,
          department: row?.department ?? null,
          joiningDate: row?.joining_date ?? null,
        },
      };
    });
  });

  /**
   * Enrol, or replace an enrolment.
   *
   * THE FIRST ONE IS FREE; EVERY REPLACEMENT IS APPROVED.
   *
   * Re-enrolling had to stay possible — faces change, and a template that no longer
   * matches its owner locks somebody out of their own attendance with no way back. But
   * once a punch is matched against the stored face, whoever can silently replace it
   * can enrol a colleague and hand over their attendance. That is the buddy-punching
   * the face check exists to stop, arriving through the front door.
   *
   * So: nothing on file yet — capture, it is their own session and there is nothing to
   * protect. Something on file — an owner must have opened a window first, and the
   * approval is SPENT in the same transaction that uses it.
   *
   * Owners are exempt because there is nobody above them to ask. Their replacements
   * land in the audit log instead, which is the record that would matter afterwards.
   */
  fastify.post('/me/face/enrol', approved, async (req) => {
    const { tenant } = context(req);
    const body = FaceEnrolRequest.parse(req.body);
    const who = await actor(req);

    // Same check as a punch photo: the client returns a key it was issued, and this is
    // what stops it claiming one belonging to another company's storage prefix.
    if (body.photoKey) {
      try {
        assertKeyBelongsToCompany(body.photoKey, tenant.companyId, 'profile');
      } catch (err) {
        if (err instanceof PhotoKeyError) {
          throw new AppError(403, 'PHOTO_KEY_REJECTED', err.message);
        }
        throw err;
      }
    }

    const enrol = (client: import('pg').PoolClient) =>
      client.query(
        `UPDATE users
            SET face_descriptor  = $2::real[],
                face_enrolled_at = now(),
                face_consent_at  = now(),
                photo_key        = COALESCE($3, photo_key),
                updated_at       = now()
          WHERE id = $1`,
        [tenant.userId, body.descriptor, body.photoKey ?? null],
      );

    const { rows: before } = await fastify.withTenant(tenant, (client) =>
      client.query<{ has_face: boolean }>(
        `SELECT face_descriptor IS NOT NULL AS has_face FROM users WHERE id = $1`,
        [tenant.userId],
      ),
    );
    const replacing = before[0]?.has_face === true;

    // First photo, or an owner replacing their own: the caller's own context is enough,
    // and it is the narrowest one available.
    if (!replacing || tenant.role === 'owner') {
      await fastify.withTenant(tenant, async (client) => {
        await enrol(client);
        if (replacing) {
          await writeAudit(client, tenant.companyId, {
            actorId: who.id,
            actorName: who.name,
            actorRole: who.role,
            action: 'face.replace',
            entity: 'users',
            entityId: tenant.userId,
            after: { self: true, approvedBy: null },
            ip: who.ip,
            userAgent: who.userAgent,
          });
        }
      });
      return { ok: true, enrolled: true };
    }

    /*
     * An employee replacing an existing face. ONE TRANSACTION, deliberately.
     *
     * Spending the approval and writing the new template must commit together. Split
     * across two transactions they can disagree in both directions: the template
     * replaced with the approval still open (a second free replacement), or the
     * approval burnt with the template unchanged (the employee has to ask again for
     * something they never got).
     *
     * Runs under withCompany — a SYSTEM context — because `owner_decides` gates every
     * UPDATE on photo_change_requests and an employee context cannot satisfy it. Same
     * reasoning as 0009: 'system' is unforgeable from a token, and the authorisation
     * happened above. Both statements still name this user explicitly, so the widened
     * context cannot reach anybody else's row.
     */
    const spent = await fastify.withCompany(tenant.companyId, async (client) => {
      const requestId = await spendPhotoChangeApproval(client, tenant.userId);
      if (!requestId) return null;

      await enrol(client);
      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: who.role,
        action: 'face.replace',
        entity: 'users',
        entityId: tenant.userId,
        after: { self: false, photoChangeRequestId: requestId },
        ip: who.ip,
        userAgent: who.userAgent,
      });
      return requestId;
    });

    if (!spent) {
      throw new AppError(
        403,
        'PHOTO_CHANGE_NOT_APPROVED',
        'Your photo is already set. Ask your employer to approve a photo update before taking a new one.',
      );
    }

    return { ok: true, enrolled: true, photoChangeRequestId: spent };
  });

  /**
   * Send a photo from the gallery — for the OWNER to approve. See 0043.
   *
   * NEVER APPLIED BY THE PERSON WHO SENT IT, not even as a first photo. A live capture
   * proves somebody was in front of the lens while the anti-spoof models watched; a
   * file proves nothing about who chose it, and "upload a colleague's portrait" is the
   * buddy-punching the face check exists to stop. So the picture waits on a request,
   * and the owner — looking at it beside the photo on file — is who makes it the face
   * attendance matches against.
   *
   * Owners apply their own directly, as they already may with the camera: there is
   * nobody above them to ask, and the replacement lands in the audit log instead.
   *
   * The live camera is untouched by this: a first photo taken live is still instant.
   */
  fastify.post('/me/face/upload', approved, async (req, reply) => {
    const { tenant } = context(req);
    const body = FaceUploadRequest.parse(req.body);
    const who = await actor(req);

    try {
      assertKeyBelongsToCompany(body.photoKey, tenant.companyId, 'profile');
    } catch (err) {
      if (err instanceof PhotoKeyError) {
        throw new AppError(403, 'PHOTO_KEY_REJECTED', err.message);
      }
      throw err;
    }
    // Their OWN upload — see profileKeyOwner. A colleague's key would put that face up
    // for approval, and a rejection would delete it.
    if (profileKeyOwner(body.photoKey) !== tenant.userId) {
      throw new AppError(403, 'PHOTO_KEY_REJECTED', 'That photo was not uploaded by you.');
    }

    if (tenant.role === 'owner') {
      await fastify.withTenant(tenant, async (client) => {
        const { rows } = await client.query<{ had_face: boolean }>(
          `SELECT face_descriptor IS NOT NULL AS had_face FROM users WHERE id = $1`,
          [tenant.userId],
        );
        await client.query(
          `UPDATE users
              SET face_descriptor  = $2::real[],
                  face_enrolled_at = now(),
                  face_consent_at  = now(),
                  photo_key        = $3,
                  updated_at       = now()
            WHERE id = $1`,
          [tenant.userId, body.descriptor, body.photoKey],
        );
        if (rows[0]?.had_face) {
          await writeAudit(client, tenant.companyId, {
            actorId: who.id,
            actorName: who.name,
            actorRole: who.role,
            action: 'face.replace',
            entity: 'users',
            entityId: tenant.userId,
            after: { self: true, approvedBy: null, uploaded: true },
            ip: who.ip,
            userAgent: who.userAgent,
          });
        }
      });
      return { ok: true, status: 'applied' as const };
    }

    let filed: { id: string; replacedProposal: string | null };
    try {
      filed = await fastify.withCompany(tenant.companyId, (client) =>
        fileUploadedPhoto(client, {
          companyId: tenant.companyId,
          userId: tenant.userId,
          photoKey: body.photoKey,
          descriptor: body.descriptor,
        }),
      );
    } catch (err) {
      if (err instanceof PhotoRequestConflictError) {
        throw new AppError(409, 'PHOTO_CHANGE_ALREADY_APPROVED', err.message);
      }
      throw err;
    }

    // The photo it replaced on the request will never be looked at again. Best effort:
    // a leftover object is storage, not a wrong answer.
    if (filed.replacedProposal && filed.replacedProposal !== body.photoKey) {
      void storage.deleteObjects([filed.replacedProposal]).catch(() => {});
    }

    void push.notifyOwner(tenant.companyId, photoRequestedPush(who.name));

    reply.code(201);
    return { ok: true, status: 'pending' as const, requestId: filed.id };
  });

  // -------------------------------------------------------------------------
  // Photo change requests — see 0012
  // -------------------------------------------------------------------------

  /** Where the caller's own requests stand. */
  fastify.get('/me/photo-request', approved, async (req) => {
    const { tenant } = context(req);
    return fastify.withTenant(tenant, async (client) => ({
      requests: await fetchMyPhotoChangeRequests(client, tenant.userId),
    }));
  });

  /**
   * Ask to replace the photo on file.
   *
   * Refused for owners, rather than silently accepted and left in a queue nobody
   * decides: an owner can already replace their own, so a request from one would sit
   * pending forever and read as a system that had lost it.
   */
  fastify.post('/me/photo-request', approved, async (req, reply) => {
    const { tenant } = context(req);
    const body = PhotoChangeRequestCreate.parse(req.body);

    if (tenant.role === 'owner') {
      throw new AppError(
        409,
        'NO_APPROVAL_NEEDED',
        'You can replace your own photo from your profile — there is nobody to ask.',
      );
    }

    try {
      const request = await fastify.withTenant(tenant, (client) =>
        createPhotoChangeRequest(client, {
          companyId: tenant.companyId,
          userId: tenant.userId,
          reason: body.reason,
        }),
      );
      // Same shape as the leave request above: committed first, announced after, and
      // never awaited. The queue this lands in is the one the owner already has a badge
      // for; this is what makes the badge arrive rather than wait to be found.
      const who = await actor(req);
      void push.notifyOwner(tenant.companyId, photoRequestedPush(who.name));

      reply.code(201);
      return { ok: true, request };
    } catch (err) {
      if (err instanceof PhotoRequestConflictError) {
        throw new AppError(409, 'REQUEST_ALREADY_OPEN', err.message);
      }
      throw err;
    }
  });

  /**
   * Withdraw the face template.
   *
   * Biometric data has to be erasable on request, so this is a route rather than a
   * support ticket. All three columns clear together — the CHECK constraint requires
   * it, and half an enrolment is a record nobody could account for.
   */
  fastify.delete('/me/face', approved, async (req) => {
    const { tenant } = context(req);

    await fastify.withTenant(tenant, async (client) => {
      await client.query(
        `UPDATE users
            SET face_descriptor = NULL, face_enrolled_at = NULL, face_consent_at = NULL,
                updated_at = now()
          WHERE id = $1`,
        [tenant.userId],
      );
    });

    return { ok: true, enrolled: false };
  });

  // -------------------------------------------------------------------------
  // §9 Dashboard
  // -------------------------------------------------------------------------
  fastify.get('/me/dashboard', approved, async (req) => {
    const { tenant, company } = context(req);
    const query = req.query as Record<string, string | undefined>;

    const today = localDateFor(company.timezone);
    /*
     * ANY SPAN, NOT ONLY A MONTH. The dashboard now carries the same Today / Month /
     * Year / Custom filter as the salary screen beside it, so it resolves its range with
     * the same function — "this month" cannot then mean one thing here and another one
     * click away. `?period=YYYY-MM` still works, and no query at all is still the
     * current month in the company's zone.
     */
    const { from, to } = resolveSalaryRange(query, today);

    return fastify.withTenant(tenant, async (client) => {
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      // THEIR rules (0039): the week drawn on this calendar and the leave cap applied to
      // this pay are the ones their own group sets, not the company's default.
      const personal = rules ? rulesForUser(rules, tenant.userId) : null;

      const { rows: todayRows } = await client.query(
        `SELECT day_status, live_status, first_in, last_out, worked_minutes
           FROM attendance WHERE user_id = $2 AND work_date = $1`,
        [today, tenant.userId],
      );

      /**
       * Delegated to computeSalary rather than assembled here.
       *
       * This used to build one crude segment of its own — no mid-month raise splitting,
       * and after formula version 2 it would also have needed its own copy of the
       * week-off derivation. Two assemblies of the same inputs is how the dashboard and
       * the salary screen start quoting different figures for the same month. One call,
       * one answer.
       */
      const salary = await computeSalary(client, {
        userId: tenant.userId,
        from,
        to,
        weekOffDays: personal?.weekOffDays ?? [],
        paidLeavePerMonth: personal?.paidLeavePerMonth ?? 0,
        today,
      });
      const totals = salary.totals;

      /**
       * EVERY DAY OF THE MONTH, driven by generate_series rather than by whichever
       * attendance rows happen to exist.
       *
       * Grouped off the attendance table, this left holes: the markAbsent job skips
       * week-offs instead of writing rows for them, so an employee's Sundays were simply
       * missing from their own calendar — and so was every day still to come in the
       * month. The grid could not be laid out as a month at all, because the cells it
       * had were 01, 03, 04, 05 with nothing to say where 02 belonged. A festival on a
       * day nobody worked disappeared for the same reason, which is precisely the case a
       * holiday describes.
       *
       * This is the per-employee twin of fetchCalendar in dashboard.queries.ts. The
       * shape differs — one person's status per day, not counts across a roster — so it
       * is a second query rather than a shared one, but the three sources are the same
       * and deliberately so: attendance for what happened, `holidays` for the festival,
       * and the owner's weekOffDays RULE for the week-off. RLS scopes both joins to the
       * company; the user_id predicate is inside the join so a day with no row of this
       * employee's still produces a cell.
       *
       * THE JOINING DATE AND APPROVED LEAVE travel with every day, for the days that
       * have no row: they are what tells an absence from a day before this person was
       * on the roster. See `unrecordedDay`. The leave check is an EXISTS rather than a
       * join so an overlap between two requests cannot produce a second cell for a day.
       */
      const { rows: calendar } = await client.query(
        `SELECT d.day::text AS work_date,
                a.day_status, a.first_in, a.last_out,
                a.worked_minutes, a.overtime_minutes, a.is_late,
                h.name AS holiday_name,
                u.joining_date::text AS joining_date,
                EXISTS (SELECT 1 FROM leave_requests l
                         WHERE l.user_id = $3 AND l.status = 'approved'
                           AND d.day BETWEEN l.from_date AND l.to_date) AS on_leave
           FROM (
             SELECT generate_series($1::date, $2::date, interval '1 day')::date AS day
           ) d
           LEFT JOIN attendance a ON a.work_date = d.day AND a.user_id = $3
           LEFT JOIN holidays   h ON h.holiday_date = d.day
           LEFT JOIN users      u ON u.id = $3
          ORDER BY d.day`,
        [from, to, tenant.userId],
      );

      const weekOffDays = new Set(personal?.weekOffDays ?? []);

      const leave = await fetchLeaveRequests(client, tenant.userId);

      const { rows: upcoming } = await client.query<{
        date: string;
        name: string;
        days_away: number;
      }>(
        `SELECT holiday_date::text AS date, name, (holiday_date - $1::date) AS days_away
           FROM holidays
          WHERE holiday_date >= $1::date
          ORDER BY holiday_date
          LIMIT 3`,
        [today],
      );

      return {
        today,
        timezone: company.timezone,
        // The span everything below describes. The console's filter comes up showing
        // whichever mode this pair IS, rather than guessing at the default.
        from,
        to,
        /** The month the span starts in. Kept for callers that predate `from`/`to`. */
        period: from.slice(0, 7),
        todayStatus: todayRows[0]
          ? {
              dayStatus: todayRows[0].day_status,
              liveStatus: todayRows[0].live_status,
              firstIn: todayRows[0].first_in ? new Date(todayRows[0].first_in).toISOString() : null,
              lastOut: todayRows[0].last_out ? new Date(todayRows[0].last_out).toISOString() : null,
              workedMinutes: todayRows[0].worked_minutes,
            }
          : null,
        pendingLeave: leave.filter((l) => l.status === 'pending'),
        /**
         * Answers from the last week: the news somebody asked for and may not have been
         * told, if they never allowed notifications on this phone.
         */
        decidedLeave: leave
          .filter(
            (l) =>
              (l.status === 'approved' || l.status === 'rejected') &&
              l.decidedAt !== null &&
              Date.now() - new Date(l.decidedAt).getTime() < 7 * 24 * 60 * 60 * 1000,
          )
          .slice(0, 3)
          .map((l) => ({
            id: l.id,
            fromDate: l.fromDate,
            toDate: l.toDate,
            status: l.status,
          })),
        upcomingHolidays: upcoming.map((row) => ({
          date: row.date,
          name: row.name,
          daysAway: Number(row.days_away),
        })),
        /** What THIS person is judged by (0039), so the screen can say "shift starts". */
        shift: personal
          ? {
              start: personal.workdayStart,
              fullDayMinutes: personal.minFullDayMinutes,
              paidLeavePerMonth: personal.paidLeavePerMonth,
            }
          : null,
        totals: {
          presentDays: totals.presentDays,
          halfDays: totals.halfDays,
          absentDays: totals.absentDays,
          leaveDays: totals.leaveDays,
          paidLeaveDays: totals.paidLeaveDays,
          weekOffDays: totals.weekOffDays,
          holidayDays: totals.holidayDays,
          // NULL when no salary has been set — an em dash, never a zero (§5.5).
          monthlySalary: salary.months[salary.months.length - 1]?.monthlySalary ?? null,
          payable: totals.payable,
          pfAmount: totals.pfAmount,
          allowance: totals.allowance,
        },
        calendar: calendar.map((row) => {
          const date = row.work_date as string;
          const dayStatus = (row.day_status as string | null) ?? null;
          const isWeekOff = weekOffDays.has(localDayOfWeek(date));
          const holidayName = (row.holiday_name as string | null) ?? null;
          return {
            date,
            /*
             * What was RECORDED, and null where nothing was. It stays exactly that — the
             * row or its absence — so nothing reading this field is handed a status the
             * table does not hold.
             */
            dayStatus,
            /**
             * What a day with no row IS — see `unrecordedDay`. Null when there is a row.
             *
             * A second field rather than a value written into `dayStatus`, so the two
             * are never confused: one is the record, and this is what its absence means.
             * The console draws 'absent' and 'leave' as those statuses, and says "before
             * joining" for the days that are neither absence nor attendance.
             */
            unrecorded:
              dayStatus === null
                ? unrecordedDay({
                    date,
                    today,
                    joiningDate: (row.joining_date as string | null) ?? null,
                    isWeekOff,
                    isHoliday: holidayName !== null,
                    onLeave: row.on_leave === true,
                  })
                : null,
            /*
             * Both carried alongside the status rather than folded into it, because a
             * week-off and a festival are facts about the DAY that hold whether or not
             * this person has a row on it — including for days in the future, which have
             * no attendance at all.
             */
            isWeekOff,
            holidayName,
            firstIn: row.first_in ? new Date(row.first_in).toISOString() : null,
            lastOut: row.last_out ? new Date(row.last_out).toISOString() : null,
            // The rest of the day's record, for the panel a tapped date opens.
            workedMinutes: Number(row.worked_minutes ?? 0),
            overtimeMinutes: Number(row.overtime_minutes ?? 0),
            isLate: row.is_late === true && row.first_in !== null,
          };
        }),
      };
    });
  });

  // -------------------------------------------------------------------------
  // §9 Attendance — the CURRENT MONTH by default. READ-ONLY.
  //
  // It was today plus five days, which is the span for "did this week go in" and the
  // wrong one for every other reason somebody opens this screen. The question it is
  // most often asked is "what am I being paid for", and that is a month — six days
  // could not reach the start of one, so an employee checking their pay had a screen
  // that could not show the period the pay covers.
  //
  // The DEFAULT lives here rather than in the client because the month depends on the
  // company's local today, and the browser does not know it until a response arrives.
  // Defaulting on the client would mean an unfiltered request, then a second one for
  // the month, on every single page load.
  //
  // No user_id predicate: self_or_owner returns only this employee's rows. That is
  // the DoD item — verified at the database level, not by a WHERE clause.
  // -------------------------------------------------------------------------
  fastify.get('/me/attendance', approved, async (req) => {
    const { tenant, company } = context(req);
    const query = req.query as Record<string, string | undefined>;

    const today = localDateFor(company.timezone);
    /*
     * Each end falls back through the other, so a half-specified range still means
     * something: `?from=2026-07-01` alone is the whole of July rather than July-to-now.
     * The console always sends both.
     */
    const to = query.to ?? endOfMonth(query.from ?? today);
    const from = query.from ?? `${to.slice(0, 7)}-01`;
    IsoDate.parse(from);
    IsoDate.parse(to);

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query(
        `SELECT a.id, a.work_date, a.first_in, a.last_out, a.worked_minutes,
                a.day_status, a.live_status, a.is_late, a.late_by_minutes,
                a.edited_at, a.edit_reason, e.name AS edited_by_name,
                -- WHICH time moved, and what it moved FROM. /terms promises that every
                -- correction is "permanently attributed and visible to the affected
                -- employee", and the attribution was the only half being kept: the
                -- employee could see that their employer had changed something and read
                -- the excuse, but not what the record said before. That is the half they
                -- would dispute.
                a.edit_field, a.edit_old_value, a.edit_new_value,
                -- Their employer correcting what the day COUNTS as (0033) — to what, from
                -- what, who and why. Shown whichever way it went: a day forgiven is as
                -- much a change to their record as a day taken away.
                a.status_override, a.status_override_leave_type, a.status_override_from,
                a.status_override_reason, a.status_override_at,
                so.name AS status_override_by_name,
                -- Whether the eye has anything to show. Only a boolean here: signing
                -- a URL per row would sign a month of photos to draw one icon.
                EXISTS (SELECT 1 FROM punches p
                         WHERE p.attendance_id = a.id AND p.photo_key IS NOT NULL)
                  AS has_photo,
                -- What THEY said about arriving late, in their own words. On their own
                -- history because a person is entitled to read the account of their day
                -- that their employer is reading — and because on today's row it is the
                -- thing the Live screen offers to correct.
                lr.reason AS late_reason, lr.updated_at AS late_reason_at,
                a.overtime_minutes, a.overtime_approved, a.auto_closed_at,
                cc.id AS claim_id, cc.status AS claim_status, cc.claimed_out,
                cc.note AS claim_note
           FROM attendance a
           LEFT JOIN users e ON e.id = a.edited_by
           LEFT JOIN users so ON so.id = a.status_override_by
           LEFT JOIN late_reasons lr ON lr.attendance_id = a.id
           LEFT JOIN checkout_claims cc ON cc.attendance_id = a.id
          WHERE a.user_id = $3 AND a.work_date BETWEEN $1 AND $2
          ORDER BY a.work_date DESC`,
        [from, to, tenant.userId],
      );

      return {
        today,
        timezone: company.timezone,
        period: { from, to },
        /*
         * WHAT THE PUNCH CARD ACTUALLY NEEDS, and the reason it is here rather than
         * inferred from `rows`. A shift that started last night is dated YESTERDAY, and
         * at 00:30 on the first of a month yesterday is not in the period at all — so a
         * client hunting for it in the list would find nothing on exactly the night it
         * matters most. Null whenever nobody is checked in.
         */
        openShift: await openShiftFor(client, tenant.userId),
        rows: rows.map((row) => ({
          id: row.id,
          workDate: row.work_date,
          firstIn: row.first_in ? new Date(row.first_in).toISOString() : null,
          lastOut: row.last_out ? new Date(row.last_out).toISOString() : null,
          workedMinutes: row.worked_minutes,
          dayStatus: row.day_status,
          liveStatus: row.live_status,
          isLate: row.is_late,
          lateByMinutes: row.late_by_minutes,
          hasPhoto: row.has_photo as boolean,
          /*
           * Their own overtime, on their own history — the same argument as `edited`
           * below. A person is entitled to read the account of their day that their
           * employer is reading, and minutes that may become money are the last thing
           * to keep on one side of that.
           */
          overtimeMinutes: row.overtime_minutes as number,
          overtimeApproved: row.overtime_approved as boolean,
          autoClosed: row.auto_closed_at !== null,
          /*
           * "What time did you leave?" — the question, and their answer to it.
           * `pending` with no `lastOut` is the one the app turns into a prompt.
           */
          checkoutClaim: row.claim_id
            ? {
                id: row.claim_id as string,
                status: row.claim_status as string,
                lastOut: row.claimed_out ? new Date(row.claimed_out).toISOString() : null,
                note: (row.claim_note as string | null) ?? null,
              }
            : null,
          /*
           * `editable` says whether the WORDING can still be changed, and it is the
           * same answer the self_edits policy gives: today, and nothing else. A UI
           * hint only — the database is what refuses.
           */
          lateReason: row.late_reason
            ? {
                text: row.late_reason as string,
                at: new Date(row.late_reason_at).toISOString(),
                editable: row.work_date === today,
              }
            : null,
          // Corrections are visible to the affected employee, with the reason —
          // that is what makes owner edits accountable rather than silent.
          edited: row.edited_at
            ? {
                by: row.edited_by_name,
                at: new Date(row.edited_at).toISOString(),
                field: row.edit_field,
                oldValue: row.edit_old_value,
                newValue: row.edit_new_value,
                reason: row.edit_reason,
              }
            : null,
          // The same promise as `edited`: the reason is required, permanent and theirs
          // to read. `by` is null wherever the users policy hides the owner's row from
          // an employee — the screen then says "your employer", as it does for `edited`.
          statusCorrection: row.status_override
            ? {
                to: row.status_override as string,
                leaveType: (row.status_override_leave_type as string | null) ?? null,
                from: row.status_override_from as string,
                by: row.status_override_by_name as string | null,
                at: new Date(row.status_override_at).toISOString(),
                reason: row.status_override_reason as string,
              }
            : null,
        })),
      };
    });
  });


  /**
   * "WHAT TIME DID YOU LEAVE?" — the employee answering.
   *
   * This is the route the whole design leans on. An owner looking at a day with no
   * check-out genuinely does not know which of two opposite things happened: somebody
   * worked until 01:00, or somebody left at 18:00 and forgot the button. Nothing in the
   * data can tell them apart, and the person who CAN is not the one being asked to
   * decide. So the question goes to them, and this is where the answer lands.
   *
   * ANSWERING IS NOT DECIDING. What arrives here is a CLAIM — it changes no hours, no
   * status and nobody's pay until the owner accepts it (/owner/checkout-claims/:id/decide).
   * That asymmetry is the whole reason this is a separate table and not a self-service
   * correction: an employee who could write their own leaving time straight onto the
   * record would be writing their own overtime.
   *
   * IT CAN ONLY BE ANSWERED WHEN IT WAS ASKED. There is no way to volunteer a leaving
   * time for a day nobody queried — `WHERE status = 'pending'` on a row only an owner can
   * create is what enforces that, and it is the reason `owner_asks` is an RLS policy
   * rather than a check in a handler.
   */
  fastify.post('/me/attendance/:id/checkout-claim', approved, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const body = CheckoutClaimAnswer.parse(req.body);
    const who = await actor(req);

    const result = await fastify.withTenant(tenant, async (client) => {
      /*
       * Named user_id as well as leaning on RLS, for the reason given at the top of this
       * file: `self_or_owner` stops narrowing for an owner, and an owner is an employee of
       * their own company — so without this an owner could answer on somebody's behalf
       * from their own session and then approve it.
       */
      const { rows: found } = await client.query<{
        id: string;
        work_date: string;
        first_in: string | null;
        status: string;
      }>(
        `SELECT c.id, c.work_date::text AS work_date, a.first_in, c.status
           FROM checkout_claims c
           JOIN attendance a ON a.id = c.attendance_id
          WHERE c.attendance_id = $1 AND c.user_id = $2`,
        [id, tenant.userId],
      );
      const claim = found[0];
      if (!claim) return { code: 'NOT_ASKED' as const };
      if (claim.status !== 'pending') return { code: 'ALREADY_DECIDED' as const };

      if (claim.first_in && new Date(body.lastOut).getTime() <= new Date(claim.first_in).getTime()) {
        return { code: 'BEFORE_CHECK_IN' as const };
      }
      /*
       * A leaving time in the FUTURE is a typo — almost always a date picker left on
       * today while the day being answered for is last Thursday. Caught here rather than
       * accepted and argued about later, because the person can still fix it while they
       * remember what they meant.
       */
      if (new Date(body.lastOut).getTime() > Date.now()) {
        return { code: 'IN_THE_FUTURE' as const };
      }

      const { rows } = await client.query<{ id: string }>(
        `UPDATE checkout_claims
            SET claimed_out = $2::timestamptz, answered_at = now(), note = $3,
                updated_at = now()
          WHERE id = $1 AND status = 'pending'
        RETURNING id`,
        [claim.id, body.lastOut, body.note ?? null],
      );
      if (!rows[0]) return { code: 'ALREADY_DECIDED' as const };

      return { code: 'OK' as const, workDate: claim.work_date };
    });

    /*
     * Distinct sentences per refusal, for the reason the late-reason route gives above:
     * an RLS rejection arrives as a bare 42501 that the error handler can only render as
     * "You do not have permission to do that", which tells somebody nothing about which
     * of four different things went wrong.
     */
    if (result.code === 'NOT_ASKED') {
      throw new AppError(
        404,
        'NOT_ASKED',
        'Nobody has asked about that day, so there is nothing to answer.',
      );
    }
    if (result.code === 'ALREADY_DECIDED') {
      throw new AppError(
        409,
        'ALREADY_DECIDED',
        'That day has already been settled. Ask your employer if it still looks wrong.',
      );
    }
    if (result.code === 'BEFORE_CHECK_IN') {
      throw new AppError(
        400,
        'BEFORE_CHECK_IN',
        'That is earlier than your check-in. Check the time and try again.',
      );
    }
    if (result.code === 'IN_THE_FUTURE') {
      throw new AppError(
        400,
        'IN_THE_FUTURE',
        'That time has not happened yet. Check the date as well as the time.',
      );
    }

    // The owner is waiting on this one — it is the answer to a question they asked.
    await push.notifyOwner(tenant.companyId, checkoutClaimAnsweredPush(who.name, result.workDate));

    return { ok: true };
  });
  /**
   * Changing what you said about arriving late — TODAY ONLY.
   *
   * The reason itself is written by the check-in that needed it, so this route is not
   * how one is normally created: it is how somebody fixes the sentence they typed in a
   * hurry at the door, while the day is still running.
   *
   * IT UPSERTS RATHER THAN UPDATES, for the one case where nothing is there to edit: a
   * punch that reached the outbox during an outage and has not drained yet leaves the
   * day with no row at all. `INSERT ... SELECT FROM attendance` takes company_id,
   * user_id and work_date FROM THE ATTENDANCE ROW, so none of the three can be supplied
   * by the caller and pointed somewhere else.
   *
   * THE WINDOW IS THE DATABASE'S, not this handler's. `self_edits` on late_reasons is
   * what refuses yesterday, whatever any route later does with this table. The checks
   * below exist so the person gets a sentence that says which of the two things was
   * wrong — an RLS refusal arrives as a bare 42501, which the error handler can only
   * render as "You do not have permission to do that."
   */
  fastify.put('/me/attendance/:id/late-reason', approved, async (req) => {
    const { tenant, company } = context(req);
    const { id } = req.params as { id: string };
    const body = LateReasonRequest.parse(req.body);
    const today = localDateFor(company.timezone);
    const who = await actor(req);

    const saved = await fastify.withTenant(tenant, async (client) => {
      // Named user_id as well as leaning on RLS — see the note at the top of this file.
      // `self_or_owner` stops narrowing for an owner, and an owner is an employee of
      // their own company, so without this an owner could rewrite a colleague's words.
      const { rows: day } = await client.query<{ work_date: string }>(
        `SELECT work_date::text AS work_date FROM attendance
          WHERE id = $1 AND user_id = $2`,
        [id, tenant.userId],
      );

      const workDate = day[0]?.work_date;
      if (!workDate) return { code: 'NOT_FOUND' as const };
      if (workDate !== today) return { code: 'WINDOW_CLOSED' as const };

      const { rows: previous } = await client.query<{ reason: string }>(
        `SELECT reason FROM late_reasons WHERE attendance_id = $1`,
        [id],
      );

      const { rows } = await client.query<{ reason: string; updated_at: string }>(
        `INSERT INTO late_reasons (company_id, attendance_id, user_id, work_date, reason)
         SELECT a.company_id, a.id, a.user_id, a.work_date, $2
           FROM attendance a
          WHERE a.id = $1
         ON CONFLICT (attendance_id) DO UPDATE
            SET reason = EXCLUDED.reason, updated_at = now()
         RETURNING reason, updated_at`,
        [id, body.reason],
      );

      const row = rows[0];
      if (!row) return { code: 'NOT_FOUND' as const };

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: who.role,
        // Its own action rather than attendance.reason.set: that one is the OWNER
        // writing about somebody's day, and an auditor must be able to tell the two
        // apart without reading the text to guess who wrote it.
        action: 'attendance.late_reason.set',
        entity: 'attendance',
        entityId: id,
        before: { reason: previous[0]?.reason ?? null },
        after: { reason: row.reason, workDate },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return { code: 'OK' as const, reason: row.reason, at: row.updated_at };
    });

    if (saved.code === 'NOT_FOUND') {
      throw new AppError(404, 'NOT_FOUND', 'No such attendance record.');
    }
    if (saved.code === 'WINDOW_CLOSED') {
      throw new AppError(
        403,
        'LATE_REASON_WINDOW_CLOSED',
        'A reason can only be changed on the day it was given. Ask your employer if an ' +
          'earlier day needs correcting.',
      );
    }

    return {
      lateReason: {
        text: saved.reason,
        at: new Date(saved.at).toISOString(),
        editable: true,
      },
    };
  });

  // -------------------------------------------------------------------------
  // §9 Live — the employee REQUESTS leave; the owner RECORDS it.
  // -------------------------------------------------------------------------
  fastify.get('/me/leave', approved, async (req) => {
    const { tenant } = context(req);
    return fastify.withTenant(tenant, async (client) => ({
      requests: await fetchLeaveRequests(client, tenant.userId),
    }));
  });

  fastify.post('/me/leave', approved, async (req, reply) => {
    const { tenant } = context(req);
    const body = LeaveRequestCreate.parse(req.body);

    try {
      const id = await fastify.withTenant(tenant, (client) =>
        createLeaveRequest(client, {
          companyId: tenant.companyId,
          userId: tenant.userId,
          fromDate: body.fromDate,
          toDate: body.toDate,
          leaveType: body.leaveType,
          reason: body.reason,
        }),
      );
      /*
       * AFTER THE COMMIT, AND NOT AWAITED.
       *
       * Until now an owner learned about this from `/owner/requests/count`, which their
       * console polls once a minute while it is open — so a request filed at six in the
       * evening was found the next morning. This is the same fact, delivered to the
       * device rather than left for it to discover.
       *
       * `void` rather than `await`: the row is already committed and the employee is
       * waiting on this response. A push service having a slow minute must cost the
       * notification, never the confirmation that the leave was filed.
       */
      const who = await actor(req);
      void push.notifyOwner(
        tenant.companyId,
        leaveRequestedPush(who.name, body.fromDate, body.toDate),
      );

      return reply.status(201).send({ id, status: 'pending' });
    } catch (err) {
      // 23P01 is the no_overlapping_leave exclusion constraint. The database refuses
      // it under any concurrency, which is what v1's application-level check could
      // not do.
      if ((err as { code?: string }).code === '23P01') {
        throw new AppError(
          409,
          'OVERLAPPING_LEAVE',
          'You already have approved leave covering one of those days.',
        );
      }
      throw err;
    }
  });

  /**
   * -------------------------------------------------------------------------
   * Holidays — the days the office is shut, from the staff side.
   * -------------------------------------------------------------------------
   *
   * READ-ONLY, and readable at all because of migration 0008. 0003 had written
   * `owner_writes … FOR ALL`, which includes SELECT, so holidays were invisible to
   * everybody but the owner — and the damage was not cosmetic: markAbsent read zero
   * rows and marked the whole company absent on every festival. 0008 narrowed it to the
   * writes, which is all it ever meant, and these two routes are what that fix was for.
   *
   * BOTH CONSOLES CALL THESE. `/owner/holidays` carries `recordedDays` and exists to be
   * edited; this is the same table asked a different question — when is the office shut
   * — and the owner's own banner reads it here rather than through the editor, because
   * an owner wants the reminder as much as anybody.
   */
  fastify.get('/me/holidays', approved, async (req) => {
    const { tenant, company } = context(req);
    const { year } = req.query as { year?: string };

    // A year at a time, the unit a calendar is planned in. The company's local year,
    // not the browser's — a device west of the office would open on the wrong one.
    const chosen = /^\d{4}$/.test(year ?? '')
      ? year
      : localDateFor(company.timezone).slice(0, 4);

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query(
        `SELECT id, holiday_date::text AS date, name, holiday_type, is_paid
           FROM holidays
          WHERE holiday_date BETWEEN $1 AND $2
          ORDER BY holiday_date`,
        [`${chosen}-01-01`, `${chosen}-12-31`],
      );

      return {
        year: chosen,
        today: localDateFor(company.timezone),
        holidays: rows.map((row) => ({
          id: row.id,
          date: row.date,
          name: row.name,
          holidayType: row.holiday_type,
          isPaid: row.is_paid,
        })),
      };
    });
  });

  /**
   * -------------------------------------------------------------------------
   * Announcements — the board, from the side that has to read it.
   * -------------------------------------------------------------------------
   *
   * Live ones first, then whatever has expired in the last month — an employee who
   * remembers being told something last week must be able to find it after it comes off
   * the board, and a notice with no history is one nobody can be held to.
   *
   * WHAT IT DOES NOT RETURN is anything addressed to somebody else. That is not a WHERE
   * clause here; it is `visible_to_me` on the table (0018), so a route written later
   * cannot forget it.
   */
  fastify.get('/me/announcements', approved, async (req) => {
    const { tenant, company } = context(req);
    const today = localDateFor(company.timezone);

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query(
        `SELECT a.id, a.title, a.body, a.urgent,
                a.starts_on::text AS starts_on, a.ends_on::text AS ends_on,
                u.name AS written_by, a.updated_at,
                r.read_at
           FROM announcements a
           JOIN users u ON u.id = a.written_by
           -- The caller's own receipt, and only theirs — self_or_owner on the reads
           -- table means this join cannot widen into somebody else's.
           LEFT JOIN announcement_reads r
                  ON r.announcement_id = a.id AND r.user_id = $2
          WHERE a.starts_on <= $1 AND a.ends_on >= $1::date - 30
          ORDER BY (a.ends_on >= $1) DESC, a.starts_on DESC, a.created_at DESC`,
        [today, tenant.userId],
      );

      return {
        today,
        announcements: rows.map((row) => ({
          id: row.id,
          title: row.title,
          body: row.body,
          urgent: row.urgent,
          startsOn: row.starts_on,
          endsOn: row.ends_on,
          writtenBy: row.written_by,
          updatedAt: new Date(row.updated_at).toISOString(),
          expired: row.ends_on < today,
          readAt: row.read_at ? new Date(row.read_at).toISOString() : null,
        })),
      };
    });
  });

  /**
   * "I have read this."
   *
   * IDEMPOTENT, and written by the reader alone. `self_marks` on the table refuses a
   * receipt for anybody but the caller, which is the whole reason the count on the
   * owner's screen is worth printing: the person it persuades cannot write it.
   *
   * A receipt for a notice the caller cannot see inserts nothing — the SELECT it is
   * built from returns no row under `visible_to_me` — so this cannot be used to find
   * out whether a given id exists.
   */
  fastify.post('/me/announcements/:id/read', approved, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };

    const marked = await fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{ read_at: string }>(
        `INSERT INTO announcement_reads (company_id, announcement_id, user_id)
         SELECT a.company_id, a.id, $2 FROM announcements a WHERE a.id = $1
         ON CONFLICT (announcement_id, user_id) DO NOTHING
         RETURNING read_at`,
        [id, tenant.userId],
      );

      if (rows[0]) return rows[0].read_at;

      // DO NOTHING returns no row for a receipt that already existed, which is not the
      // same as one that could not be written. Reading it back tells the two apart.
      const { rows: existing } = await client.query<{ read_at: string }>(
        `SELECT read_at FROM announcement_reads
          WHERE announcement_id = $1 AND user_id = $2`,
        [id, tenant.userId],
      );
      return existing[0]?.read_at ?? null;
    });

    if (!marked) throw new AppError(404, 'NOT_FOUND', 'No such announcement.');

    return { ok: true, readAt: new Date(marked).toISOString() };
  });

  /**
   * THE ONE STRIP ACROSS THE TOP OF BOTH CONSOLES — everything that competes for it,
   * and the decision about which wins, in a single request.
   *
   * WHY THE PRIORITY IS DECIDED HERE. Every banner added to a page devalues the ones
   * already on it: two strips stacked above every screen and people learn to scroll
   * past both, including the one that was working. So the slot holds AT MOST ONE thing,
   * and the ranking is a rule rather than a race between two components — an urgent
   * unread notice outranks a holiday reminder, because a holiday is on the calendar and
   * a burst pipe is not.
   *
   * It also has to be decided where "today" is known. That is `companies.timezone`, and
   * a phone in another zone must not be told the office is shut a day early.
   *
   * HOLIDAYS: TWO DAYS' NOTICE, AND NOT A DAY LONGER. Worth knowing while there is
   * still time to arrange around it; a strip naming one three weeks out is chrome. The
   * window closes at the END of the holiday itself — a banner that vanished at midnight
   * on the morning of the festival would be missing on the one day it describes.
   *
   * ANNOUNCEMENTS: urgent and UNREAD. Once somebody has read it, it belongs on the
   * board, not across the top of every page they open for the rest of the week.
   */
  fastify.get('/me/notices', approved, async (req) => {
    const { tenant, company } = context(req);
    const today = localDateFor(company.timezone);

    return fastify.withTenant(tenant, async (client) => {
      /**
       * THE STRIP AND THE BELL, FROM ONE QUERY — what is waiting for this person.
       *
       * It was two: one for the urgent notice and one for the count. They ran on the
       * hottest read in the app — every console page fetches this, and both shells poll
       * it every minute — and, worse, THEY DISAGREED. The strip's query leaned on RLS
       * for "is this mine to see", and `visible_to_me` grants an owner EVERY notice in
       * the company, so an owner got the banner for a notice addressed to three named
       * people, and for notices they had written themselves, while their bell counted
       * neither. One query cannot drift from itself.
       *
       * `count(*) OVER ()` with `LIMIT 1` is what makes it one: window functions are
       * computed over the whole result set BEFORE the limit applies, so this returns
       * the top row and the true total of everything behind it.
       *
       * `ORDER BY urgent DESC` puts the strip's candidate first; if the first row is
       * not urgent then nothing is, and the strip falls through to the holidays.
       *
       * THE AUDIENCE CLAUSE IS FOR THE OWNER and is not redundant with RLS, which shows
       * them everything. `written_by <> $2` is the same shape of rule: a bell that
       * pesters somebody to read their own words is one they will silence.
       */
      const { rows: waiting } = await client.query<{
        id: string;
        title: string;
        body: string;
        urgent: boolean;
        written_by: string;
        unread_total: string;
      }>(
        `SELECT a.id, a.title, a.body, a.urgent, u.name AS written_by,
                count(*) OVER () AS unread_total
           FROM announcements a
           JOIN users u ON u.id = a.written_by
           LEFT JOIN announcement_reads r
                  ON r.announcement_id = a.id AND r.user_id = $2
          WHERE a.starts_on <= $1 AND a.ends_on >= $1
            AND r.read_at IS NULL
            AND a.written_by <> $2
            AND (a.audience = 'everyone'
                 OR EXISTS (SELECT 1 FROM announcement_recipients ar
                             WHERE ar.announcement_id = a.id AND ar.user_id = $2))
          ORDER BY a.urgent DESC, a.starts_on DESC, a.created_at DESC
          LIMIT 1`,
        [today, tenant.userId],
      );

      const { rows: holidays } = await client.query(
        `SELECT id, holiday_date::text AS date, name, is_paid,
                -- Whole days between today and the holiday: 0 today, 1 tomorrow. Done
                -- in SQL because it is date subtraction, which JavaScript cannot do
                -- without inventing an instant and a zone to put it in.
                (holiday_date - $1::date) AS days_away
           FROM holidays
          WHERE holiday_date BETWEEN $1::date AND $1::date + 2
          ORDER BY holiday_date`,
        [today],
      );

      /**
       * "WHAT TIME DID YOU LEAVE?" — THE IN-APP HALF OF THE QUESTION.
       *
       * The ask already sends a push, and a push is the wrong thing to rely on alone:
       * it reaches a device that granted notification permission, is installed on iOS,
       * and had signal. None of those is true of everybody, and the one person who has to
       * answer this is whoever's day it is.
       *
       * So it also lands here, on the strip that sits above every page in the console.
       * The push is the nudge; this is the thing that cannot be missed.
       *
       * The RLS on checkout_claims does the scoping — `self_or_owner` means an employee
       * sees their own — but `user_id = $1` is named anyway for the reason given at the
       * top of this file: an owner is an employee of their own company, and
       * `app_sees_all_users()` stops that policy narrowing for them.
       */
      const { rows: asked } = await client.query<{
        attendance_id: string;
        work_date: string;
        first_in: string | null;
      }>(
        `SELECT c.attendance_id, c.work_date::text AS work_date, a.first_in
           FROM checkout_claims c
           JOIN attendance a ON a.id = c.attendance_id
          WHERE c.user_id = $1 AND c.status = 'pending' AND c.claimed_out IS NULL
          ORDER BY c.work_date DESC
          LIMIT 1`,
        [tenant.userId],
      );

      /**
       * AND THE OTHER DIRECTION: somebody has answered, and the owner has to decide.
       *
       * A count rather than the rows, because the place to act on them is the Attendance
       * screen's queue — this only has to say that there is something there. Owners only:
       * an employee has nobody to decide about.
       */
      let answeredForOwner = 0;
      /**
       * UNREAD ALERTS — the stored notifications of 0032, counted for the bell.
       *
       * IN THE SAME STATEMENT as the count above rather than a query of its own, because
       * this is the hottest read in the app and an owner is the only person either
       * number exists for. Two scalar subqueries, one round trip; the second is answered
       * from `notifications_unread`, a partial index holding a handful of rows.
       *
       * `user_id = $1` is named although `recipient_or_sender` already narrows to it —
       * the same habit as the rest of this file, and the predicate the index is built on.
       */
      let alertsForOwner = 0;
      if (tenant.role === 'owner') {
        const { rows: answers } = await client.query<{ count: string; alerts: string }>(
          `SELECT (SELECT count(*) FROM checkout_claims
                    WHERE status = 'pending' AND claimed_out IS NOT NULL)::text AS count,
                  (SELECT count(*) FROM notifications
                    WHERE user_id = $1 AND read_at IS NULL)::text AS alerts`,
          [tenant.userId],
        );
        answeredForOwner = Number(answers[0]?.count ?? 0);
        alertsForOwner = Number(answers[0]?.alerts ?? 0);
      }

      /*
       * The top row is the strip's candidate ONLY IF IT IS URGENT. The ordering puts
       * urgent first, so a non-urgent row here means there is nothing urgent waiting —
       * those belong on the board, not across the top of every page for a week.
       */
      const top = waiting[0];
      const notice = top?.urgent ? top : undefined;

      return {
        today,
        timezone: company.timezone,
        /**
         * What the bell in the navigation shows. 0 draws no badge at all.
         *
         * Alerts ARE folded in, unlike `checkoutAsk` below, and for the mirror image of
         * the reason given there: the bell opens Notifications, and Notifications is
         * exactly where an alert is read. A badge has to lead to the thing it counts.
         */
        unread: Number(top?.unread_total ?? 0) + alertsForOwner,
        /*
         * Non-null when the strip belongs to a notice. The client does not choose
         * between the two fields — it renders `announcement` if it is there and the
         * holidays otherwise — so the ranking cannot drift between the two consoles.
         */
        announcement: notice
          ? {
              id: notice.id,
              title: notice.title,
              body: notice.body,
              writtenBy: notice.written_by,
            }
          : null,
        holidays: holidays.map((row) => ({
          id: row.id,
          date: row.date,
          name: row.name,
          isPaid: row.is_paid,
          daysAway: Number(row.days_away),
        })),
        /**
         * A question addressed to THIS PERSON, outranking everything else on the strip.
         *
         * Deliberately NOT folded into `unread`: that number is the bell, the bell opens
         * Notices, and this is answered on Attendance. A badge that leads somewhere the
         * thing it counts is not is worse than no badge.
         */
        checkoutAsk: asked[0]
          ? {
              attendanceId: asked[0].attendance_id,
              workDate: asked[0].work_date,
              firstIn: asked[0].first_in ? new Date(asked[0].first_in).toISOString() : null,
            }
          : null,
        /** Answers waiting on the owner's decision. 0 for everybody else. */
        checkoutAnswers: answeredForOwner,
      };
    });
  });

  /**
   * STORED NOTIFICATIONS — the things the system noticed and told this person about.
   *
   * Different in kind from the announcements above, which is why it is its own route:
   * an announcement is something a PERSON wrote for the company, and one of these is
   * something the SERVER worked out for one recipient. Today the only kinds are the two
   * shared-device alerts of 0032, and the only recipient is the owner — but the table is
   * per-recipient and so is this, so it reads "my notifications" for whoever asks.
   *
   * Unread first, then newest. Fifty is far more than the screen shows without
   * scrolling, and an alert is at most one row per phone per day.
   *
   * THE COMPANY'S TIMEZONE TRAVELS WITH IT. The rows carry punch times as instants, and
   * a screen formatting them in the browser's zone would show an owner travelling
   * abroad that their staff checked in at three in the morning.
   */
  fastify.get('/me/notifications', approved, async (req) => {
    const { tenant, company } = context(req);

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query(
        `SELECT id, kind, title, body, url, data, read_at, created_at, updated_at
           FROM notifications
          WHERE user_id = $1
          ORDER BY (read_at IS NULL) DESC, updated_at DESC
          LIMIT 50`,
        [tenant.userId],
      );

      return {
        timezone: company.timezone,
        notifications: rows.map((row) => ({
          id: row.id as string,
          kind: row.kind as string,
          title: row.title as string,
          body: row.body as string,
          url: row.url as string,
          data: row.data as unknown,
          readAt: row.read_at ? new Date(row.read_at).toISOString() : null,
          createdAt: new Date(row.created_at).toISOString(),
          updatedAt: new Date(row.updated_at).toISOString(),
        })),
      };
    });
  });

  /**
   * "I have seen this." One notification, or — with no id — all of them.
   *
   * IDEMPOTENT: COALESCE keeps the first time it was read, so pressing the button twice
   * (or two tabs pressing it once each) does not move the timestamp.
   *
   * Reading an alert does NOT clear the flags behind it. `suspicious_punches` is the
   * record that the punches were questionable; this only records that the owner has been
   * told, which is a different fact and the only one this button is entitled to change.
   */
  fastify.post('/me/notifications/read', approved, async (req) => {
    const { tenant } = context(req);

    const marked = await fastify.withTenant(tenant, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE notifications SET read_at = now()
          WHERE user_id = $1 AND read_at IS NULL`,
        [tenant.userId],
      );
      return rowCount ?? 0;
    });

    return { ok: true, marked };
  });

  fastify.post('/me/notifications/:id/read', approved, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    // Checked as a uuid first: a malformed segment would otherwise reach the driver as
    // 22P02, which the error handler can only render as a 500. A wrong id is a 404.
    if (!Uuid.safeParse(id).success) {
      throw new AppError(404, 'NOT_FOUND', 'No such notification.');
    }

    const readAt = await fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{ read_at: string }>(
        `UPDATE notifications SET read_at = COALESCE(read_at, now())
          WHERE id = $1 AND user_id = $2
          RETURNING read_at`,
        [id, tenant.userId],
      );
      return rows[0]?.read_at ?? null;
    });

    // Somebody else's notification is invisible under `recipient_or_sender`, so it
    // answers exactly like one that does not exist — this cannot be used to probe ids.
    if (!readAt) throw new AppError(404, 'NOT_FOUND', 'No such notification.');

    return { ok: true, readAt: new Date(readAt).toISOString() };
  });

  // -------------------------------------------------------------------------
  // §9 Rules — read-only. "Exists to make disputes rarer."
  // -------------------------------------------------------------------------
  fastify.get('/me/rules', approved, async (req) => {
    const { tenant, company } = context(req);
    const companyRules = await fastify.withTenant(tenant, (client) =>
      loadRules(client, rulesCache, tenant.companyId, company.timezone),
    );
    if (!companyRules) {
      throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');
    }
    /*
     * THEIRS, NOT THE COMPANY'S (0039). This screen exists so nothing about how a person
     * is judged is a surprise, and since groups can differ the only honest answer is the
     * one resolved for this account. `customised` names the cards that came from a group,
     * so the screen can say so rather than leave them to compare notes with a colleague.
     */
    const rules = rulesForUser(companyRules, tenant.userId);

    // Deliberately a SUBSET. The employee-facing view answers "what am I judged by",
    // so it carries the cutoffs and the fence — and not emp_id_next or the company
    // defaults, which are the owner's operational settings.
    return {
      weekOffDays: rules.weekOffDays,
      workdayStart: rules.workdayStart,
      halfDayAfter: rules.halfDayAfter,
      absentAfter: rules.absentAfter,
      minFullDayMinutes: rules.minFullDayMinutes,
      /**
       * The floor underneath a full day: work less than this and the day counts for
       * nothing at all. It was omitted here while `minFullDayMinutes` was sent, so the
       * one threshold an employee can cross by leaving early was the one their Rules
       * screen could not show them — on a screen whose whole purpose is that nothing
       * about how they are judged is a surprise.
       */
      minHalfDayMinutes: rules.minHalfDayMinutes,
      // For the Vision app with no signal: until when a check-out still ends last night's shift.
      nightCutoff: rules.nightCutoff,
      geofence: {
        label: rules.geofence.label,
        lat: rules.geofence.lat,
        lng: rules.geofence.lng,
        radiusM: rules.geofence.radiusM,
        strict: rules.geofence.strict,
      },
      // The Live page needs this to decide whether to load the face models at all.
      requireFacePunch: rules.requireFacePunch,
      // And whether the fence applies, and whether the gate records them (0040) — the
      // Live page swaps its punch button for a status card on the latter.
      requireLocationPunch: rules.requireLocationPunch,
      requireQrPunch: rules.requireQrPunch,
      // 0044 — with Card scan, whether their own Check In stays on the Live page too.
      phoneWithCard: rules.phoneWithCard,
      /*
       * 0046 — for the Vision app: whether office Wi-Fi counts, and the NAMES to look for,
       * so it knows when opening on Wi-Fi should check in by itself. Never the access
       * point addresses: those are what the server trusts, and the app has no use for
       * them. Whether the network is really the office's is decided on the punch.
       */
      wifiPunch: rules.wifiPunch,
      officeWifiNames: rules.wifiPunch ? rules.officeWifi.networks.map((n) => n.ssid) : [],
      checkoutLocation: rules.checkoutLocation,
      lateReasonRequired: rules.lateReasonRequired,
      // For the app's own "Forgot to check out?", at the same moment the server's nudge
      // would come: a full day plus this grace after the check-in. 0 means none.
      checkoutReminderMinutes: rules.checkoutReminderMinutes,
      paidLeavePerMonth: rules.paidLeavePerMonth,
      defaultPfPercent: rules.defaultPfPercent,
      defaultAllowance: rules.defaultAllowance,
      timezone: rules.timezone,
      customised: rules.customised,
    };
  });

  /**
   * §9 Salary — the worked breakdown for any range, plus what it comes to.
   *
   * Live, not frozen: this shows the month AS IT STANDS, which is the question
   * somebody has mid-month. /me/payroll remains the record of what was actually paid
   * once a month is snapshotted, and the two agree because both go through
   * computePayroll rather than reimplementing the arithmetic.
   */
  fastify.get('/me/salary', approved, async (req) => {
    const { tenant, company } = context(req);
    const today = localDateFor(company.timezone);
    const { from, to } = resolveSalaryRange(req.query as Record<string, string | undefined>, today);

    return fastify.withTenant(tenant, async (client) => {
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');
      const personal = rulesForUser(rules, tenant.userId);

      const salary = await computeSalary(client, {
        userId: tenant.userId,
        from,
        to,
        weekOffDays: personal.weekOffDays,
        paidLeavePerMonth: personal.paidLeavePerMonth,
        today,
        byDay: true,
      });

      const { rows } = await client.query<{
        name: string;
        employee_code: string | null;
        department: string | null;
        joining_date: string | null;
      }>(
        `SELECT name, employee_code, department, joining_date::text AS joining_date
           FROM users WHERE id = $1`,
        [tenant.userId],
      );

      return {
        employee: {
          id: tenant.userId,
          name: rows[0]?.name ?? '',
          employeeCode: rows[0]?.employee_code ?? null,
          department: rows[0]?.department ?? null,
          joiningDate: rows[0]?.joining_date ?? null,
        },
        company: {
          name: company.name,
          companyCode: company.companyCode,
          timezone: company.timezone,
          logoUrl: await signCompanyLogo(req, company.logoKey),
          address: await fetchCompanyAddress(client, company.id),
        },
        // The company's own today, for the month picker's ceiling — see the owner's route.
        today: localDateFor(company.timezone),
        ...salary,
      };
    });
  });

  /** Payable for a period, computed with the same engine the payslip uses. */
  fastify.get('/me/payroll', approved, async (req) => {
    const { tenant, company } = context(req);
    const query = req.query as Record<string, string | undefined>;
    const period = query.period ?? localDateFor(company.timezone).slice(0, 7);

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query(
        `SELECT period, present_days, half_days, absent_days, leave_days,
                gross_earned, pf_amount, allowance, payable, warning_flags
           FROM payroll_snapshots WHERE user_id = $2 AND period = $1`,
        [period, tenant.userId],
      );

      const snapshot = rows[0];
      return {
        period,
        // Reports read the snapshot, never a recomputation — a frozen month is what
        // was actually paid.
        frozen: Boolean(snapshot),
        payable: snapshot ? (snapshot.payable as string | null) : null,
        breakdown: snapshot
          ? {
              presentDays: Number(snapshot.present_days),
              halfDays: Number(snapshot.half_days),
              absentDays: Number(snapshot.absent_days),
              leaveDays: Number(snapshot.leave_days),
              grossEarned: String(snapshot.gross_earned),
              pfAmount: String(snapshot.pf_amount),
              allowance: String(snapshot.allowance),
              warningFlags: snapshot.warning_flags as string[],
            }
          : null,
      };
    });
  });
}

/** Kept for the dashboard's money formatting contract. */
export const MONEY_ZERO = new Decimal(0).toFixed(2);

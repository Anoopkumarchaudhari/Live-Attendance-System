import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { PunchRequest, UploadUrlRequest, phonePunchAllowed } from '@liveattendance/shared';

import { AppError } from '../plugins/errorHandler.plugin.js';
import { byUser } from '../plugins/rateLimit.plugin.js';
import { localDateFor } from '../services/company.service.js';
import { geofenceMessage, verifyPunch } from '../services/geo.service.js';
import { localMinutes, parseHhMm, toRulesSnapshot } from '../services/attendance.service.js';
import {
  invalidateRules,
  loadRules,
  rulesForUser,
  staleRules,
  type RulesCache,
} from '../services/rules.service.js';
import { judgeWifi, recordSighting } from '../services/officeWifi.service.js';
import type { CacheBus } from '../services/cacheBus.js';
import {
  PhotoKeyError,
  assertKeyBelongsToCompany,
  type Storage,
} from '../services/storage.service.js';
import type { WriteRouter } from '../offline/writeRouter.js';
import type { PunchRecordPayload } from '../offline/intents.js';
import type { Env } from '../env.js';
import type { Devices } from '../services/device.service.js';
import {
  LIVENESS_FLOOR,
  descriptorHash,
  fetchEnrolledFace,
  seenDescriptorBefore,
  verifyAgainstOwnFace,
} from '../services/face.service.js';

interface Options {
  writeRouter: WriteRouter;
  rulesCache: RulesCache;
  storage: Storage;
  env: Env;
  /** Which browser a punch came from — see device.service.ts and migration 0032. */
  devices: Devices;
  /** To tell the other API instances when an office access point becomes trusted (0046). */
  cacheBus?: CacheBus;
}

export async function attendanceRoutes(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { writeRouter, rulesCache, storage, env, devices, cacheBus } = opts;

  /**
   * PER USER, never per IP (§11, §12.2).
   *
   * A factory has its whole workforce behind one NAT, so an IP-keyed limit throttles
   * the eleventh person to arrive at 09:00 and everyone after them — during the only
   * fifteen minutes of the day this endpoint has to work.
   */
  const PUNCH_LIMIT = byUser(10, 60_000);

  /**
   * '09:15' → '9:15 AM'.
   *
   * Rule times are stored and sent as 24-hour, and every time this product SHOWS a
   * person is 12-hour — the console has a formatter for exactly this, and the reason
   * given there applies here: staff read "after 16:15" as a quarter past four in the
   * morning, or stop reading. This message goes straight onto a phone, so it gets the
   * same treatment. The raw value still travels in `details` for the client.
   */
  function asClockTime(hhmm: string): string {
    const parts = /^(\d{1,2}):(\d{2})/.exec(hhmm);
    if (!parts) return hhmm;
    const hour = Number(parts[1]);
    if (!Number.isFinite(hour) || hour > 23) return hhmm;
    // Midnight and noon both land on 0 under a naive `hour % 12`, and "0:00 AM" is not
    // a time anybody writes.
    return `${hour % 12 === 0 ? 12 : hour % 12}:${parts[2]} ${hour < 12 ? 'AM' : 'PM'}`;
  }

  function requireContext(req: FastifyRequest) {
    const tenant = req.tenant;
    const company = req.company;
    if (!tenant || !company) {
      throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
    }
    return { tenant, company };
  }

  // -------------------------------------------------------------------------
  // Step 1 of the photo pipeline (§6.6): a presigned URL, ~200 bytes.
  //
  // The 80 KB image then goes DIRECTLY to R2. Image bytes never traverse this
  // server — invariant 9, and the reason 2,000 punches is a trivial load rather
  // than 160 MB of buffers.
  // -------------------------------------------------------------------------
  fastify.post(
    '/attendance/upload-url',
    { preHandler: fastify.requireApproved, config: { rateLimit: PUNCH_LIMIT } },
    async (req) => {
      const { tenant, company } = requireContext(req);
      const body = UploadUrlRequest.parse(req.body);

      /*
       * A LOGO URL IS OWNER-ONLY, checked here rather than only where it is claimed.
       *
       * Pointing the company at a logo is already behind requireOwner, so an employee
       * minting one of these could never make it appear anywhere. But they could write
       * objects into the company's `logos/` prefix all day — storage nobody is looking
       * at, under a prefix deliberately exempt from the daily purge. The action has no
       * legitimate non-owner use, so it is refused at the point it is requested.
       *
       * A LETTER IMAGE IS THE SAME CASE, for the same reason: the signature and the stamp
       * are set from the owner's letter screens and from nowhere else.
       */
      if ((body.purpose === 'logo' || body.purpose === 'letter') && tenant.role !== 'owner') {
        throw new AppError(
          403,
          'OWNER_ONLY',
          body.purpose === 'logo'
            ? 'Only the owner can change the company logo.'
            : 'Only the owner can change the signature and stamp on letters.',
        );
      }

      try {
        // The SERVER generates the key. A client-chosen path could write into another
        // company's prefix, which is the whole reason keys are tenant-prefixed.
        const issued = await storage.createUploadUrl({
          companyId: tenant.companyId,
          userId: tenant.userId,
          workDate: localDateFor(company.timezone),
          contentLength: body.contentLength,
          purpose: body.purpose,
        });

        return {
          url: issued.url,
          photoKey: issued.photoKey,
          expiresAt: issued.expiresAt,
          // Client-side compression is mandatory, not an optimisation: a raw phone
          // photo is 3–5 MB, roughly 50× the budget, and photos are the only thing
          // that can fill the disk (§11 capacity).
          maxDimension: env.PHOTO_MAX_DIMENSION,
          jpegQuality: env.PHOTO_JPEG_QUALITY,
        };
      } catch (err) {
        if (err instanceof PhotoKeyError) {
          throw new AppError(400, 'PHOTO_TOO_LARGE', err.message);
        }
        throw err;
      }
    },
  );

  // -------------------------------------------------------------------------
  // Step 3: the punch itself, ~400 bytes.
  // -------------------------------------------------------------------------
  async function handlePunch(req: FastifyRequest, reply: FastifyReply, punchType: 'in' | 'out') {
    const { tenant, company } = requireContext(req);
    const body = PunchRequest.parse(req.body);

    const punchedAt = new Date(body.punchedAt);
    const skewMs = Math.abs(Date.now() - punchedAt.getTime());
    if (Number.isNaN(punchedAt.getTime()) || skewMs > 24 * 60 * 60 * 1000) {
      throw new AppError(
        400,
        'CLOCK_SKEW',
        'Your device clock looks wrong. Correct the time on your phone and try again.',
      );
    }

    // §6.4: the company's LOCAL date. A punch at 00:30 IST belongs to that IST date,
    // not the previous UTC one.
    const workDate = localDateFor(company.timezone, punchedAt);

    /**
     * Rules come from an LRU keyed by company_id (§6.7) — never a module singleton,
     * which would judge this company by whichever company was loaded last and
     * produce wrong salaries discovered a month later.
     *
     * Read through withTenant so RLS scopes it, and cached so the 09:00 spike does
     * not become one rules query per punch.
     */
    let companyRules;
    try {
      companyRules = await fastify.withTenant(tenant, (client) =>
        loadRules(client, rulesCache, tenant.companyId, company.timezone),
      );
    } catch (err) {
      // withTenant calls pool.connect() first, so a database outage fails here rather
      // than inside loadRules. Falling back keeps the offline outbox reachable — a
      // punch that 500s on the way to being queued is a punch lost, which is exactly
      // what invariant 3 forbids.
      companyRules = staleRules(rulesCache, tenant.companyId);
      if (!companyRules) throw err;
      req.log.warn({ err }, 'serving cached attendance rules; database unreachable');
    }

    if (!companyRules) {
      throw new AppError(
        500,
        'RULES_MISSING',
        'This company has no attendance rules configured. Ask the owner to open the Rules page.',
      );
    }

    /*
     * THIS PERSON'S RULES (0039): the company default with their own group's variants
     * laid over it. Resolved in memory from the cached entry — stale or fresh — so a
     * per-person cutoff, fence or face check adds nothing to the punch path's cost and
     * nothing that an outage can take away. Everything below, including the snapshot
     * frozen onto the day, is theirs rather than the company's.
     */
    const rules = rulesForUser(companyRules, tenant.userId);

    /*
     * CARD SCAN ONLY MEANS THE GATE RECORDS IT, NOT THE PHONE (0040). The person's own
     * Check In button is gone from their screen; this is what makes that a rule rather
     * than a hidden control. Decided from the cached rules, so it holds during an
     * outage exactly as the rest of the punch path does.
     *
     * "Card or phone" (0044) lets this punch through, and everything below — the face
     * check, the fence — judges it exactly as it judges any phone punch.
     */
    if (!phonePunchAllowed(rules)) {
      throw new AppError(
        403,
        'SCAN_ONLY',
        'Your attendance is recorded by scanning your ID card at the gate, so there is ' +
          'nothing to press here. Show your card to whoever is scanning.',
      );
    }

    // §6.3 — verify BEFORE recording, and always report the measured distance. This
    // comes first because an unreadable fix or a punch outside a strict fence makes
    // the attempt unusable regardless of what the rest of the day looks like.
    /*
     * THE FENCE ONLY WHEN LOCATION IS TICKED (0040). With it off the coordinates are
     * still recorded — an owner reading a disputed day can still see where the phone
     * was — but nothing is refused or flagged on them.
     */
    /*
     * CHECK-OUT WITHOUT THE FENCE, when the owner says so (0046 `checkout_location`):
     * somebody who walked out of the gate and then remembered still gets their check-out.
     * The position is still recorded, as with Location off.
     */
    const fenceApplies =
      rules.requireLocationPunch && (punchType === 'in' || rules.checkoutLocation);
    const gps = fenceApplies
      ? verifyPunch(body.coords, rules.geofence)
      : verifyPunch(body.coords, { ...rules.geofence, lat: null, lng: null });

    /*
     * OFFICE WI-FI (0046). Only from the Vision app, and only when the owner turned it on.
     * A trusted access point of an office name is a better "you are here" than an indoor
     * GPS fix, so it answers the fence: a weak fix or a position outside the area does
     * not refuse or flag the punch. The position is still recorded beside it. Judged from
     * the cached rules, so it holds offline like the fence does.
     *
     * Anything short of trusted proves nothing and the punch is judged by GPS alone.
     */
    const wifi =
      rules.wifiPunch && body.wifi ? judgeWifi(rules.officeWifi, body.wifi) : null;
    const verdict =
      wifi?.kind === 'trusted' && fenceApplies
        ? {
            ok: true as const,
            flagged: false,
            distance: gps.distance,
            accuracy: gps.accuracy,
            radius: gps.radius,
          }
        : gps;
    if (!verdict.ok) {
      throw new AppError(422, verdict.code, geofenceMessage(verdict), {
        distance: verdict.distance === null ? null : Math.round(verdict.distance),
        accuracy: Math.round(verdict.accuracy),
        radius: verdict.radius,
      });
    }

    /**
     * A LATE ARRIVAL SAYS WHY, AND SAYS IT NOW.
     *
     * Arriving after the half-day cutoff costs the person half a day's pay. The one
     * moment somebody can explain that accurately is this one — the app puts a box in
     * front of them before the check-in goes through, and this is what makes that box a
     * rule rather than a suggestion a modified client can skip.
     *
     * THE CUTOFF, NOT THE STATUS. `deriveDayStatus` reads the same comparison to decide
     * half_day, and anything later than `absentAfter` derives to `absent` instead — but
     * a day so late it does not count at all is the day MOST worth an explanation, so
     * the gate is the one cutoff rather than the resulting status.
     *
     * IT RUNS OFFLINE, which is why it can be a refusal at all. Everything it consults
     * is already here: the punch time from the request, the cutoff and the zone from the
     * rules the punch is about to be judged by — cached ones during an outage, which are
     * the same ones the derivation will use. No read is added to the punch path, so this
     * cannot become a way for a database outage to stop people clocking in (invariant 3).
     *
     * Placed BEFORE the face machinery deliberately. A stale client that did not know to
     * ask should be told before somebody holds still for a camera, not after.
     */
    let lateReason: string | null = null;
    if (punchType === 'in') {
      const arrivalMinutes = localMinutes(punchedAt, rules.timezone);
      const cutoff = parseHhMm(rules.halfDayAfter);

      if (arrivalMinutes > cutoff) {
        if (!body.lateReason) {
          throw new AppError(
            428,
            'LATE_REASON_REQUIRED',
            `Checking in after ${asClockTime(rules.halfDayAfter)} counts as a half day, ` +
              'so it needs a reason. Open the app and check in again — it will ask you ' +
              'for one.',
            {
              halfDayAfter: rules.halfDayAfter,
              lateByMinutes: arrivalMinutes - cutoff,
            },
          );
        }
        lateReason = body.lateReason;
      }
      /*
       * A REASON ON A PUNCTUAL PUNCH IS DISCARDED, not stored. It can only arrive from
       * a client whose cutoff is older than the company's, and recording it would make
       * the day say somebody explained a lateness that never happened — a sentence
       * nobody can account for later, attached to a row that needed no accounting.
       */
    }

    // The client returns the key it was issued. Verifying the prefix is what stops
    // it presenting a key from another company's photos — the presigned URL limits
    // what a client can WRITE, this limits what it can CLAIM.
    if (body.photoKey) {
      try {
        assertKeyBelongsToCompany(body.photoKey, tenant.companyId, 'punch');
      } catch (err) {
        if (err instanceof PhotoKeyError) {
          throw new AppError(403, 'PHOTO_KEY_REJECTED', err.message);
        }
        throw err;
      }
    }

    /**
     * ONE CHECK-IN AND ONE CHECK-OUT PER DAY — enforced by DERIVATION, not by refusing
     * the request here. This is deliberate, and it was tried the other way first.
     *
     * `deriveDayStatus` already takes ins[0] and outs[last], so a day has exactly one
     * arrival and one departure however many punches arrive. The recorded day is
     * therefore already the rule; the punch log underneath it stays an append-only
     * record of what physically happened, which is what an owner needs when somebody
     * disputes a day.
     *
     * A 409 at this route cannot be made consistent with the rest of the system:
     *
     *   - It cannot run offline at all. pool.connect() throws while PostgreSQL is down,
     *     and invariant 3 says the punch must still reach the outbox — so the rule
     *     would apply online and silently not apply offline, for the same tap.
     *   - It races its own writes. A check-in sits in the outbox until it drains, so a
     *     check-out moments later reads no first_in and would be refused as
     *     NOT_CHECKED_IN — rejecting a legitimate punch because of replication lag the
     *     user cannot see. That failure is worse than the duplicate it prevents.
     *
     * The rule the user experiences lives in the client state machine (`enabledAction`
     * offers exactly one action, and nothing after check-out), and the rule the data
     * obeys lives in derivation. Both hold offline.
     */

    /**
     * IS THIS ACTUALLY THE ACCOUNT HOLDER?
     *
     * The check that makes a shared password insufficient, and the reason this block
     * exists at all. Everything else about a punch — the session, the geofence, the
     * clock — is satisfied by whoever is holding the phone. Only this asks whether
     * that person is the employee whose attendance is about to be marked.
     *
     * THREE THINGS CHANGED HERE, and each was a way through:
     *
     *   1. It no longer depends on the owner having switched a rule on. Once somebody
     *      has a face on file, punching without one is refused — a protection that can
     *      be turned off by a setting nobody visited is not a protection.
     *   2. It compares against the SIGNED-IN USER'S OWN template, not the roster. The
     *      old code searched everybody and recorded attendance for whoever won, so a
     *      colleague's face on your device marked THEM present and left the account
     *      holder's day untouched. On a personal device that is the wrong question.
     *   3. The comparison happens HERE, not in the browser. The device's own score is
     *      a claim from software the employee can edit; this one is measured by code
     *      they cannot, against data they cannot read.
     *
     * The punch is always recorded for `tenant.userId`. It is never reassigned.
     */
    let faceVerified: boolean | null = null;
    let faceSimilarity: number | null = null;
    let subjectName: string | null = null;
    let faceDescriptorHash: string | null = null;

    /*
     * INVARIANT 3 LIVES HERE. The template is in PostgreSQL, and a punch has to be
     * recordable while PostgreSQL is unreachable. So a lookup failure is not a
     * refusal — it is recorded as unverified, which `face_verified = false` says out
     * loud so an owner can find those punches later. Refusing instead would mean an
     * outage stops everybody being able to clock in, which is the failure this whole
     * system is built to avoid.
     */
    /*
     * ONE TRANSACTION FOR BOTH DATABASE QUESTIONS THE FACE CHECK ASKS.
     *
     * The template and the replay history are read together, in a single withTenant.
     * They were two, and two means two pool checkouts, two BEGIN/COMMIT pairs and two
     * round trips on the one endpoint whose entire workload arrives inside a
     * fifteen-minute window at 09:00. Nothing needs them apart: both are reads, both
     * are scoped to the same user, and both fail the same way — unreadable means
     * "record it unverified" rather than "refuse".
     *
     * The hash is computed BEFORE the transaction because it is pure arithmetic over
     * the request body, and doing it inside would hold a connection open for it.
     */
    if (body.face?.descriptor) faceDescriptorHash = descriptorHash(body.face.descriptor);

    /**
     * WHICH MODE IS THIS COMPANY IN?
     *
     * 'location' (require_face_punch = false) means the owner has said a punch is one
     * tap plus the geofence. Everything below — the template read, the comparison, the
     * replay lookup, the mandatory check-in photograph — belongs to 'face' mode and is
     * skipped wholesale.
     *
     * WHAT THAT CONCEDES, since 0013 argued the opposite and this reverses it: in
     * 'location' mode the session is the whole of the identity, so a shared password is
     * enough to be marked present from inside the fence. That is now the owner's call
     * rather than the system's. What does NOT change is the honesty of the record —
     * `face_verified` stays NULL on these punches, so "no face was involved" and "the
     * server checked and it matched" remain two different, distinguishable things.
     *
     * A face that arrives anyway is still checked. A client in 'location' mode has no
     * reason to send one, so if one turns up it is either a stale build or somebody
     * probing — and quietly discarding it would record an unexamined embedding beside a
     * punch as though it had passed something.
     */
    const faceRequired = rules.requireFacePunch;
    const faceOffered = Boolean(body.face?.descriptor);

    let enrolled: Awaited<ReturnType<typeof fetchEnrolledFace>> = null;
    let replayedInPostgres = false;
    let templateReadable = true;

    /*
     * SKIPPED ENTIRELY in 'location' mode with no face on the request — and this is the
     * performance half of the change, not a detail. It removes a pool checkout, a
     * BEGIN/COMMIT and two round trips from the ONE endpoint whose whole daily workload
     * lands inside the fifteen minutes either side of 09:00. For a location-only
     * company the punch path now touches PostgreSQL exactly once, in the outbox drain.
     */
    if (faceRequired || faceOffered) {
      try {
        const found = await fastify.withTenant(tenant, async (client) => ({
          face: await fetchEnrolledFace(client, tenant.userId),
          replayed: faceDescriptorHash
            ? await seenDescriptorBefore(client, tenant.userId, faceDescriptorHash)
            : false,
        }));
        enrolled = found.face;
        replayedInPostgres = found.replayed;
      } catch (err) {
        templateReadable = false;
        req.log.warn({ err }, 'could not read the enrolled face; recording unverified');
      }
    }

    if (templateReadable && enrolled) {
      subjectName = enrolled.name;

      /*
       * Cannot be defeated by sending less. A client that omits the face when one is
       * enrolled is refused rather than quietly treated as having no face.
       *
       * STILL UNCONDITIONAL, and it has to be — this is also what narrows `body.face`
       * for the whole comparison below. It no longer catches location-only punches
       * because it can no longer see them: reaching here at all means the template was
       * read, and the template is only read when the rule is on or a face was sent. So
       * arriving here without a descriptor means a face WAS asked for and withheld,
       * which is exactly the case this refuses.
       */
      if (!body.face?.descriptor) {
        throw new AppError(
          428,
          'FACE_CHECK_REQUIRED',
          'Attendance is confirmed with your face. Open the app and let it scan you — ' +
            'the photo on your profile is what it checks against.',
        );
      }

      /*
       * THE SCORES THE DEVICE CLAIMS MUST AT LEAST CLEAR ITS OWN BAR.
       *
       * Liveness and anti-spoof are measured in the browser — the server never sees the
       * video and cannot recompute them — so this does not detect a lie. It closes a
       * narrower gap: the scanner refuses to submit a frame below these thresholds, and
       * the server used to accept whatever arrived. A punch claiming a liveness of 0.1
       * did not come from this app, and recording it as though the check had passed is
       * the one outcome that is definitely wrong.
       */
      if (body.face.liveness < LIVENESS_FLOOR || body.face.antispoof < LIVENESS_FLOOR) {
        throw new AppError(
          422,
          'FACE_NOT_LIVE',
          'That scan did not look like a live face. Hold the camera up to your own face ' +
            'in reasonable light — a photo, a screen or a video will not be accepted.',
          {
            liveness: body.face.liveness,
            antispoof: body.face.antispoof,
          },
        );
      }

      const check = verifyAgainstOwnFace(body.face.descriptor, enrolled.descriptor);
      faceSimilarity = Number(check.similarity.toFixed(3));

      if (!check.matched) {
        throw new AppError(
          422,
          'FACE_MISMATCH',
          'Face does not match. The face in front of the camera is not the one saved on ' +
            'this profile, so attendance was not recorded. If this is your account and ' +
            'your appearance has changed, ask your employer to approve a photo update.',
          { similarity: faceSimilarity },
        );
      }

      /**
       * IS THIS A LIVE CAPTURE, OR A RECORDING OF ONE?
       *
       * Matching the template proves the embedding came from the account holder's face.
       * It cannot prove it came from the account holder's face JUST NOW — the same
       * bytes, captured once and re-sent every morning, match just as well. That is the
       * cheapest remaining way to punch as somebody else, and it needs no resemblance
       * to them at all, only one captured scan.
       *
       * A camera cannot produce the same embedding twice: lighting, pose, sensor noise
       * and JPEG quantisation all move it, and two consecutive frames of a motionless
       * face already differ in the fourth decimal. So an exact repeat is not a close
       * call to be weighed — it is proof the bytes were stored and replayed.
       *
       * TWO PLACES ARE ASKED, and both are needed. PostgreSQL holds every punch that
       * has drained — that answer came back with the template above. The outbox holds
       * the ones that have not: a punch is durable there before its response returns
       * and reaches PostgreSQL only when the drain runs, so consulting PostgreSQL alone
       * leaves a window in which a replay cannot see the punch it is copying — and
       * during an outage that window is the whole outage, which is exactly when
       * replaying a captured scan is most attractive.
       *
       * The outbox lookup is local, synchronous and cannot fail on a healthy disk, so
       * it stands even when PostgreSQL did not answer. A failed PostgreSQL read does
       * not refuse the punch — invariant 3 — and the hash is stored either way, so a
       * replay that slips through an outage is still visible afterwards.
       */
      // Non-null by construction: the hash is computed from body.face.descriptor above,
      // and reaching here means that descriptor exists. Read into a local so the check
      // below states that once rather than asserting it inline.
      const hash = faceDescriptorHash ?? descriptorHash(body.face.descriptor);

      if (replayedInPostgres || writeRouter.seenDescriptor(tenant.userId, hash)) {
        throw new AppError(
          422,
          'FACE_REPLAY',
          'That is a repeat of a scan already used for a punch, so attendance was not ' +
            'recorded. Open the app and let the camera see you now.',
        );
      }

      /**
       * A CHECK-IN LEAVES A PHOTOGRAPH BEHIND.
       *
       * The face comparison happens against data nobody can look at — an owner reading
       * `face_verified = true` is trusting the arithmetic. The photo is the part a human
       * can check, and it is what turns a disputed punch from one person's word against
       * another's into something with an answer.
       *
       * ONLY ON THIS PATH, and that is what keeps invariant 3 intact. Reaching here
       * means the template was READ from PostgreSQL a moment ago, so the device has a
       * working connection and the direct upload to storage should have worked too. The
       * offline path — where the template could not be read at all — requires nothing,
       * so a punch in a basement still records exactly as before.
       *
       * Check-in only. An accidental check-out with no photo would otherwise leave
       * somebody unable to end their day, and the arrival is the punch anybody disputes.
       *
       * And 'face' mode only. A location-only company that somehow sends a face — a tab
       * left open across a rule change is the realistic way — must not have its check-in
       * refused over a missing photograph the owner never asked for. The face still gets
       * compared; it just cannot block the punch on evidence that is not part of the
       * mode they chose.
       */
      if (faceRequired && punchType === 'in' && !body.photoKey) {
        throw new AppError(
          428,
          'PUNCH_PHOTO_REQUIRED',
          'Check-in needs the photo taken during the scan, and it did not reach us. ' +
            'Check your connection and check in again.',
        );
      }

      faceVerified = true;
    } else if (templateReadable && faceRequired) {
      /*
       * The rule is on and this person has no photo yet. Refused rather than waved
       * through: the app sends them to their profile to take one, and letting the
       * punch land meanwhile would make "set your photo" advice rather than a gate.
       */
      throw new AppError(
        428,
        'FACE_ENROLMENT_REQUIRED',
        'Set your profile photo before recording attendance. It is what your face is ' +
          'checked against, and it takes a few seconds on your profile.',
      );
    } else if (!templateReadable && body.face) {
      /*
       * Accepted on trust during an outage, and marked as such.
       *
       * `faceDescriptorHash` is already set — it is computed from the request body
       * before any database work, precisely so an outage cannot cost us it. The check
       * that could not run now is exactly the one an owner will want to run over these
       * punches once the database is back, and it needs the hash to have been stored.
       */
      faceVerified = false;
      faceSimilarity = body.face.similarity;
    }

    /**
     * The punch photo is kept for PHOTO_RETENTION_DAYS — 90 by default.
     *
     * It used to expire at the end of the company's local day, which held the smallest
     * amount of somebody's face the system could. That was the right instinct and the
     * wrong number: the attendance table an owner actually opens defaults to the last
     * five days, so every photo it could have shown had already been purged. A record
     * whose evidence is always missing is not a privacy win, it is a broken feature
     * that also happens to store nothing.
     *
     * 90 days is not a new promise. /privacy has always told employees "Punch
     * photographs are deleted after 90 days by an automatic job" — the code was quietly
     * stricter than the published policy, and the two now agree. The nightly purge is
     * unchanged; it deletes on whatever expiry the row carries.
     */
    const photoExpiresAt = body.photoKey
      ? new Date(
          punchedAt.getTime() + env.PHOTO_RETENTION_DAYS * 24 * 60 * 60 * 1000,
        ).toISOString()
      : null;

    const payload: PunchRecordPayload = {
      // ALWAYS the authenticated user. The face decides whether this punch happens at
      // all; it never decides whose day it lands on.
      userId: tenant.userId,
      workDate,
      punchType,
      punchedAt: punchedAt.toISOString(),
      lat: body.coords.lat,
      lng: body.coords.lng,
      accuracyM: body.coords.accuracy,
      distanceM: verdict.distance === null ? null : Number(verdict.distance.toFixed(2)),
      flagged: verdict.flagged,
      photoKey: body.photoKey,
      photoExpiresAt,
      /**
       * WHICH PHONE — from the signed cookie, never from the request body.
       *
       * `body.deviceHash` is still accepted by the schema and is deliberately not read:
       * it is whatever the client chose to say, and the one use this value has (0032 —
       * noticing one handset recording attendance for several accounts) is defeated by
       * a client that can pick a new one per sign-in. The cookie is minted and signed
       * here, is unreadable to script, and survives signing out.
       *
       * READ AT THE LAST MOMENT, after every refusal above, so a punch that was turned
       * away does not mint an identifier for a browser that recorded nothing. It needs
       * no database, so it works for a punch headed to the outbox during an outage —
       * and a punch queued on the phone carries the cookie whenever it finally sends.
       */
      deviceHash: devices.identify(req, reply),
      // The SERVER's measurement when it made one — see 0013. The client's number is
      // only stored when the template could not be read.
      faceSimilarity,
      faceVerified,
      // Stored whether or not the replay lookup could run — an outage must not also
      // lose the record that would make a later replay detectable.
      faceDescriptorHash,
      // Still the device's own scores: liveness and anti-spoof run in the browser
      // because they need the video, and the server has no way to recompute them.
      faceLiveness: body.face?.liveness ?? null,
      faceAntispoof: body.face?.antispoof ?? null,
      // Travels with the punch so the explanation is as durable as the thing it
      // explains. The drain writes it against the day; the edit route owns it after.
      lateReason,
      // 'wifi' when a trusted office access point vouched for the place, so reports and
      // the evidence panel can say how the punch was made.
      source: wifi?.kind === 'trusted' ? 'wifi' : 'web',
      clientEventId: body.clientEventId,
      // Invariant 4: the rules that applied on THIS date, frozen now. A cutoff change
      // in August must not silently re-derive July.
      rulesSnapshot: toRulesSnapshot(rules),
    };

    // Durable by the time this returns: SQLite first, PostgreSQL second, always.
    const result = writeRouter.enqueuePunch(
      { companyId: tenant.companyId, userId: tenant.userId, role: tenant.role },
      payload,
    );

    /*
     * LEARNING AN ACCESS POINT (0046): the office's Wi-Fi name, an access point not yet
     * trusted, and GPS that puts the person inside the area with a good fix. After the
     * punch is safe in the outbox, and never in its way: not awaited, and a failure (the
     * database down) only means this one sighting is not counted.
     */
    if (wifi?.kind === 'named' && body.wifi) {
      const place = verifyPunch(body.coords, rules.geofence);
      if (place.ok && !place.flagged && place.distance !== null) {
        const sighting = {
          companyId: tenant.companyId,
          networkId: wifi.networkId,
          bssid: body.wifi.bssid,
          userId: tenant.userId,
        };
        void fastify
          .withTenant(tenant, (client) => recordSighting(client, sighting))
          .then((trusted) => {
            if (trusted) invalidateRules(rulesCache, tenant.companyId, cacheBus);
          })
          .catch((err: unknown) => {
            req.log.warn({ err }, 'could not record an office Wi-Fi sighting');
          });
      }
    }

    return {
      accepted: true,
      workDate,
      punchType,
      /*
       * The name on the account, echoed so the screen can say "Recorded for Anoop
       * Kumar". It is no longer the result of a search — the punch belongs to the
       * authenticated user by construction — but it is still worth showing: seeing
       * somebody else's name here is how a person discovers they are signed in as
       * a colleague.
       */
      identified:
        subjectName && faceVerified
          ? { name: subjectName, similarity: faceSimilarity ?? 0 }
          : null,
      clientEventId: body.clientEventId,
      queued: !result.synced,
      duplicate: result.duplicate,
      geofence: {
        flagged: verdict.flagged,
        distance: verdict.distance === null ? null : Math.round(verdict.distance),
        radius: verdict.radius,
      },
      // The office Wi-Fi that vouched for the place, by the owner's name for it.
      wifi: wifi?.kind === 'trusted' ? { network: wifi.name } : null,
    };
  }

  fastify.post(
    '/attendance/check-in',
    { preHandler: fastify.requireApproved, config: { rateLimit: PUNCH_LIMIT } },
    async (req, reply) => reply.status(201).send(await handlePunch(req, reply, 'in')),
  );

  fastify.post(
    '/attendance/check-out',
    { preHandler: fastify.requireApproved, config: { rateLimit: PUNCH_LIMIT } },
    async (req, reply) => reply.status(201).send(await handlePunch(req, reply, 'out')),
  );

  fastify.get('/attendance/event-id', { preHandler: fastify.requireApproved }, async () => ({
    clientEventId: randomUUID(),
  }));

  /** Read-only rules, so the client can show accuracy and the radius before punching. */
  fastify.get('/attendance/rules', { preHandler: fastify.requireApproved }, async (req) => {
    const { tenant, company } = requireContext(req);
    const companyRules = await fastify.withTenant(tenant, (client) =>
      loadRules(client, rulesCache, tenant.companyId, company.timezone, {
        onStale: (err) =>
          req.log.warn({ err }, 'serving cached attendance rules; database unreachable'),
      }),
    );
    if (!companyRules) {
      throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');
    }
    // The person's own, so the radius and cutoff the client shows are the ones the
    // punch is about to be judged by.
    const rules = rulesForUser(companyRules, tenant.userId);

    return {
      weekOffDays: rules.weekOffDays,
      workdayStart: rules.workdayStart,
      halfDayAfter: rules.halfDayAfter,
      absentAfter: rules.absentAfter,
      minFullDayMinutes: rules.minFullDayMinutes,
      geofence: {
        label: rules.geofence.label,
        lat: rules.geofence.lat,
        lng: rules.geofence.lng,
        radiusM: rules.geofence.radiusM,
        strict: rules.geofence.strict,
      },
      timezone: rules.timezone,
      today: localDateFor(company.timezone),
    };
  });
}

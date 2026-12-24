import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import Decimal from 'decimal.js';
import {
  AnnouncementUpsertRequest,
  ApproveEmployeeRequest,
  AwardCreateRequest,
  DelegateCreateRequest,
  DelegateSetPasswordRequest,
  DelegateUpdateRequest,
  AttendanceEditRequest,
  AttendanceReasonRequest,
  AttendanceResolveRequest,
  AttendanceStatusCorrectionRequest,
  CheckoutClaimDecision,
  CORRECTABLE_STATUSES,
  CORRECTION_WINDOW_DAYS,
  CompanyAddressRequest,
  CompanyDetailsRequest,
  CompanyLogoRequest,
  CompensationCreateRequest,
  EmployeeDepartmentRequest,
  EmployeeJoiningDateRequest,
  EmployeeStatusRequest,
  HolidayUpsertRequest,
  IsoDate,
  RejectEmployeeRequest,
  LeaveDecisionRequest,
  LetterDesignRequest,
  LetterKind,
  LetterSigningRequest,
  LetterTemplateRequest,
  OwnerProfileRequest,
  PhotoChangeDecisionRequest,
  RULE_SECTIONS,
  RulesUpdateRequest,
  SavedLetterEditRequest,
  SavedLetterRequest,
  Uuid,
  CardScanRequest,
  checkMethodProblem,
} from '@liveattendance/shared';

import { AppError } from '../plugins/errorHandler.plugin.js';
import type { Env } from '../env.js';
import {
  fetchCompanyAddress,
  localDateFor,
  invalidateCompany,
  type CompanyCache,
} from '../services/company.service.js';
import { joinLinkFor, rotateJoinLink } from '../services/joinLink.service.js';
import {
  invalidateRules,
  loadRules,
  rulesForUser,
  type RulesCache,
} from '../services/rules.service.js';
import {
  UnknownMemberError,
  fetchOverrideSnapshot,
  replaceSectionOverrides,
} from '../db/queries/ruleOverrides.queries.js';
import { writeAudit, diff } from '../services/audit.service.js';
import {
  endOfMonth,
  localDayOfWeek,
  localMinutes,
  parseHhMm,
} from '../services/attendance.service.js';
import { byUser } from '../plugins/rateLimit.plugin.js';
import {
  geofenceMessage,
  verifyPunch,
  type GeofenceRules,
  type GeofenceVerdict,
} from '../services/geo.service.js';
import { mergePunches, nextScanDirection } from '../services/scan.service.js';
import type { WriteRouter } from '../offline/writeRouter.js';
import type { PunchRecordPayload } from '../offline/intents.js';
import type { Devices } from '../services/device.service.js';
import { hashPassword } from '../services/crypto.service.js';
import {
  ROSTER_PAY_AREAS,
  delegateAccessLists,
  delegateActorName,
} from '../services/delegateAccess.service.js';
import {
  MIN_RANKED_DAYS,
  WEIGHTS,
  rankAll,
} from '../services/leaderboard.service.js';
import {
  assertKeyBelongsToCompany,
  PhotoKeyError,
  type Storage,
} from '../services/storage.service.js';
import {
  fetchAttendanceMix,
  fetchCalendar,
  fetchDayDetail,
  fetchKpis,
  fetchPayrollComposition,
  fetchTileMembers,
  type TileKey,
  fetchNow,
  fetchNeedsYou,
  fetchArrivals,
  fetchDepartments,
  fetchPayrollNet,
} from '../db/queries/dashboard.queries.js';
import {
  fetchAttention,
  fetchLatestArrivals,
  fetchRenewalDates,
  type Sees,
} from '../db/queries/attention.queries.js';
import {
  AlreadyDecidedError,
  EffectiveDateTakenError,
  activeDuringPeriod,
  EmailTakenError,
  NotRemovableError,
  approveEmployee,
  fetchCompensationHistory,
  fetchJoinDecisions,
  fetchPendingApprovals,
  fetchRoster,
  insertCompensation,
  rejectEmployee,
  setEmployeeStatus,
} from '../db/queries/employees.queries.js';
import {
  LeaveConflictError,
  decideLeaveRequest,
  fetchLeaveRequests,
} from '../db/queries/leave.queries.js';
import {
  PhotoRequestConflictError,
  applyUploadedPhoto,
  decidePhotoChangeRequest,
  fetchPhotoChangeRequests,
} from '../db/queries/photoRequest.queries.js';
import { fetchAttendanceEvidence } from '../db/queries/evidence.queries.js';
import {
  deleteSavedLetter,
  fetchLetterRecipient,
  fetchLetterSigning,
  fetchLetterTemplate,
  fetchSavedLetter,
  fetchSavedLetters,
  insertSavedLetter,
  saveLetterSigning,
  saveLetterTemplate,
  setLetterDesign,
  updateSavedLetter,
  type LetterSigning,
} from '../db/queries/letters.queries.js';
import {
  announcementPush,
  attendanceCorrectedPush,
  checkoutAskedPush,
  checkoutClaimDecidedPush,
  joinDecidedPush,
  leaveDecidedPush,
  photoDecidedPush,
  type Push,
} from '../services/push.service.js';
// The same engine and the same filter resolver the employee's own salary screen uses,
// so month/year/custom mean exactly the same thing on both sides.
import { computeSalary, resolveSalaryRange } from '../services/salary.service.js';
// The SAME derivation the punch path runs. A corrected day must be judged by the code
// that judged it the first time, or "half day" starts meaning two different things
// depending on whether a human touched the row.
import {
  deriveDayStatus,
  shiftIsoDate,
  toRulesSnapshot,
  type Derived,
  type DerivationRules,
  type PunchLike,
  type StatusOverride,
} from '../services/attendance.service.js';
import type { CacheBus } from '../services/cacheBus.js';
import {
  invalidateAccount,
  type AccountStatusCache,
} from '../services/accountStatus.service.js';
import type { LivePublisher } from '../services/live.service.js';

/**
 * The statuses that are a FUNCTION OF THE TIMES, and so the only ones a correction may
 * recompute.
 *
 * 'leave', 'holiday' and 'weekend' are decided by an approval, a calendar and the
 * working week — not by when somebody arrived. Moving a punch time on such a day must
 * leave the status alone: re-deriving would turn an approved leave day into an absence
 * because the derivation was handed no leave record, which is a deduction created by a
 * clerical fix.
 */
const TIME_DERIVED_STATUSES: ReadonlySet<string> = new Set([
  'present',
  'half_day',
  'absent',
]);

/**
 * A day, judged again after its times were corrected.
 *
 * WHY THE COMPANY'S CURRENT RULES, and not the row's frozen `rules_snapshot`.
 *
 * The snapshot exists for invariant 4: a cutoff moved in August must not silently
 * re-derive July. That protects HISTORIC days, and a correction cannot reach one —
 * `edit_today_only` means the row being corrected is always today's. So the two rule
 * sets are the same thing on all but one path, and that path is the one that matters
 * here: an owner who adjusts the half-day cutoff this morning and then corrects a punch
 * this afternoon is looking at the new cutoff on the Rules screen and expects it to be
 * the one applied. Judging by the snapshot instead means a 12:14 arrival stays a half
 * day under a 12:15 rule, with nothing on screen to explain why.
 *
 * The correction is treated as what it is: a re-statement of what happened today,
 * judged exactly as a punch arriving now would be. Which is also why the caller writes
 * the refreshed snapshot back — a row whose status came from today's rules must not go
 * on claiming it was judged by yesterday's.
 *
 * Using live rules also removes the failure this used to have: `rules_snapshot` is NOT
 * NULL but nothing constrains its SHAPE, and a row carrying `{}` — every fixture does —
 * read `weekOffDays.includes` off undefined and turned a correction into a 500.
 *
 * The derivation is driven by PUNCH-SHAPED INPUT built from the corrected first_in and
 * last_out rather than from the punches table, and that is the point of the whole
 * exercise: the punch rows still say 12:16, because a correction deliberately does not
 * rewrite them — the log of what physically happened is append-only. `first_in` is the
 * owner's account of the arrival, and it is what the status has to follow.
 */
function rederiveCorrectedDay(
  row: { work_date: string; day_status: string; status_override: StatusOverride | null },
  rules: DerivationRules,
  firstIn: string | null,
  lastOut: string | null,
): Derived | null {
  if (!TIME_DERIVED_STATUSES.has(row.day_status)) return null;

  const punches: PunchLike[] = [];
  if (firstIn) punches.push({ punchType: 'in', punchedAt: firstIn });
  if (lastOut) punches.push({ punchType: 'out', punchedAt: lastOut });

  return deriveDayStatus({
    workDate: row.work_date,
    rules,
    punches,
    // Null by construction: a day carrying either would not have had a time-derived
    // status, so it never reached here. Stated rather than implied — passing a leave
    // record is the difference between this being safe and it being a pay cut.
    leave: null,
    holiday: null,
    /*
     * A REQUIRED FIELD ON `row`, not an optional one, and that is deliberate. Every
     * caller re-judges a day the owner may already have corrected (0033), and one that
     * forgot to select the column would quietly turn the day back into whatever the
     * clock says. Leaving it out is a type error instead.
     *
     * A day corrected to LEAVE never gets this far — 'leave' is not a time-derived
     * status, so the guard at the top has already left it alone.
     */
    statusOverride: row.status_override,
  });
}

/** How a status reads in a sentence shown to the owner. */
const STATUS_WORDS: Record<string, string> = {
  present: 'present',
  half_day: 'a half day',
  absent: 'absent',
  leave: 'leave',
  holiday: 'a holiday',
  weekend: 'a week off',
};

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
  /**
   * The other API instances, so an eviction here reaches them too.
   *
   * Every route below that invalidates a cache is a route an owner just changed
   * something on — rules, the geofence, a company's status. With one instance the
   * local eviction is the whole story; with two, the other one keeps serving the old
   * value for up to five minutes. See services/cacheBus.ts.
   */
  cacheBus: CacheBus;
  /** Evicted when a person is switched off, so it takes effect at once. */
  accountStatus: AccountStatusCache;

  rulesCache: RulesCache;
  companyCache: CompanyCache;
  /** Signs the short-lived links for every photo this console shows. */
  storage: Storage;
  /**
   * Tells an employee's phone what the owner decided.
   *
   * THIS IS THE HALF OF NOTIFICATIONS THAT DID NOT EXIST IN ANY FORM. An employee had no
   * badge for a decision — no count, no strip, nothing — so the only way to find out
   * whether leave was approved was to open the app and look, repeatedly, until it
   * changed. Every send below is fire-and-forget after the decision has committed.
   */
  push: Push;
  /**
   * Tells the consoles that are OPEN — see services/live.service.ts.
   *
   * Most of what happens here reaches them through `push`, which is wrapped to do so.
   * This is for the changes that deliberately buzz nobody's phone and still alter what
   * is on somebody's screen: a notice that is not urgent, a holiday, and a decision made
   * in one tab while the same queue is open in another.
   */
  live: LivePublisher;
  /** For PHOTO_RETENTION_DAYS — the one place that decides what "expired" means. */
  env: Env;
  /** The card scanner records a punch the same way the punch route does (0040). */
  writeRouter: WriteRouter;
  /** Which device held the scanner — the signed cookie, as on a punch. */
  devices: Devices;
}

/**
 * The owner console API (§8).
 *
 * Every route here is behind `requireOwner`, which chains requireAuth ->
 * requireApproved -> role check. RLS is the isolation boundary underneath; this is the
 * authorisation layer on top of it, and both are load-bearing.
 */
export async function ownerRoutes(fastify: FastifyInstance, opts: Options): Promise<void> {
  const {
    rulesCache,
    companyCache,
    accountStatus,
    storage,
    push,
    env,
    cacheBus,
    live,
    writeRouter,
    devices,
  } = opts;
  const owner = { preHandler: fastify.requireOwner };

  /**
   * The queue has changed for everybody ELSE looking at it — a second tab, the phone on
   * the desk, a delegate with Requests open. The tab that made the decision reloads its
   * own list; this is for the ones that did not.
   */
  const queueChanged = (companyId: string) =>
    live.publish({ companyId, to: 'owner', topic: 'requests' });

  /**
   * The strip and the bell, for the whole company. A notice edited or withdrawn and a
   * holiday added or removed all change what `/me/notices` says to everybody, and none
   * of them sends a push.
   */
  const noticesChanged = (companyId: string) =>
    live.publish({ companyId, to: 'everyone', topic: 'notices' });

  function context(req: FastifyRequest) {
    const tenant = req.tenant;
    const company = req.company;
    if (!tenant || !company) throw new AppError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
    return { tenant, company };
  }

  /**
   * A short-lived link to one stored object, or null.
   *
   * Every caller here is rendering a list, and in a list one unsignable object must
   * cost that row its thumbnail rather than costing the whole page its data. Returning
   * null instead of throwing is what makes "no photo" and "could not sign the photo"
   * land on the same, already-handled empty state.
   */
  async function signPhoto(req: FastifyRequest, photoKey: string): Promise<string | null> {
    try {
      return await storage.createDownloadUrl(photoKey);
    } catch (err) {
      req.log.warn({ err }, 'could not sign a photo link');
      return null;
    }
  }

  /**
   * Actor identity for the audit trail, read once per mutating request.
   *
   * A DELEGATE'S CHANGE IS RECORDED UNDER THEIR NAME. It runs with the owner's id —
   * `actor_id` and every `*_by` column reference `users`, where a delegate has no row —
   * so reading the name from that id would write "Ravi Sharma" against a leave Ravi never
   * approved, which is precisely the false trail delegates exist to end. The audit row
   * also carries the delegate's id, by default, from the transaction (0038).
   */
  async function actor(req: FastifyRequest) {
    const { tenant } = context(req);
    const delegate = tenant.delegate;
    const name = delegate
      ? delegateActorName(delegate.name)
      : await fastify.withTenant(tenant, async (client) => {
          const { rows } = await client.query<{ name: string }>(
            `SELECT name FROM users WHERE id = $1`,
            [tenant.userId],
          );
          return rows[0]?.name ?? '';
        });
    return {
      id: tenant.userId,
      name,
      ip: req.ip,
      userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
    };
  }

  /**
   * Points a notice at the people it is for — used by both create and edit.
   *
   * REPLACE, NOT MERGE. The console sends the audience it wants, and an edit that only
   * ever added would make removing somebody impossible through the interface: an owner
   * who took a name off the list would watch it stay on.
   *
   * THE IDS ARE FILTERED THROUGH `users`, WHICH IS THE POINT. They arrive from a request
   * body, and the WITH CHECK on the recipients table bounds only `company_id` — so
   * without this SELECT an owner could name a colleague from another company (RLS on
   * `users` yields no row, so it is dropped) or somebody pending or rejected. The count
   * is compared afterwards rather than dropping quietly: an owner told the notice went
   * to five people must not have it reach three.
   */
  async function replaceRecipients(
    client: import('pg').PoolClient,
    companyId: string,
    announcementId: string,
    body: { audience: string; recipientIds: string[] },
  ): Promise<void> {
    await client.query(`DELETE FROM announcement_recipients WHERE announcement_id = $1`, [
      announcementId,
    ]);

    if (body.audience !== 'chosen') return;

    // Deduped, so a list containing the same person twice is one recipient rather than
    // a count that can never be satisfied by the comparison below.
    const wanted = [...new Set(body.recipientIds)];
    const { rowCount } = await client.query(
      `INSERT INTO announcement_recipients (company_id, announcement_id, user_id)
       SELECT $1, $2, u.id
         FROM users u
        WHERE u.id = ANY($3::uuid[]) AND u.status = 'approved'`,
      [companyId, announcementId, wanted],
    );

    if ((rowCount ?? 0) !== wanted.length) {
      throw new AppError(
        400,
        'RECIPIENT_UNKNOWN',
        'One of the people chosen is no longer on the roster. Reload the page and ' +
          'choose again — the notification was not saved with a partial list.',
      );
    }
  }

  // -------------------------------------------------------------------------
  // §8.3 Dashboard
  // -------------------------------------------------------------------------
  fastify.get('/owner/dashboard', owner, async (req) => {
    const { tenant, company } = context(req);
    const query = req.query as Record<string, string | undefined>;

    // The period governs the whole page and lives in the query string, so a view is
    // shareable — that is the spec's reason, and it also means a refresh keeps it.
    const today = localDateFor(company.timezone);
    const from = query.from ?? `${today.slice(0, 7)}-01`;
    /*
     * THE WHOLE MONTH, not the month so far. Days still to come hold no attendance, so no
     * count changes — but approved leave, holidays and renewals are already on them, and a
     * calendar that stops at today is one that cannot be planned from.
     */
    const to = query.to ?? endOfMonth(today);
    IsoDate.parse(from);
    IsoDate.parse(to);
    if (from > to) {
      throw new AppError(400, 'BAD_PERIOD', 'The start date must not be after the end date.');
    }

    /*
     * MONEY IS DECIDED HERE, NOT IN THE BROWSER. A delegate without the Payroll area
     * gets no payout, no composition and no net — the fields are null or empty in the
     * response, so there is nothing for a stylesheet to hide badly. An owner, who has
     * no permission list, always may.
     */
    const sees: Sees = (area) => !tenant.permissions || tenant.permissions.includes(area);
    const money = sees('salary');

    return fastify.withTenant(tenant, async (client) => {
      // The calendar needs the owner's week-off rule: a Sunday is a week-off because
      // the RULES say so, not because an attendance row exists for it.
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      const weekOffDays = rules?.weekOffDays ?? [];
      const fromPeriod = from.slice(0, 7);
      const toPeriod = to.slice(0, 7);

      return {
        today,
        // The client formats times in the company's zone, so it has to be told which
        // one. Every timezone literal in the system comes from this column.
        timezone: company.timezone,
        period: { from, to },
        weekOffDays,
        money,
        /**
         * The screens this caller may open, or null for an owner, who may open them all.
         * The page links to every feature from here, and a link that answers 403 is worse
         * than no link.
         */
        areas: tenant.permissions ?? null,
        /** The shift's start, 'HH:MM' local — the marker on the arrivals curve. */
        workdayStart: rules?.workdayStart ?? null,
        kpis: await fetchKpis(client, from, to, today, money),
        now: await fetchNow(client, today),
        needsYou: await fetchNeedsYou(client, today, money),
        attention: await fetchAttention(client, today, sees),
        latestArrivals: await fetchLatestArrivals(client, today),
        // Only a single day has an hour-by-hour shape; a month is drawn as a trend.
        arrivals:
          from === to
            ? await fetchArrivals(
                client,
                from,
                company.timezone,
                rules?.workdayStart ?? null,
                from === today,
              )
            : null,
        attendanceMix: await fetchAttendanceMix(client, from, to),
        payrollComposition: money
          ? await fetchPayrollComposition(client, fromPeriod, toPeriod)
          : [],
        payroll: money ? await fetchPayrollNet(client, fromPeriod, toPeriod) : null,
        departments: await fetchDepartments(client, from, to, today),
        calendar: await fetchCalendar(client, from, to, weekOffDays),
        /** What runs out on a date the calendar shows. Empty without Subscriptions. */
        renewals: sees('subscriptions') ? await fetchRenewalDates(client, from, to) : [],
      };
    });
  });

  /**
   * §8.3 — "each a button opening a drawer". The drawer's contents.
   *
   * Takes the same from/to as the dashboard itself, so the list is drawn from exactly
   * the rows the tile counted. A single `date` is still accepted for compatibility and
   * simply collapses to a one-day range.
   */
  fastify.get('/owner/dashboard/tile/:tile', owner, async (req) => {
    const { tenant, company } = context(req);
    const { tile } = req.params as { tile: string };
    const query = req.query as Record<string, string | undefined>;

    const allowed: TileKey[] = [
      'total', 'present', 'half_day', 'absent', 'leave', 'checked_in', 'checked_out', 'live',
    ];
    if (!allowed.includes(tile as TileKey)) {
      throw new AppError(400, 'UNKNOWN_TILE', 'That is not a dashboard tile.');
    }

    const todayLocal = localDateFor(company.timezone);
    const fallback = query.date ?? todayLocal;
    let from = query.from ?? fallback;
    let to = query.to ?? fallback;
    IsoDate.parse(from);
    IsoDate.parse(to);
    if (from > to) {
      throw new AppError(400, 'BAD_PERIOD', 'The start date must not be after the end date.');
    }

    /*
     * `live` is the one tile that is always NOW, whatever the filter says — see the
     * KPI query. Its drawer is pinned to today for the same reason, so the list cannot
     * come back longer than the tile by including people who were live last Tuesday.
     */
    if (tile === 'live') {
      from = todayLocal;
      to = todayLocal;
    }

    return fastify.withTenant(tenant, async (client) => ({
      tile,
      period: { from, to },
      members: await fetchTileMembers(client, tile as TileKey, from, to),
    }));
  });

  /**
   * One calendar day, opened from a cell: every employee's record for it plus the
   * day's summary and what it cost. §8.3's calendar is a drill-down, not a heat map.
   */
  fastify.get('/owner/dashboard/day/:date', owner, async (req) => {
    const { tenant, company } = context(req);
    const { date } = req.params as { date: string };
    IsoDate.parse(date);

    return fastify.withTenant(tenant, async (client) => {
      // The same rule the calendar itself was drawn with, so a cell and the drawer it
      // opens agree on whether that day was a week off.
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      return fetchDayDetail(client, date, {
        today: localDateFor(company.timezone),
        weekOffDays: rules?.weekOffDays ?? [],
        // Each person's own week decides whether THEIR empty cell is an absence (0039).
        ...(rules
          ? { weekOffDaysFor: (userId: string) => rulesForUser(rules, userId).weekOffDays }
          : {}),
      });
    });
  });

  // -------------------------------------------------------------------------
  // §8.4 Employees
  // -------------------------------------------------------------------------
  /**
   * HOW MANY PEOPLE ARE WAITING ON A DECISION — a number, not the queues.
   *
   * The Requests page already fetches three lists and could count them itself, but the
   * BADGE is on the nav, which is on every page. Reusing those endpoints would mean
   * every screen in the console pulling three full result sets, with photo-request rows
   * signing a storage URL each, to render a single digit.
   *
   * One statement, three cheap counts, scoped by RLS. It is polled, so it has to stay
   * cheap — everything here is an indexed equality on a small table.
   */
  fastify.get('/owner/requests/count', owner, async (req) => {
    const { tenant } = context(req);

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{
        joins: string;
        leave: string;
        photos: string;
      }>(
        `SELECT
           (SELECT count(*) FROM users WHERE status = 'pending')                AS joins,
           (SELECT count(*) FROM leave_requests WHERE status = 'pending')       AS leave,
           (SELECT count(*) FROM photo_change_requests WHERE status = 'pending') AS photos`,
      );

      // count() comes back as a string from pg — bigint does not fit a JS number in
      // general, and the driver refuses to guess. These are small; Number is safe.
      const joins = Number(rows[0]?.joins ?? 0);
      const leave = Number(rows[0]?.leave ?? 0);
      const photos = Number(rows[0]?.photos ?? 0);

      return { joins, leave, photos, total: joins + leave + photos };
    });
  });

  /**
   * §8.4 — the ID card. Everything one card prints, in one response: the person, the
   * company's name, logo and address, and the signatory the letters already keep. Three
   * signed links, five minutes each, as every photo here is. Grantable with the
   * Employees area; a removed person has no card, and an id that is not one is 404 too.
   */
  /**
   * The company half of every ID card — name, logo, address and the signatory — once,
   * for a whole grid of cards. The grid composes each face from the roster row it
   * already holds plus this, so showing a hundred cards is one request here and none
   * per person.
   */
  fastify.get('/owner/employees/card-context', owner, async (req) => {
    const { tenant, company } = context(req);
    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{
        name: string;
        company_code: string;
        logo_key: string | null;
        address_line1: string | null;
        address_line2: string | null;
        address_city: string | null;
        address_state: string | null;
        address_pincode: string | null;
      }>(
        `SELECT name, company_code, logo_key, address_line1, address_line2, address_city,
                address_state, address_pincode
           FROM companies
          WHERE id = $1`,
        [company.id],
      );
      const row = rows[0];
      if (!row) throw new AppError(404, 'NOT_FOUND', 'Company not found.');

      const signing = await fetchLetterSigning(client).catch(() => ({
        signatureKey: null,
        stampKey: null,
        signatoryName: null,
        signatoryTitle: null,
      }));
      const [logoUrl, signatureUrl] = await Promise.all([
        row.logo_key ? signPhoto(req, row.logo_key) : null,
        signing.signatureKey ? signPhoto(req, signing.signatureKey) : null,
      ]);

      return {
        company: {
          name: row.name,
          companyCode: row.company_code,
          logoUrl,
          address: {
            line1: row.address_line1,
            line2: row.address_line2,
            city: row.address_city,
            state: row.address_state,
            pincode: row.address_pincode,
          },
        },
        signing: {
          signatoryName: signing.signatoryName,
          signatoryTitle: signing.signatoryTitle,
          signatureUrl,
        },
      };
    });
  });

  fastify.get('/owner/employees/:id/card', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!UUID.test(id)) throw new AppError(404, 'NOT_FOUND', 'That person is not on the roster.');

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{
        id: string;
        name: string;
        employee_code: string | null;
        department: string | null;
        email: string;
        phone: string | null;
        joining_date: string | null;
        status: string;
        photo_key: string | null;
        company_name: string;
        company_code: string;
        logo_key: string | null;
        address_line1: string | null;
        address_line2: string | null;
        address_city: string | null;
        address_state: string | null;
        address_pincode: string | null;
      }>(
        `SELECT u.id, u.name, u.employee_code, u.department, u.email, u.phone,
                u.joining_date::text AS joining_date, u.status, u.photo_key,
                c.name AS company_name, c.company_code, c.logo_key,
                c.address_line1, c.address_line2, c.address_city, c.address_state,
                c.address_pincode
           FROM users u
           JOIN companies c ON c.id = u.company_id
          WHERE u.id = $1 AND u.status IN ('approved', 'inactive')`,
        [id],
      );
      const row = rows[0];
      if (!row) throw new AppError(404, 'NOT_FOUND', 'That person is not on the roster.');

      // The signatory is the letters' — a delegate may not be allowed to read it, and a
      // card without a signature is still a card.
      const signing = await fetchLetterSigning(client).catch(() => ({
        signatureKey: null,
        stampKey: null,
        signatoryName: null,
        signatoryTitle: null,
      }));

      const [photoUrl, logoUrl, signatureUrl] = await Promise.all([
        row.photo_key ? signPhoto(req, row.photo_key) : null,
        row.logo_key ? signPhoto(req, row.logo_key) : null,
        signing.signatureKey ? signPhoto(req, signing.signatureKey) : null,
      ]);

      return {
        employee: {
          id: row.id,
          name: row.name,
          employeeCode: row.employee_code,
          department: row.department,
          email: row.email,
          phone: row.phone,
          joiningDate: row.joining_date,
          status: row.status,
          photoUrl,
        },
        company: {
          name: row.company_name,
          companyCode: row.company_code,
          logoUrl,
          address: {
            line1: row.address_line1,
            line2: row.address_line2,
            city: row.address_city,
            state: row.address_state,
            pincode: row.address_pincode,
          },
        },
        signing: {
          signatoryName: signing.signatoryName,
          signatoryTitle: signing.signatoryTitle,
          signatureUrl,
        },
      };
    });
  });

  fastify.get('/owner/employees/pending', owner, async (req) => {
    const { tenant } = context(req);
    return fastify.withTenant(tenant, async (client) => ({
      pending: await fetchPendingApprovals(client),
    }));
  });

  /**
   * THE QR JOIN LINK (0042). The token only: the screen builds `/join/<token>` from its
   * own address, so the QR always points at the host the owner is actually using — the
   * office LAN, the public domain — with no server setting to keep in step.
   *
   * A Designate Owner with the Employees screen may show it too (DELEGATE_ROUTES) —
   * whoever holds the link can only ASK to join; approving is the Requests screen's.
   */
  fastify.get('/owner/join-link', owner, async (req) => {
    const { tenant, company } = context(req);
    /*
     * withCompany, not withTenant: the first ask CREATES the link, and a Designate
     * Owner's GET runs in a read-only transaction. The company id is the verified
     * session's, and the table holds nothing but this one token per company.
     */
    const link = await fastify.withCompany(tenant.companyId, (client) =>
      joinLinkFor(client, tenant.companyId),
    );
    // The name too, for the heading of the printed poster.
    return {
      token: link.token,
      createdAt: link.createdAt.toISOString(),
      companyName: company.name,
    };
  });

  /** "Make a new QR code": every printed copy of the old one stops working at once. */
  fastify.post('/owner/join-link/rotate', owner, async (req) => {
    const { tenant } = context(req);
    const who = await actor(req);
    const link = await fastify.withTenant(tenant, async (client) => {
      const rotated = await rotateJoinLink(client, tenant.companyId);
      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'company.join_link.rotate',
        entity: 'company_join_links',
        entityId: tenant.companyId,
        // Never the token itself: the audit log is read far more widely than a secret
        // should be, and "it was replaced, by whom, when" is the whole story.
        before: null,
        after: { replaced: true },
        ip: who.ip,
        userAgent: who.userAgent,
      });
      return rotated;
    });
    return { token: link.token, createdAt: link.createdAt.toISOString() };
  });

  /**
   * The join requests already answered — who was approved, who was turned away, by
   * whom and when.
   *
   * ITS OWN ROUTE rather than a second list on `/pending`, because that one is also
   * read by the Employees screen for its "3 waiting" banner, on every visit. A history
   * nobody on that screen will look at is not something it should pay for.
   */
  fastify.get('/owner/employees/decisions', owner, async (req) => {
    const { tenant } = context(req);
    return fastify.withTenant(tenant, async (client) => ({
      decided: await fetchJoinDecisions(client),
    }));
  });

  fastify.post('/owner/employees/:id/approve', owner, async (req, reply) => {
    const { tenant, company } = context(req);
    const { id } = req.params as { id: string };
    const body = ApproveEmployeeRequest.parse(req.body ?? {});
    const who = await actor(req);

    try {
      const result = await fastify.withTenant(tenant, (client) =>
        approveEmployee(client, {
          companyId: tenant.companyId,
          userId: id,
          actorId: who.id,
          actorName: who.name,
          joiningDate: body.joiningDate,
          department: body.department,
          ip: who.ip,
          userAgent: who.userAgent,
        }),
      );

      /*
       * THE ONE NOTIFICATION SOMEBODY IS ACTIVELY WAITING FOR.
       *
       * A pending employee has no console — /employee/pending is the only screen they can
       * reach, and it says nothing but "waiting". Before this the only way to learn they
       * had been let in was to keep opening the app. That is why the subscribe route is
       * behind requireAuth rather than requireApproved (see push.routes.ts): the device
       * that receives this had to be registered while the account was still pending.
       */
      void push.notify(tenant.companyId, [id], joinDecidedPush(company.name, true));
      queueChanged(tenant.companyId);

      return reply.status(200).send(result);
    } catch (err) {
      if (err instanceof AlreadyDecidedError) {
        throw new AppError(409, 'ALREADY_DECIDED', err.message);
      }
      throw err;
    }
  });

  fastify.post('/owner/employees/:id/reject', owner, async (req) => {
    const { tenant, company } = context(req);
    const { id } = req.params as { id: string };
    const body = RejectEmployeeRequest.parse(req.body);
    const who = await actor(req);

    try {
      await fastify.withTenant(tenant, (client) =>
        rejectEmployee(client, {
          companyId: tenant.companyId,
          userId: id,
          actorId: who.id,
          actorName: who.name,
          reason: body.reason,
          ip: who.ip,
          userAgent: who.userAgent,
        }),
      );

      /*
       * A REJECTION IS NOTIFIED TOO, and that is a choice rather than an oversight.
       *
       * Silence would be kinder to write and worse to receive: somebody who has been
       * turned down keeps checking an app that will never change, and the reason — which
       * is often "wrong company code" or "use your work email" — sits on a screen they
       * have stopped opening. The message says nothing about why; that is on the screen
       * it opens, not on a lock screen a colleague can read over their shoulder.
       */
      void push.notify(tenant.companyId, [id], joinDecidedPush(company.name, false));
      queueChanged(tenant.companyId);

      return { ok: true };
    } catch (err) {
      if (err instanceof AlreadyDecidedError) {
        throw new AppError(409, 'ALREADY_DECIDED', err.message);
      }
      throw err;
    }
  });

  /**
   * The roster, each row carrying a signed link to that person's profile photo.
   *
   * The photo is not decoration here. Since 0011 it is the image every punch is matched
   * against, so an owner looking at the roster is looking at the thing that decides
   * whether attendance can be recorded at all — and `faceEnrolled` says plainly who has
   * no such image and therefore cannot punch.
   *
   * Signed in parallel, and a failure to sign one is not allowed to empty the roster:
   * that row simply renders its initials, exactly as a person with no photo does.
   */
  fastify.get('/owner/employees', owner, async (req) => {
    const { tenant, company } = context(req);
    /*
     * Removed people are off the list unless asked for. A query flag rather than a
     * separate endpoint, because it is the same roster with the same photo signing and
     * the same salary lookup — splitting it would be two routes to keep in step.
     */
    const includeRemoved =
      String((req.query as { includeRemoved?: string }).includeRemoved ?? '') === 'true';

    const roster = await fastify.withTenant(tenant, (client) =>
      fetchRoster(client, localDateFor(company.timezone), { includeRemoved }),
    );

    /*
     * PAY ONLY FOR THOSE WHO SEE PAY ANYWAY. Six screens read this roster, and a
     * delegate given Attendance — to filter the register by person — has not been given
     * everybody's salary. Blanked rather than omitted, so the row keeps one shape.
     */
    const tenantPermissions = tenant.permissions ?? [];
    const withoutPay =
      tenant.role === 'viewer' &&
      !ROSTER_PAY_AREAS.some((area) => tenantPermissions.includes(area));

    const employees = await Promise.all(
      roster.map(async ({ photoKey, ...rest }) => ({
        ...rest,
        ...(withoutPay ? { monthlySalary: null, overtimeRate: null } : {}),
        photoUrl: photoKey ? await signPhoto(req, photoKey) : null,
      })),
    );

    return { employees };
  });

  /**
   * The employee's department.
   *
   * Separate from compensation on purpose: a department is a profile fact, not a pay
   * record, and appending a compensation row every time somebody moves team would put
   * noise into the history that §5.4's segment splitting has to read. It was settable
   * at approval and nowhere afterwards, so a roster column existed that nothing could
   * fill in.
   */
  fastify.patch('/owner/employees/:id/department', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const body = EmployeeDepartmentRequest.parse(req.body);
    const who = await actor(req);

    return fastify.withTenant(tenant, async (client) => {
      const { rows: before } = await client.query<{ department: string | null }>(
        `SELECT department FROM users WHERE id = $1 AND status IN ('approved','inactive')`,
        [id],
      );
      if (!before[0]) {
        throw new AppError(404, 'EMPLOYEE_NOT_FOUND', 'No such employee on this roster.');
      }

      // Blank clears it back to "unassigned" rather than storing an empty string, so
      // the roster's em dash means one thing.
      const next = body.department?.trim() ? body.department.trim() : null;

      await client.query(
        `UPDATE users SET department = $2, updated_at = now() WHERE id = $1`,
        [id, next],
      );

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'employee.department',
        entity: 'users',
        entityId: id,
        before: { department: before[0].department },
        after: { department: next },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return { ok: true, department: next };
    });
  });

  /**
   * The day somebody started.
   *
   * Set at approval — or rather defaulted there: the Requests screen approves with one
   * tap and sends no date, so for most of the roster `joining_date` is the day the owner
   * approved them, not the day they turned up. Nothing could correct it afterwards.
   *
   * IT IS A BOUND, NOT A LABEL. markAbsent writes no absence before it and payroll pays
   * no week off before it, so an owner who moves it is moving where those two start.
   * Days already recorded are left as they are, the same as a department move leaves old
   * payslips naming the old team — rewriting history is payroll's job to refuse, not
   * this route's to attempt.
   *
   * Same shape as the department edit above, and for the same reason it is not a
   * compensation row: a profile fact, not a pay record.
   */
  fastify.patch('/owner/employees/:id/joining-date', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const body = EmployeeJoiningDateRequest.parse(req.body);
    const who = await actor(req);

    return fastify.withTenant(tenant, async (client) => {
      const { rows: before } = await client.query<{ joining_date: string | null }>(
        `SELECT joining_date::text AS joining_date
           FROM users WHERE id = $1 AND status IN ('approved','inactive')`,
        [id],
      );
      if (!before[0]) {
        throw new AppError(404, 'EMPLOYEE_NOT_FOUND', 'No such employee on this roster.');
      }

      await client.query(
        `UPDATE users SET joining_date = $2::date, updated_at = now() WHERE id = $1`,
        [id, body.joiningDate],
      );

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'employee.joining_date',
        entity: 'users',
        entityId: id,
        before: { joiningDate: before[0].joining_date },
        after: { joiningDate: body.joiningDate },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return { ok: true, joiningDate: body.joiningDate };
    });
  });

  /**
   * Activate, deactivate or remove somebody on the roster.
   *
   * ONE ROUTE, THREE VERBS. They share every decision that matters — refuse the owner,
   * refuse somebody still pending, write the audit row, end their sessions — and three
   * endpoints would be three copies of that list with one of them eventually out of
   * date. Which verb it is arrives in the body.
   *
   * THE SESSION REVOCATION IS THE HALF THAT IS EASY TO FORGET. Status is checked when a
   * refresh token is exchanged, so a deactivated person is turned away within fifteen
   * minutes on their own — but fifteen minutes is long enough to punch out of a shift
   * they are no longer employed for. Revoking here closes it immediately.
   *
   * It runs in a SYSTEM context and outside the tenant transaction, because `self_only`
   * on refresh_sessions keys on app.user_id: inside the block above that is the owner,
   * and the UPDATE would silently match nothing. The delegate password reset makes the
   * same split for the same reason.
   *
   * And it runs even when nothing changed. An owner who deactivates somebody twice
   * because the first tap did not appear to work must still end up with the sessions
   * gone; making the safety step conditional on `changed` is how a retry becomes a
   * no-op that leaves the account live.
   */
  fastify.patch('/owner/employees/:id/status', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const body = EmployeeStatusRequest.parse(req.body);
    const who = await actor(req);

    if (id === who.id) {
      /*
       * Checked before anything else so the message is about what they did rather than
       * about their role. An owner cannot reach this anyway — the query layer refuses
       * every owner row — but "you cannot remove yourself" is the sentence that
       * explains it, and a delegate acting as one deserves the same clarity.
       */
      throw new AppError(
        409,
        'CANNOT_CHANGE_SELF',
        'You cannot change your own account from here.',
      );
    }

    let result;
    try {
      result = await fastify.withTenant(tenant, (client) =>
        setEmployeeStatus(client, {
          companyId: tenant.companyId,
          userId: id,
          actorId: who.id,
          actorName: who.name,
          status: body.status,
          reason: body.reason,
          ip: who.ip,
          userAgent: who.userAgent,
        }),
      );
    } catch (err) {
      if (err instanceof NotRemovableError) {
        throw new AppError(409, 'EMPLOYEE_NOT_CHANGEABLE', err.message);
      }
      if (err instanceof EmailTakenError) {
        throw new AppError(409, 'EMAIL_IN_USE', err.message);
      }
      throw err;
    }

    if (body.status !== 'approved') {
      // Forgotten first, on every instance: a remembered 'approved' would otherwise let
      // them on for up to thirty seconds — see accountStatus.service.
      invalidateAccount(accountStatus, tenant.companyId, id, cacheBus);
      await fastify.withCompany(tenant.companyId, async (client) => {
        await client.query(
          `UPDATE refresh_sessions SET revoked_at = now()
            WHERE user_id = $1 AND revoked_at IS NULL`,
          [id],
        );
      });
    }

    return {
      ok: true,
      status: result.to,
      changed: result.changed,
      email: result.email,
      /*
       * The sentence the console shows. Written here rather than on the client because
       * the consequence differs per verb, and the one an owner most needs to be told —
       * that removing releases the email — is a fact about this route, not about the
       * button that called it.
       */
      message: !result.changed
        ? `${result.name} was already ${
            result.to === 'deleted' ? 'removed' : result.to === 'inactive' ? 'deactivated' : 'active'
          }.`
        : result.to === 'deleted'
          ? `${result.name} has been removed. Their attendance and payslips are kept, and ` +
            `${result.email} is free to be used for a new account.`
          : result.to === 'inactive'
            ? `${result.name} has been deactivated. They cannot sign in or record ` +
              `attendance, and their record is kept.`
            : `${result.name} is active again and can sign in.`,
    };
  });

  /**
   * Lifting a wrong-password lock, now.
   *
   * Five wrong passwords lock an account for minutes that double up to an hour, and
   * until this existed the only ways out were waiting, Forgot password, or SQL on the
   * server. The person locked out is at the door with a shift starting; the owner is
   * who they call. So the owner can end the lock from the person's record, the same way
   * they already could for a Designate Owner by setting a new password.
   *
   * IT DOES NOT TOUCH THE PASSWORD. A lock is nearly always somebody mistyping their own
   * password, not a stranger guessing it, and making the owner choose a new one would
   * leave the owner knowing it. If the owner suspects a stranger, Deactivate is the tool.
   *
   * The failure count is reset with the lock, or the very next mistype would re-lock
   * the account at once — the doubling picks up from where the count stands.
   *
   * Employees only: the owner's own row is refused like the status route refuses it,
   * and a pending or removed row has no sign-in worth unlocking.
   */
  fastify.post('/owner/employees/:id/unlock', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const who = await actor(req);

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{
        name: string;
        failed_logins: number;
        locked_until: Date | null;
      }>(
        `SELECT name, failed_logins,
                CASE WHEN locked_until > now() THEN locked_until END AS locked_until
           FROM users
          WHERE id = $1 AND role = 'employee' AND status IN ('approved','inactive')
          FOR UPDATE`,
        [id],
      );
      const before = rows[0];
      if (!before) {
        throw new AppError(404, 'EMPLOYEE_NOT_FOUND', 'No such employee on this roster.');
      }

      const wasLocked = before.locked_until !== null;
      if (!wasLocked && before.failed_logins === 0) {
        // Nothing to undo, and nothing worth an audit row.
        return {
          ok: true,
          unlocked: false,
          message: `${before.name} was not locked. They can sign in with their password.`,
        };
      }

      await client.query(
        `UPDATE users SET failed_logins = 0, locked_until = NULL, updated_at = now()
          WHERE id = $1`,
        [id],
      );

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'employee.unlock',
        entity: 'users',
        entityId: id,
        before: {
          failedLogins: before.failed_logins,
          lockedUntil: before.locked_until ? before.locked_until.toISOString() : null,
        },
        after: { failedLogins: 0, lockedUntil: null },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return {
        ok: true,
        unlocked: wasLocked,
        message: wasLocked
          ? `${before.name} is unlocked and can sign in now with their usual password. ` +
            'If they have forgotten it, they can use Forgot password on the sign-in page.'
          : `${before.name} was not locked, and their count of wrong passwords has been reset.`,
      };
    });
  });

  fastify.get('/owner/employees/:id/compensation', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    return fastify.withTenant(tenant, async (client) => ({
      history: await fetchCompensationHistory(client, id),
    }));
  });

  /** Never an UPDATE — a change appends a row (invariant 5). */
  fastify.post('/owner/employees/:id/compensation', owner, async (req, reply) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const body = CompensationCreateRequest.parse(req.body);
    const who = await actor(req);

    try {
      const compensationId = await fastify.withTenant(tenant, (client) =>
        insertCompensation(client, {
          companyId: tenant.companyId,
          userId: id,
          actorId: who.id,
          actorName: who.name,
          monthlySalary: body.monthlySalary,
          pfPercent: body.pfPercent,
          allowance: body.allowance,
          // Omitted is "by salary", the same as an explicit null (0039).
          overtimeRate: body.overtimeRate ?? null,
          customFields: body.customFields,
          effectiveFrom: body.effectiveFrom,
          note: body.note,
          ip: who.ip,
          userAgent: who.userAgent,
        }),
      );
      return reply.status(201).send({ id: compensationId });
    } catch (err) {
      // Two shapes, one meaning. The upsert refuses a configured row by returning
      // nothing (EffectiveDateTakenError); a genuine race still surfaces as 23505.
      if (
        err instanceof EffectiveDateTakenError ||
        (err as { code?: string }).code === '23505'
      ) {
        throw new AppError(
          409,
          'EFFECTIVE_DATE_TAKEN',
          'A change is already recorded from that date. Pick a different effective date.',
        );
      }
      throw err;
    }
  });

  // -------------------------------------------------------------------------
  // Salary — the roster's pay, and one person's workings
  // -------------------------------------------------------------------------

  /**
   * Every approved employee with what they are owed for the period.
   *
   * Computed per person through the same engine the employee's own screen uses, so an
   * owner and an employee looking at the same month cannot be shown different figures.
   * That is the whole reason this does not aggregate in SQL: a second implementation
   * of the formula would drift from the first, and the drift would surface as a
   * disputed payslip rather than a failing test.
   */
  fastify.get('/owner/salary', owner, async (req) => {
    const { tenant, company } = context(req);
    // Returned alongside the period: the screen's month picker needs the company's own
    // today to know how far forward it may go, and the period's end is not that.
    const today = localDateFor(company.timezone);
    const { from, to } = resolveSalaryRange(req.query as Record<string, string | undefined>, today);

    return fastify.withTenant(tenant, async (client) => {
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

      const { rows: staff } = await client.query<{
        id: string;
        name: string;
        employee_code: string | null;
        department: string | null;
      }>(
        // Everybody who was active at any point in the period, not just today's
        // roster — otherwise the register for a past month quietly omits whoever has
        // left since, and its total is short with nothing to say so.
        `SELECT id, name, employee_code, department
           FROM users WHERE ${activeDuringPeriod(1)}
          ORDER BY employee_code NULLS LAST, name`,
        [from],
      );

      const employees = [];
      for (const person of staff) {
        // Their own week and leave cap (0039), resolved in memory from the cached rules.
        const personal = rulesForUser(rules, person.id);
        const salary = await computeSalary(client, {
          userId: person.id,
          from,
          to,
          weekOffDays: personal.weekOffDays,
          paidLeavePerMonth: personal.paidLeavePerMonth,
          today,
        });

        employees.push({
          id: person.id,
          name: person.name,
          employeeCode: person.employee_code,
          department: person.department,
          // The configured monthly figure — "set salary" — as distinct from what the
          // period actually earned. NULL stays NULL so the roster shows a dash.
          monthlySalary: salary.months[salary.months.length - 1]?.monthlySalary ?? null,
          presentDays: salary.totals.presentDays,
          halfDays: salary.totals.halfDays,
          absentDays: salary.totals.absentDays,
          leaveDays: salary.totals.leaveDays,
          payable: salary.totals.payable,
        });
      }

      return { period: { from, to }, today, employees };
    });
  });

  /**
   * The WHOLE roster's workings in one response — what the downloadable payroll
   * document is built from.
   *
   * A STATIC SEGMENT, and it must stay one: `/owner/salary/:id` sits directly beside
   * it. Fastify's router prefers a static segment over a parametric one, so 'export'
   * can never be read as a user id — but renaming this to anything an id could also
   * be would silently turn every download into a 404.
   *
   * WHY NOT N CALLS FROM THE BROWSER. A year across thirty people is thirty round
   * trips, each re-reading the same rules and the same company row, and any one of
   * them failing leaves a half-built document that still prints. One response is
   * either complete or an error.
   *
   * Same shape per person as `/owner/salary/:id` minus `company`, which is lifted out
   * and sent once: it is identical for every row, and the logo link inside it is a
   * signed URL that has no business being repeated thirty times.
   *
   * It also carries EVERY DAY THAT COST SOMEBODY MONEY, dated and with its reason. A
   * register that says "4 half days" answers the accountant's question and none of the
   * employee's; the same figure broken into four dates with a line of explanation
   * against each is the thing an owner can actually be asked about a month later.
   *
   * `?employees=<id>,<id>` NARROWS IT TO THE PEOPLE TICKED ON THE SCREEN. Here rather
   * than in the browser, which already holds every row, because the grand totals are
   * money: re-adding them client-side would be a second implementation of the sum in
   * floating point, beside a first one that is careful to use Decimal. Absent or empty
   * means the whole roster. It can only ever narrow — the ids are an extra condition on
   * the same tenant-scoped roster query, never a way to name somebody outside it.
   */
  fastify.get('/owner/salary/export', owner, async (req) => {
    const { tenant, company } = context(req);
    const query = req.query as Record<string, string | undefined>;
    const today = localDateFor(company.timezone);
    const { from, to } = resolveSalaryRange(query, today);
    const only = query.employees
      ? query.employees.split(',').map((id) => Uuid.parse(id))
      : null;

    return fastify.withTenant(tenant, async (client) => {
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

      const { rows: staff } = await client.query<{
        id: string;
        name: string;
        employee_code: string | null;
        department: string | null;
        joining_date: string | null;
      }>(
        // The same roster, in the same order, as the table this downloads from — a
        // document that lists people in a different order to the screen it came from
        // reads as a different set of people.
        `SELECT id, name, employee_code, department, joining_date::text AS joining_date
           FROM users WHERE ${activeDuringPeriod(1)}
            AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
          ORDER BY employee_code NULLS LAST, name`,
        [from, only],
      );

      /**
       * Every day in the range that was not a plain working day, with its explanation.
       *
       * ONE QUERY FOR THE WHOLE ROSTER, grouped in memory afterwards. Per employee it
       * would be one more round trip each, on top of the one computeSalary already
       * costs them — and this is the report an owner runs for a year across everybody.
       *
       * WHERE THE REASON COMES FROM depends on the day. Leave already carries the
       * employee's own words on leave_requests, and reprinting the owner's note over
       * the top of them would be putting words in somebody's mouth; so leave shows what
       * was asked for, and everything else shows what the owner wrote. `source` says
       * which, because "sick — hospital appointment" means a different thing signed by
       * the employee than signed by their employer.
       */
      const { rows: exceptions } = await client.query<{
        user_id: string;
        work_date: string;
        day_status: string;
        reason: string | null;
        source: string | null;
      }>(
        // A CORRECTED DAY IS AN EXPLAINED DAY (0033). The owner was made to say why
        // before the status would change, so that sentence stands in wherever they have
        // not written a separate note — second in the COALESCE, behind the note, ahead
        // of anything the employee said. Without it an absence the owner had personally
        // signed for would be counted below as one nobody had accounted for.
        `SELECT a.user_id, a.work_date::text AS work_date, a.day_status::text AS day_status,
                COALESCE(n.reason, a.status_override_reason, l.reason, lr.reason) AS reason,
                CASE WHEN n.reason IS NOT NULL THEN 'owner'
                     WHEN a.status_override_reason IS NOT NULL THEN 'owner'
                     WHEN l.reason IS NOT NULL THEN 'employee'
                     WHEN lr.reason IS NOT NULL THEN 'employee' END AS source
           FROM attendance a
           LEFT JOIN attendance_notes n ON n.attendance_id = a.id
           -- What the person said at the door on the morning they arrived late. LAST in
           -- the COALESCE, so the owner's own note still wins where they have written
           -- one — but a half day nobody got round to annotating now prints the account
           -- that was given at the time rather than a blank. Those blanks are what the
           -- unexplained count below has always been counting.
           LEFT JOIN late_reasons lr ON lr.attendance_id = a.id
           -- The approved request covering this day, if the day is leave. Approved
           -- ranges cannot overlap (the no_overlapping_leave exclusion constraint), so
           -- this can match at most one row and needs no aggregation.
           LEFT JOIN leave_requests l
                  ON a.day_status = 'leave'
                 AND l.user_id = a.user_id
                 AND l.status = 'approved'
                 AND a.work_date BETWEEN l.from_date AND l.to_date
          WHERE a.work_date BETWEEN $1 AND $2
            AND a.day_status IN ('half_day', 'absent', 'leave')
            AND ($3::uuid[] IS NULL OR a.user_id = ANY($3::uuid[]))
          ORDER BY a.work_date`,
        [from, to, only],
      );

      const exceptionsFor = new Map<string, typeof exceptions>();
      for (const day of exceptions) {
        const list = exceptionsFor.get(day.user_id);
        if (list) list.push(day);
        else exceptionsFor.set(day.user_id, [day]);
      }

      let grossTotal = new Decimal(0);
      let pfTotal = new Decimal(0);
      let allowanceTotal = new Decimal(0);
      let overtimeTotal = new Decimal(0);
      let payableTotal = new Decimal(0);
      let anyPayable = false;
      let unconfigured = 0;
      let unexplained = 0;

      const employees = [];
      for (const person of staff) {
        const personal = rulesForUser(rules, person.id);
        const salary = await computeSalary(client, {
          userId: person.id,
          from,
          to,
          weekOffDays: personal.weekOffDays,
          paidLeavePerMonth: personal.paidLeavePerMonth,
          today,
        });

        const days = (exceptionsFor.get(person.id) ?? []).map((day) => ({
          date: day.work_date,
          status: day.day_status,
          reason: day.reason,
          source: day.source,
        }));
        unexplained += days.filter((day) => day.reason === null).length;

        employees.push({
          employee: {
            id: person.id,
            name: person.name,
            employeeCode: person.employee_code,
            department: person.department,
            joiningDate: person.joining_date,
          },
          monthlySalary: salary.months[salary.months.length - 1]?.monthlySalary ?? null,
          exceptions: days,
          from: salary.from,
          to: salary.to,
          /*
           * TOTALS, NOT THE MONTH-BY-MONTH WORKINGS. The register prints one line per
           * person; the twelve month objects behind a year's figure are thirty times
           * that payload for a breakdown no reader of this document ever sees. The
           * workings still exist — `/owner/salary/:id` serves them to the drill-down,
           * which is where somebody goes when they want to check the arithmetic.
           */
          totals: salary.totals,
        });

        grossTotal = grossTotal.plus(salary.totals.grossEarned);
        pfTotal = pfTotal.plus(salary.totals.pfAmount);
        allowanceTotal = allowanceTotal.plus(salary.totals.allowance);
        overtimeTotal = overtimeTotal.plus(salary.totals.overtimePay);
        if (salary.totals.payable === null) {
          unconfigured += 1;
        } else {
          payableTotal = payableTotal.plus(salary.totals.payable);
          anyPayable = true;
        }
      }

      const round2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

      return {
        period: { from, to },
        company: {
          name: company.name,
          companyCode: company.companyCode,
          timezone: company.timezone,
          logoUrl: company.logoKey ? await signPhoto(req, company.logoKey) : null,
        },
        employees,
        totals: {
          headcount: employees.length,
          /*
           * How many of them have no salary set.
           *
           * Printed on the document rather than left to be noticed: a payroll sheet
           * whose grand total quietly omits four people is worse than one that says so,
           * and the dashes in their rows are easy to read past.
           */
          unconfigured,
          /*
           * How many of the listed days still have nobody's account of them.
           *
           * Counted so the document can say so. An owner preparing payroll wants to
           * know they have three absences left to explain BEFORE the sheet is printed
           * and handed over, not while somebody is standing in front of them asking.
           */
          unexplained,
          grossEarned: round2(grossTotal),
          pfAmount: round2(pfTotal),
          allowance: round2(allowanceTotal),
          overtimePay: round2(overtimeTotal),
          // Null, not zero, when NOBODY on the roster has a salary configured (§5.5).
          payable: anyPayable ? round2(payableTotal) : null,
        },
      };
    });
  });

  /**
   * EVERY SLIP AT ONCE — each person's full workings, for the download that prints the
   * payslips four to a sheet, to be cut apart.
   *
   * THE REGISTER IS NOT THIS. `/owner/salary/export` is one document for the owner's
   * file: a row per person and a grand total. This is thirty documents, each for the
   * person named on it, produced in one go because an owner printing payday slips from
   * the drill-down was pressing the same two buttons thirty times. The screen hands
   * over what its table is showing — the ticked people, or everyone — and the same
   * `employees=` narrows it here, so the stack and the screen cannot disagree about who
   * is in it.
   *
   * The shape is `/owner/salary/:id` repeated, with the company block sent once: the
   * screen puts it back on each slip, so a slip in the stack and a slip from the
   * drill-down are drawn by the same component from the same fields and cannot differ.
   */
  fastify.get('/owner/salary/slips', owner, async (req) => {
    const { tenant, company } = context(req);
    const query = req.query as Record<string, string | undefined>;
    const today = localDateFor(company.timezone);
    const { from, to } = resolveSalaryRange(query, today);
    const only = query.employees
      ? query.employees.split(',').map((id) => Uuid.parse(id))
      : null;

    return fastify.withTenant(tenant, async (client) => {
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

      const { rows: staff } = await client.query<{
        id: string;
        name: string;
        employee_code: string | null;
        department: string | null;
        joining_date: string | null;
      }>(
        // The register's roster, in the table's order, so the stack comes out of the
        // printer in the order the screen lists people.
        `SELECT id, name, employee_code, department, joining_date::text AS joining_date
           FROM users WHERE ${activeDuringPeriod(1)}
            AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
          ORDER BY employee_code NULLS LAST, name`,
        [from, only],
      );

      const slips = [];
      for (const person of staff) {
        const personal = rulesForUser(rules, person.id);
        const salary = await computeSalary(client, {
          userId: person.id,
          from,
          to,
          weekOffDays: personal.weekOffDays,
          paidLeavePerMonth: personal.paidLeavePerMonth,
          today,
        });
        slips.push({
          employee: {
            id: person.id,
            name: person.name,
            employeeCode: person.employee_code,
            department: person.department,
            joiningDate: person.joining_date,
          },
          // The month-by-month workings included, unlike the register: a slip is the
          // document that shows the arithmetic, and that is what each of these is.
          ...salary,
        });
      }

      return {
        period: { from, to },
        company: {
          name: company.name,
          companyCode: company.companyCode,
          timezone: company.timezone,
          logoUrl: company.logoKey ? await signPhoto(req, company.logoKey) : null,
          address: await fetchCompanyAddress(client, company.id),
        },
        slips,
      };
    });
  });

  /** One employee's full workings, identical in shape to what they see themselves. */
  fastify.get('/owner/salary/:id', owner, async (req) => {
    const { tenant, company } = context(req);
    const { id } = req.params as { id: string };
    const today = localDateFor(company.timezone);
    const { from, to } = resolveSalaryRange(req.query as Record<string, string | undefined>, today);

    return fastify.withTenant(tenant, async (client) => {
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

      const { rows } = await client.query<{
        name: string;
        employee_code: string | null;
        department: string | null;
        joining_date: string | null;
      }>(
        /*
         * REMOVED PEOPLE ARE INCLUDED HERE, unlike on the roster or the department edit.
         *
         * Keeping the row was the whole argument for making deletion a status: their
         * attendance and their payslips are still the company's records, and a payroll
         * register that can no longer show the workings for somebody who left in March
         * is not a record of March. This is a read, and it is the read that makes the
         * kept data reachable.
         */
        `SELECT name, employee_code, department, joining_date::text AS joining_date
           FROM users WHERE id = $1 AND status IN ('approved','inactive','deleted')`,
        [id],
      );
      if (!rows[0]) {
        throw new AppError(404, 'EMPLOYEE_NOT_FOUND', 'No such employee on this roster.');
      }

      const personal = rulesForUser(rules, id);
      const salary = await computeSalary(client, {
        userId: id,
        from,
        to,
        byDay: true,
        weekOffDays: personal.weekOffDays,
        paidLeavePerMonth: personal.paidLeavePerMonth,
        today,
      });

      return {
        employee: {
          id,
          name: rows[0].name,
          employeeCode: rows[0].employee_code,
          department: rows[0].department,
          joiningDate: rows[0].joining_date,
        },
        company: {
          name: company.name,
          companyCode: company.companyCode,
          timezone: company.timezone,
          // The payslip is a document that leaves the product — printed, saved as a PDF,
          // emailed on. The company's own mark belongs on it.
          logoUrl: company.logoKey ? await signPhoto(req, company.logoKey) : null,
          address: await fetchCompanyAddress(client, company.id),
        },
        ...salary,
      };
    });
  });

  // -------------------------------------------------------------------------
  // §8.5 Attendance
  // -------------------------------------------------------------------------
  fastify.get('/owner/attendance', owner, async (req) => {
    const { tenant, company } = context(req);
    const query = req.query as Record<string, string | undefined>;
    const today = localDateFor(company.timezone);

    /**
     * DEFAULTS TO TODAY, which is a change from §8.5's "the five days before today".
     *
     * The spec's window predates the period filter. With no control on the screen, six
     * days was a reasonable guess at what an owner wanted; now that they can ask for any
     * range, the default should be the question they open the page to ask — who is in
     * today — rather than a span nothing on the screen named. A six-day default also
     * had no honest label in the filter: it was not Month, Year or Today, so the control
     * opened reading "Custom" over a range the owner never chose.
     *
     * `today` is the COMPANY'S local date, from companies.timezone. Any other reading of
     * "today" would show an owner in one zone a day their staff have not worked yet.
     *
     * A period sent by the filter overrides it, and `from > to` is refused rather than
     * quietly returning nothing — an empty table is indistinguishable from "nobody came
     * in", and only one of those is worth acting on.
     */
    const to = query.to ?? today;
    const from = query.from ?? to;
    IsoDate.parse(from);
    IsoDate.parse(to);
    if (from > to) {
      throw new AppError(400, 'BAD_PERIOD', 'The start date must not be after the end date.');
    }

    /*
     * The oldest date still correctable, as an EXCLUSIVE bound — the same comparison
     * app_correction_window_days() makes, written the same way round so the console and
     * the database cannot disagree about the last correctable day.
     */
    const editableFrom = shiftIsoDate(today, -CORRECTION_WINDOW_DAYS);

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query(
        `SELECT a.id, a.user_id, u.employee_code, u.name, u.department,
                a.work_date, a.first_in, a.last_out, a.worked_minutes,
                a.day_status, a.live_status, a.is_late, a.late_by_minutes,
                a.edited_at, a.edit_field, a.edit_old_value, a.edit_new_value,
                a.edit_reason, e.name AS edited_by_name,
                -- The owner's correction of what the day COUNTS as (0033): to what, from
                -- what, who, when and why.
                a.status_override, a.status_override_leave_type, a.status_override_from,
                a.status_override_reason, a.status_override_at,
                so.name AS status_override_by_name,
                -- WHICH KIND OF LEAVE, on a leave day: the correction's own answer first,
                -- then the approved request that produced the day. Asked only of leave
                -- rows (the CASE), so a table of 200 present days runs no subquery.
                CASE WHEN a.day_status = 'leave' THEN
                  COALESCE(a.status_override_leave_type::text,
                           (SELECT l.leave_type::text FROM leave_requests l
                             WHERE l.user_id = a.user_id AND l.status = 'approved'
                               AND a.work_date BETWEEN l.from_date AND l.to_date
                             LIMIT 1))
                END AS leave_type,
                a.overtime_minutes, a.overtime_approved, a.review_reason,
                a.auto_closed_at, a.resolved_at, r.name AS resolved_by_name,
                -- The employee's answer to "what time did you leave?", where one has
                -- been asked for. Joined rather than fetched per row for the same reason
                -- the notes are: it is one row per day and the queue needs all of them.
                cc.id AS claim_id, cc.status AS claim_status, cc.claimed_out,
                cc.note AS claim_note,
                -- What the eye will find, decided HERE rather than by opening every
                -- row: a table of 200 days must not sign 400 photo URLs to draw an
                -- icon. The evidence endpoint does the signing, for one row at a time.
                EXISTS (SELECT 1 FROM punches p
                         WHERE p.attendance_id = a.id AND p.photo_key IS NOT NULL)
                  AS has_photo,
                -- A punch the server could not check against a stored template, or
                -- one taken outside the fence. Surfaced on the row so an owner can
                -- see which days are worth opening.
                EXISTS (SELECT 1 FROM punches p
                         WHERE p.attendance_id = a.id
                           AND (p.face_verified IS DISTINCT FROM true OR p.flagged))
                  AS needs_review,
                -- The owner's account of the day. Joined rather than fetched per row:
                -- it is one short string and the column it fills is on every row, so a
                -- request-per-cell would be 200 round trips to draw one table.
                n.reason AS day_reason, n.updated_at AS reason_at, w.name AS reason_by,
                -- THE EMPLOYEE'S OWN account of arriving late, given at the door when
                -- they checked in. A separate column from the one above and never
                -- merged with it: "the employee said they were at the hospital" and
                -- "the owner said they were at the hospital" are different statements,
                -- and only one of them is the company's position.
                lr.reason AS late_reason, lr.updated_at AS late_reason_at
           FROM attendance a
           JOIN users u ON u.id = a.user_id
           LEFT JOIN users e ON e.id = a.edited_by
           LEFT JOIN users so ON so.id = a.status_override_by
           LEFT JOIN attendance_notes n ON n.attendance_id = a.id
           LEFT JOIN users w ON w.id = n.written_by
           LEFT JOIN late_reasons lr ON lr.attendance_id = a.id
           LEFT JOIN users r ON r.id = a.resolved_by
           LEFT JOIN checkout_claims cc ON cc.attendance_id = a.id
          WHERE a.work_date BETWEEN $1 AND $2
          ORDER BY a.work_date DESC, u.employee_code NULLS LAST, u.name`,
        [from, to],
      );

      return {
        today,
        // Times are rendered in the company's zone, never the browser's.
        timezone: company.timezone,
        period: { from, to },
        /*
         * THE REQUESTER'S OWN open shift — the owner punches from the same card as their
         * staff, so the Live screen needs the same answer the employee console gets. Not
         * one per row: this is about the person holding the phone, not about the table.
         */
        openShift: await openShiftFor(client, tenant.userId),
        rows: rows.map((row) => ({
          id: row.id,
          userId: row.user_id,
          employeeCode: row.employee_code,
          name: row.name,
          department: row.department,
          workDate: row.work_date,
          firstIn: row.first_in ? new Date(row.first_in).toISOString() : null,
          lastOut: row.last_out ? new Date(row.last_out).toISOString() : null,
          workedMinutes: row.worked_minutes,
          dayStatus: row.day_status,
          liveStatus: row.live_status,
          isLate: row.is_late,
          lateByMinutes: row.late_by_minutes,
          /*
           * `editable` is a UI HINT ONLY. The database decides: the edit_recent_only RLS
           * policy rejects anything outside the window, so hiding the control is
           * convenience, not the control.
           *
           * IT USED TO BE `=== today`, and that single day was the wall this whole
           * feature could not be built behind: a check-out forgotten on Thursday evening
           * is discovered on Friday morning, at which point the row was frozen and the
           * owner could see the broken day and do nothing about it. See
           * CORRECTION_WINDOW_DAYS, which must stay in step with 0025.
           */
          editable: row.work_date > editableFrom && row.work_date <= today,
          /** Minutes worked beyond a full day. Zero on any day nobody ended themselves. */
          overtimeMinutes: row.overtime_minutes as number,
          overtimeApproved: row.overtime_approved as boolean,
          /** Why this day is waiting on the owner, or null once it is not. */
          reviewReason: row.review_reason as string | null,
          /** True when the night sweep ended a day nobody ended themselves. */
          autoClosed: row.auto_closed_at !== null,
          resolved: row.resolved_at
            ? {
                by: row.resolved_by_name as string,
                at: new Date(row.resolved_at).toISOString(),
              }
            : null,
          /*
           * The employee's own account of when they left, where the owner asked for one.
           * `pending` with no time is the question having been asked and not yet
           * answered — which is a state worth showing, so the owner does not ask twice.
           */
          claim: row.claim_status
            ? {
                // The id is what the Accept/Reject buttons post to, so it has to travel
                // with the row rather than be looked up again per press.
                id: row.claim_id as string,
                status: row.claim_status as string,
                lastOut: row.claimed_out ? new Date(row.claimed_out).toISOString() : null,
                note: (row.claim_note as string | null) ?? null,
              }
            : null,
          hasPhoto: row.has_photo as boolean,
          needsReview: row.needs_review as boolean,
          /*
           * Null when nobody has written one, which is a state the column renders as an
           * invitation to add one rather than as an empty cell. Every day starts here.
           */
          reason: row.day_reason
            ? {
                text: row.day_reason as string,
                by: row.reason_by as string,
                at: new Date(row.reason_at).toISOString(),
              }
            : null,
          /*
           * Read-only to the owner, and that is deliberate rather than an omission.
           * These are the employee's words about their own day; an employer able to
           * edit them would make the attribution worthless. The owner's answer to a
           * reason they disagree with goes in `reason` above, beside it, signed.
           */
          lateReason: row.late_reason
            ? {
                text: row.late_reason as string,
                at: new Date(row.late_reason_at).toISOString(),
              }
            : null,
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
          /*
           * 'paid' | 'unpaid' | 'sick' on a leave day, null on any other. The Correct
           * drawer needs it to know which of its two leave buttons would change nothing.
           */
          leaveType: (row.leave_type as string | null) ?? null,
          /*
           * Beside `edited` rather than inside it. That one describes a TIME that moved;
           * this is the owner overruling what the times added up to, and a day can carry
           * both — see 0033 for why they do not share columns.
           */
          statusCorrection: row.status_override
            ? {
                to: row.status_override as string,
                leaveType: (row.status_override_leave_type as string | null) ?? null,
                from: row.status_override_from as string,
                by: row.status_override_by_name as string,
                at: new Date(row.status_override_at).toISOString(),
                reason: row.status_override_reason as string,
              }
            : null,
        })),
      };
    });
  });

  /**
   * THE EYE — everything recorded about one day's punches, with the photos signed.
   *
   * A separate request rather than fields on the table, because signing a URL is work
   * per object and the table is 200 rows deep: the list says only WHETHER there is a
   * photo, and this signs the two or three that somebody actually looked at.
   */
  fastify.get('/owner/attendance/:id/evidence', owner, async (req) => {
    const { tenant, company } = context(req);
    const { id } = req.params as { id: string };

    const evidence = await fastify.withTenant(tenant, (client) =>
      fetchAttendanceEvidence(client, {
        attendanceId: id,
        retentionDays: env.PHOTO_RETENTION_DAYS,
      }),
    );
    // RLS returns no row for another company's attendance, so a miss is a 404 either
    // way — and saying which of the two it was would confirm the id exists elsewhere.
    if (!evidence) throw new AppError(404, 'NOT_FOUND', 'No such attendance record.');

    return signEvidence(req, evidence, company.timezone);
  });

  /**
   * Signs every photo on an evidence payload and hands back the console's shape.
   *
   * Sequential rather than Promise.all: there are at most a handful of punches in a
   * day, and signing is CPU-bound HMAC work that gains nothing from being interleaved.
   */
  async function signEvidence(
    req: FastifyRequest,
    evidence: Awaited<ReturnType<typeof fetchAttendanceEvidence>> & object,
    timezone: string,
  ) {
    const punches = [];
    for (const punch of evidence.punches) {
      const { photoKey, ...rest } = punch;
      punches.push({
        ...rest,
        photoUrl: photoKey ? await signPhoto(req, photoKey) : null,
      });
    }

    return {
      attendanceId: evidence.attendanceId,
      employeeName: evidence.employeeName,
      employeeCode: evidence.employeeCode,
      workDate: evidence.workDate,
      dayStatus: evidence.dayStatus,
      timezone,
      /*
       * The enrolled photo travels with the punches on purpose. The question an owner
       * opens this to answer is "is that the same person", and it cannot be answered by
       * looking at the punch photo alone — they need the face it was matched against,
       * side by side, without going to find it on another screen.
       */
      profilePhotoUrl: evidence.profilePhotoKey
        ? await signPhoto(req, evidence.profilePhotoKey)
        : null,
      punches,
    };
  }

  /**
   * §8.5 — editing check-in/check-out times.
   *
   * Today only, and that is enforced by the edit_today_only RLS policy rather than by
   * this handler. A zero-row result here means the database refused, which is exactly
   * what the Phase 8 Definition of Done requires: "editing yesterday's check-in is
   * rejected BY THE DATABASE, not just hidden in the UI".
   *
   * The reason is required by the schema, and edit_* is filled in the same statement
   * so a correction can never exist without its attribution.
   */
  fastify.patch('/owner/attendance/:id', owner, async (req) => {
    const { tenant, company } = context(req);
    const { id } = req.params as { id: string };
    const body = AttendanceEditRequest.parse(req.body);
    const who = await actor(req);

    if (body.firstIn === undefined && body.lastOut === undefined) {
      throw new AppError(400, 'NOTHING_TO_CHANGE', 'Change a check-in or check-out time.');
    }

    const result = await fastify.withTenant(tenant, async (client) => {
      // The rules AS THEY STAND — see rederiveCorrectedDay for why these rather than
      // the row's own snapshot. Cached, so this is not a query on the common path.
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      if (!rules) {
        throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');
      }

      const { rows: before } = await client.query<{
        user_id: string;
        work_date: string;
        first_in: string | null;
        last_out: string | null;
        day_status: string;
        status_override: StatusOverride | null;
      }>(
        `SELECT user_id, work_date, first_in, last_out, day_status, status_override
           FROM attendance WHERE id = $1`,
        [id],
      );
      const previous = before[0];
      // The PERSON'S rules as they stand (0039) — their group's cutoffs, not the floor's.
      const personal = previous ? rulesForUser(rules, previous.user_id) : rules;

      const field = body.firstIn !== undefined ? 'first_in' : 'last_out';
      const oldValue = previous
        ? previous[field] === null
          ? null
          : new Date(previous[field]).toISOString()
        : null;
      const newValue = body.firstIn !== undefined ? body.firstIn : body.lastOut;

      /**
       * THE DAY IS JUDGED AGAIN, and until now it was not.
       *
       * The old statement moved `first_in` and stopped there — `day_status`,
       * `worked_minutes`, `is_late` and `late_by_minutes` kept whatever the original
       * punch had derived. So an owner who corrected a 12:18 arrival to 09:05 was left
       * looking at a row that said 09:05 and HALF DAY, and the half day is what payroll
       * paid. The correction changed the display and not the consequence, which is the
       * one shape of bug this screen must not have: it looks like it worked.
       *
       * These are the post-correction times — what the row will hold once the UPDATE
       * below lands. COALESCE in SQL decides the same thing, but the derivation has to
       * know the answer before the statement runs.
       */
      const correctedFirstIn = body.firstIn ?? previous?.first_in ?? null;
      const correctedLastOut = body.lastOut ?? previous?.last_out ?? null;
      const derived = previous
        ? rederiveCorrectedDay(previous, personal, correctedFirstIn, correctedLastOut)
        : null;

      const { rowCount } = await client.query(
        `UPDATE attendance
            SET first_in = COALESCE($2::timestamptz, first_in),
                last_out = COALESCE($3::timestamptz, last_out),
                -- NULL on a leave, holiday or week-off day, where the correction moves
                -- the time and must leave the standing of the day untouched.
                day_status      = COALESCE($9::day_status,  day_status),
                live_status     = COALESCE($10::live_status, live_status),
                worked_minutes  = COALESCE($11::integer,     worked_minutes),
                is_late         = COALESCE($12::boolean,     is_late),
                late_by_minutes = COALESCE($13::integer,     late_by_minutes),
                -- OVERTIME FOLLOWS THE CORRECTED TIMES, and this is the path that makes
                -- the feature usable at all: "they worked until 01:00" is entered here,
                -- and the minutes have to move with it or the owner has corrected the
                -- display and not the consequence.
                --
                -- The synthesised punches carry no geofence reading, which is correct
                -- rather than a gap: a time the owner typed is trusted because THEY typed
                -- it, not because of where somebody's phone was.
                overtime_minutes = COALESCE($15::integer, overtime_minutes),
                review_reason = CASE WHEN resolved_at IS NOT NULL
                                     THEN review_reason ELSE $16::text END,
                -- Written WITH the status it produced, never apart from it. A row whose
                -- standing came from today's cutoffs must not go on claiming it was
                -- judged by the ones frozen at punch time — that reads as a derivation
                -- bug to anybody who later checks the status against the snapshot.
                rules_snapshot  = COALESCE($14::jsonb,        rules_snapshot),
                edited_by = $4, edited_at = now(), edit_field = $5,
                edit_old_value = $6, edit_new_value = $7, edit_reason = $8,
                updated_at = now()
          WHERE id = $1`,
        [
          id,
          body.firstIn ?? null,
          body.lastOut ?? null,
          who.id,
          field,
          oldValue,
          newValue === null ? null : String(newValue),
          body.reason,
          derived?.dayStatus ?? null,
          derived?.liveStatus ?? null,
          derived?.workedMinutes ?? null,
          derived?.isLate ?? null,
          derived?.lateByMinutes ?? null,
          derived ? JSON.stringify(toRulesSnapshot(personal)) : null,
          derived?.overtimeMinutes ?? null,
          derived?.reviewReason ?? null,
        ],
      );

      const statusChanged =
        derived !== null && previous !== undefined && derived.dayStatus !== previous.day_status;

      if ((rowCount ?? 0) > 0) {
        await writeAudit(client, tenant.companyId, {
          actorId: who.id,
          actorName: who.name,
          actorRole: 'owner',
          action: 'attendance.edit',
          entity: 'attendance',
          entityId: id,
          /*
           * The status travels with the time it followed from. A correction that turns
           * an absence into a present day changes what somebody is paid, and an audit
           * entry recording only the timestamp leaves the reader to re-derive the
           * consequence themselves — from rules that may have moved since.
           */
          before: {
            [field]: oldValue,
            ...(statusChanged ? { day_status: previous.day_status } : {}),
          },
          after: {
            [field]: newValue,
            reason: body.reason,
            ...(statusChanged ? { day_status: derived.dayStatus } : {}),
          },
          ip: who.ip,
          userAgent: who.userAgent,
        });
      }

      return {
        changed: rowCount ?? 0,
        workDate: previous?.work_date ?? null,
        dayStatus: derived?.dayStatus ?? previous?.day_status ?? null,
      };
    });

    if (result.changed === 0) {
      // Either the row is not today's, or it does not exist in this company. Both
      // reach here as zero rows because RLS filters rather than raising.
      throw new AppError(
        403,
        'EDIT_WINDOW_CLOSED',
        `Attendance can be corrected for ${CORRECTION_WINDOW_DAYS} days. This day is ` +
          'older than that, so the record is permanent.',
      );
    }

    // The re-derived standing of the day, so the console can say what the correction
    // actually did rather than only that it saved.
    return { ok: true, dayStatus: result.dayStatus };
  });

  /**
   * Correcting what a day COUNTS as — present, half day, absent or leave — with a reason.
   *
   * NOT THE PATCH ABOVE, and it replaced that one on the console for a reason. Somebody
   * who spent the morning at a client's site arrives at 13:50 and the rules make the day
   * an absence. Fixing that by MOVING THE CHECK-IN means typing an arrival that never
   * happened to get the status that should have — the record ends up wrong about when
   * in order to be right about whether. This states the conclusion and leaves the times,
   * the hours and the lateness exactly as they were recorded.
   *
   * IT IS NOT A ONE-OFF WRITE TO day_status. That column is derived, and the next punch
   * to drain would derive it straight back. The correction is stored (0033) and every
   * path that re-judges a day reads it — see `statusOverride` in deriveDayStatus.
   *
   * IT CUTS BOTH WAYS, which the first version of this deliberately did not: it could
   * only make a day present. An owner also needs to say "that Present was an hour and
   * then they went home", and without it the only route to an honest record was to
   * invent a late check-in. What keeps the downward direction safe is what keeps every
   * correction safe — a required reason, a permanent attribution, the employee being
   * told, and the row saying what it was before.
   *
   * WHAT CAN BE CORRECTED: a day that is present, a half day, absent or leave, to any
   * OTHER of those, inside the correction window. The first two are checked here; the
   * window is edit_recent_only refusing the UPDATE.
   */
  fastify.post('/owner/attendance/:id/status', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const body = AttendanceStatusCorrectionRequest.parse(req.body);
    const leaveType = body.status === 'leave' ? body.leaveType : null;
    const who = await actor(req);

    const result = await fastify.withTenant(tenant, async (client) => {
      const { rows: found } = await client.query<{
        user_id: string;
        work_date: string;
        day_status: string;
        leave_type: string | null;
      }>(
        // The same reading of "which kind of leave" the table shows: the correction's
        // own answer first, then the approved request that produced the day.
        `SELECT a.user_id, a.work_date::text AS work_date, a.day_status::text AS day_status,
                CASE WHEN a.day_status = 'leave' THEN
                  COALESCE(a.status_override_leave_type::text,
                           (SELECT l.leave_type::text FROM leave_requests l
                             WHERE l.user_id = a.user_id AND l.status = 'approved'
                               AND a.work_date BETWEEN l.from_date AND l.to_date
                             LIMIT 1))
                END AS leave_type
           FROM attendance a WHERE a.id = $1`,
        [id],
      );
      const row = found[0];
      // RLS shows no row for another company's attendance, so a miss is a 404 either
      // way — the same answer the evidence route gives, for the same reason.
      if (!row) throw new AppError(404, 'NOT_FOUND', 'No such attendance record.');

      if (!(CORRECTABLE_STATUSES as readonly string[]).includes(row.day_status)) {
        throw new AppError(
          409,
          'NOT_CORRECTABLE',
          `This day is ${STATUS_WORDS[row.day_status] ?? row.day_status}, which is set on ` +
            'the calendar for everybody. It cannot be corrected for one person.',
        );
      }

      /*
       * THE SAME THING IS NOT A CORRECTION. The console switches the button for the
       * current status off; this is the same rule where it cannot be bypassed. Without
       * it "correct present to present" would stamp a reason and a signature on a day
       * nothing happened to, and the employee would be told their record had changed.
       *
       * Leave is the same status in two kinds, so paid-to-unpaid IS a change — it is a
       * day's pay. A leave day whose kind is unknown or 'sick' matches neither button.
       */
      const unchanged =
        row.day_status === body.status && (body.status !== 'leave' || row.leave_type === leaveType);
      if (unchanged) {
        throw new AppError(
          409,
          'ALREADY_THAT_STATUS',
          `This day is already recorded as ${leaveType ? `${leaveType} leave` : STATUS_WORDS[body.status]}.`,
        );
      }

      const { rows: corrected } = await client.query<{ was: string }>(
        `UPDATE attendance
            -- The OLD status: every expression in a SET reads the row as it was, so
            -- this is what the day said the instant before it was corrected, even if
            -- a punch drained between the SELECT above and here.
            SET status_override_from       = day_status,
                day_status                 = $2::day_status,
                status_override            = $2::day_status,
                status_override_leave_type = $3::leave_type,
                status_override_reason     = $4,
                status_override_by         = $5,
                status_override_at         = now(),
                -- 'leave' is a live status too, and it is what takes the punch buttons
                -- off somebody's card. Going INTO leave sets it; coming OUT of leave has
                -- to give the card back, as whatever the day's own times say it is.
                -- Between the other three nothing about the shift has changed.
                live_status = CASE
                  WHEN $2::day_status = 'leave' THEN 'leave'::live_status
                  WHEN live_status = 'leave' THEN
                    CASE WHEN last_out IS NOT NULL THEN 'checked_out'::live_status
                         WHEN first_in IS NOT NULL THEN 'live'::live_status
                         ELSE 'not_started'::live_status END
                  ELSE live_status
                END,
                -- AN ABSENCE AND A LEAVE EARN NO OVERTIME (see deriveOvertime), so a day
                -- corrected to one cannot keep minutes it earned as something else — and
                -- there is nothing left for the review queue to ask about it.
                overtime_minutes = CASE WHEN $2::day_status IN ('absent', 'leave')
                                        THEN 0 ELSE overtime_minutes END,
                overtime_approved = CASE WHEN $2::day_status IN ('absent', 'leave')
                                         THEN false ELSE overtime_approved END,
                review_reason = CASE WHEN $2::day_status IN ('absent', 'leave')
                                          AND resolved_at IS NULL
                                     THEN NULL ELSE review_reason END,
                updated_at = now()
          WHERE id = $1 AND day_status::text = ANY($6::text[])
          RETURNING status_override_from::text AS was`,
        [id, body.status, leaveType, body.reason, who.id, CORRECTABLE_STATUSES],
      );

      const was = corrected[0]?.was;
      if (was) {
        await writeAudit(client, tenant.companyId, {
          actorId: who.id,
          actorName: who.name,
          actorRole: 'owner',
          // Its own action, for the reason attendance.reason.set is one: somebody
          // filtering the trail for days an owner re-judged should not have to read
          // every time correction to find them.
          action: 'attendance.status_corrected',
          entity: 'attendance',
          entityId: id,
          before: {
            day_status: was,
            ...(row.leave_type ? { leaveType: row.leave_type } : {}),
          },
          after: {
            day_status: body.status,
            ...(leaveType ? { leaveType } : {}),
            reason: body.reason,
            workDate: row.work_date,
            userId: row.user_id,
          },
          ip: who.ip,
          userAgent: who.userAgent,
        });
      }

      return { changed: corrected.length, userId: row.user_id, workDate: row.work_date };
    });

    if (result.changed === 0) {
      // The row exists and was correctable a statement ago, so what refused is the
      // policy: the day is outside the window. RLS filters rather than raising.
      throw new AppError(
        403,
        'EDIT_WINDOW_CLOSED',
        `Attendance can be corrected for ${CORRECTION_WINDOW_DAYS} days. This day is ` +
          'older than that, so the record is permanent.',
      );
    }

    /*
     * THE PERSON WHOSE DAY IT IS GETS TOLD, after the commit and never inside it. This
     * is what refreshes their open screen as well as what reaches their phone — see the
     * live seam in push.service. Not sent for the owner's own row: they are the one who
     * just pressed the button.
     */
    if (result.userId !== who.id) {
      void push.notify(
        tenant.companyId,
        [result.userId],
        attendanceCorrectedPush(result.workDate),
      );
    }

    return { ok: true, dayStatus: body.status };
  });

  /**
   * §8.8 — "did they work late, or did they forget?"
   *
   * THE ONE DECISION THIS WHOLE FEATURE EXISTS TO COLLECT.
   *
   * A day with a check-in and no check-out is the same data either way, and nothing
   * downstream can separate the two. So nothing tries: the night sweep parks the day in a
   * state that harms nobody — a full attendance day, zero overtime — and this route is
   * where a person says which it was.
   *
   * FOUR ANSWERS, and the third is the important one:
   *
   *   normal              They left at the usual time. Accepts the safe closure as final.
   *   worked_until        They worked on, and the owner knows until when.
   *   ask                 The owner does NOT know — which is the honest answer most of
   *                       the time, because they were not there at 01:00 and the employee
   *                       was. This sends the question to the person who can answer it.
   *   approve_overtime    A clean on-site overtime day, waved through or refused.
   *   reject_overtime
   *
   * WHY 'ask' DOES NOT RESOLVE THE DAY. Asking is not answering. The row stays in the
   * queue carrying a pending claim, which is also what stops the owner asking twice.
   */
  fastify.post('/owner/attendance/:id/resolve', owner, async (req) => {
    const { tenant, company } = context(req);
    const { id } = req.params as { id: string };
    const body = AttendanceResolveRequest.parse(req.body);
    const who = await actor(req);

    const result = await fastify.withTenant(tenant, async (client) => {
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

      const { rows: found } = await client.query<{
        user_id: string;
        work_date: string;
        first_in: string | null;
        last_out: string | null;
        day_status: string;
        review_reason: string | null;
        rules_snapshot: Record<string, unknown>;
        status_override: StatusOverride | null;
      }>(
        `SELECT user_id, work_date::text AS work_date, first_in, last_out, day_status,
                review_reason, rules_snapshot, status_override
           FROM attendance WHERE id = $1`,
        [id],
      );
      const row = found[0];
      if (!row) throw new AppError(404, 'NOT_FOUND', 'That attendance day was not found.');
      // Their own rules (0039), for the fallbacks and the re-derivation below.
      const personal = rulesForUser(rules, row.user_id);

      if (body.decision === 'ask') {
        if (!row.first_in) {
          throw new AppError(
            409,
            'NOTHING_TO_ASK',
            'There is no check-in on this day, so there is no leaving time to ask about.',
          );
        }
        /*
         * ON CONFLICT, because asking again is a legitimate act — somebody who never
         * answered gets asked a second time, and the question replaces the first rather
         * than sitting beside it. Any earlier ANSWER is cleared with it: a reopened
         * question is one not yet answered, and leaving a stale time attached to a fresh
         * ask is how an old guess gets approved as though it were a new one.
         */
        await client.query(
          `INSERT INTO checkout_claims
             (company_id, attendance_id, user_id, work_date, asked_by, asked_at)
           VALUES (current_setting('app.company_id')::uuid, $1, $2, $3, $4, now())
           ON CONFLICT (attendance_id) DO UPDATE
             SET status = 'pending', claimed_out = NULL, answered_at = NULL,
                 note = NULL, decided_by = NULL, decided_at = NULL, decision_note = NULL,
                 asked_by = $4, asked_at = now(), updated_at = now()`,
          [id, row.user_id, row.work_date, who.id],
        );

        await writeAudit(client, tenant.companyId, {
          actorId: who.id,
          actorName: who.name,
          actorRole: 'owner',
          action: 'attendance.checkout_asked',
          entity: 'attendance',
          entityId: id,
          before: null,
          after: { workDate: row.work_date, userId: row.user_id },
          ip: who.ip,
          userAgent: who.userAgent,
        });

        return { changed: 1, asked: true, userId: row.user_id, workDate: row.work_date };
      }

      /*
       * The remaining four all END the question, and all write the same shape: a settled
       * day, an overtime figure, and an attribution. Only the times and the minutes differ.
       */
      const fullDay =
        Number(row.rules_snapshot?.minFullDayMinutes) || personal.minFullDayMinutes || 480;

      let lastOut: string | null = null;
      let derived: Derived | null = null;
      /** -1 is "leave whatever is recorded alone" — see the CASE in the UPDATE below. */
      let overtimeMinutes = -1;
      let overtimeApproved = false;

      if (body.decision === 'normal') {
        /*
         * A NORMAL DAY, whatever the record currently claims.
         *
         * This is the answer for BOTH shapes of the problem, and the second is the
         * interesting one: a shift the sweep closed has no check-out to argue with, but
         * the 02:00 tap from somebody's bed HAS one — and it is precisely the thing that
         * has to go, because it asserts five hours of work that never happened.
         */
        if (!row.first_in) {
          throw new AppError(
            409,
            'NOTHING_TO_RESOLVE',
            'There is no check-in on this day, so there is no shift to close.',
          );
        }
        lastOut = new Date(new Date(row.first_in).getTime() + fullDay * 60_000).toISOString();
        derived = rederiveCorrectedDay(row, personal, row.first_in, lastOut);
        overtimeMinutes = 0;
      } else if (body.decision === 'worked_until') {
        if (!row.first_in) {
          throw new AppError(
            409,
            'NOTHING_TO_RESOLVE',
            'There is no check-in on this day, so there is nothing to close.',
          );
        }
        if (new Date(body.lastOut).getTime() <= new Date(row.first_in).getTime()) {
          throw new AppError(
            400,
            'BAD_CHECKOUT_TIME',
            'The leaving time has to be after the check-in.',
          );
        }
        lastOut = body.lastOut;
        derived = rederiveCorrectedDay(row, rules, row.first_in, lastOut);
        overtimeMinutes = derived?.overtimeMinutes ?? 0;
        /*
         * The owner has just stated the time themselves. There is nobody left to approve
         * it to, and a second button to agree with what you typed is a queue that never
         * empties.
         */
        overtimeApproved = overtimeMinutes > 0;
      } else if (body.decision === 'approve_overtime') {
        overtimeApproved = true;
      } else {
        /*
         * reject_overtime — the minutes go with the refusal. Left recorded but unapproved
         * they would show up in every total as a number nothing will ever pay.
         */
        overtimeMinutes = 0;
        overtimeApproved = false;
      }

      const { rowCount } = await client.query(
        `UPDATE attendance
            SET last_out         = COALESCE($2::timestamptz, last_out),
                day_status       = COALESCE($3::day_status,  day_status),
                live_status      = COALESCE($4::live_status, live_status),
                worked_minutes   = COALESCE($5::integer,     worked_minutes),
                overtime_minutes = CASE WHEN $6::integer < 0
                                        THEN overtime_minutes ELSE $6::integer END,
                overtime_approved = $7,
                -- The question is answered. It is not erased: review_reason stays, so the
                -- row can still say why somebody had to look at it, and resolved_at is
                -- what takes it out of the queue.
                resolved_at = now(), resolved_by = $8,
                updated_at = now()
          WHERE id = $1`,
        [
          id,
          lastOut,
          derived?.dayStatus ?? null,
          derived ? 'checked_out' : null,
          derived?.workedMinutes ?? null,
          overtimeMinutes,
          overtimeApproved,
          who.id,
        ],
      );

      if ((rowCount ?? 0) > 0) {
        await writeAudit(client, tenant.companyId, {
          actorId: who.id,
          actorName: who.name,
          actorRole: 'owner',
          action: 'attendance.resolve',
          entity: 'attendance',
          entityId: id,
          before: {
            lastOut: row.last_out ? new Date(row.last_out).toISOString() : null,
            reviewReason: row.review_reason,
          },
          after: { decision: body.decision, lastOut, overtimeApproved },
          ip: who.ip,
          userAgent: who.userAgent,
        });
      }

      return { changed: rowCount ?? 0, asked: false, userId: row.user_id, workDate: row.work_date };
    });

    if (result.changed === 0) {
      throw new AppError(
        403,
        'EDIT_WINDOW_CLOSED',
        `Attendance can be corrected for ${CORRECTION_WINDOW_DAYS} days. This day is older ` +
          'than that, so the record is permanent.',
      );
    }

    /*
     * After the transaction, never inside it. A notification about work that then rolled
     * back is worse than no notification at all — see push.service.
     */
    if (result.asked) {
      await push.notify(tenant.companyId, [result.userId], checkoutAskedPush(result.workDate));
    }

    return { ok: true };
  });

  /**
   * The employee has said when they left; the owner agrees or does not.
   *
   * APPROVING APPLIES IT, and that is the whole point of having asked. A claim the owner
   * then has to re-type into the correction form has saved nobody anything — the time
   * lands here exactly as an owner-entered correction would, through the same
   * derivation, signed with the same edit_* attribution, and the day resolves.
   *
   * REJECTING DOES NOT RESOLVE THE DAY. "That is not when you left" is not an answer to
   * "when did they leave": the owner still has to say what the day should be, with the
   * other two buttons. The row therefore stays in the queue on purpose.
   */
  fastify.post('/owner/checkout-claims/:id/decide', owner, async (req) => {
    const { tenant, company } = context(req);
    const { id } = req.params as { id: string };
    const body = CheckoutClaimDecision.parse(req.body);
    const decision = body.decision === 'approve' ? 'approved' : 'rejected';
    const who = await actor(req);

    const result = await fastify.withTenant(tenant, async (client) => {
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

      const { rows: found } = await client.query<{
        attendance_id: string;
        user_id: string;
        work_date: string;
        claimed_out: string | null;
        status: string;
        first_in: string | null;
        day_status: string;
        status_override: StatusOverride | null;
      }>(
        `SELECT c.attendance_id, c.user_id, c.work_date::text AS work_date, c.claimed_out,
                c.status, a.first_in, a.day_status, a.status_override
           FROM checkout_claims c
           JOIN attendance a ON a.id = c.attendance_id
          WHERE c.id = $1`,
        [id],
      );
      const claim = found[0];
      if (!claim) throw new AppError(404, 'NOT_FOUND', 'That question was not found.');
      if (claim.status !== 'pending') {
        throw new AppError(409, 'ALREADY_DECIDED', 'That has already been decided.');
      }
      if (decision === 'approved' && !claim.claimed_out) {
        throw new AppError(
          409,
          'NOT_ANSWERED_YET',
          'They have not said what time they left yet, so there is nothing to accept.',
        );
      }

      await client.query(
        `UPDATE checkout_claims
            SET status = $2::checkout_claim_status, decided_by = $3, decided_at = now(),
                decision_note = $4, updated_at = now()
          WHERE id = $1`,
        [id, decision, who.id, body.note ?? null],
      );

      let applied = false;
      if (decision === 'approved' && claim.claimed_out && claim.first_in) {
        const claimedOut = new Date(claim.claimed_out).toISOString();
        const derived = rederiveCorrectedDay(
          {
            work_date: claim.work_date,
            day_status: claim.day_status,
            status_override: claim.status_override,
          },
          // The employee's own rules (0039), since the day being re-judged is theirs.
          rulesForUser(rules, claim.user_id),
          claim.first_in,
          claimedOut,
        );

        const { rowCount } = await client.query(
          `UPDATE attendance
              SET last_out         = $2::timestamptz,
                  day_status       = COALESCE($3::day_status, day_status),
                  live_status      = 'checked_out',
                  worked_minutes   = COALESCE($4::integer, worked_minutes),
                  overtime_minutes = COALESCE($5::integer, overtime_minutes),
                  -- Approving the TIME approves what follows from it. The owner has just
                  -- accepted this person's account of their own evening; a second button
                  -- to accept its consequence is ceremony.
                  overtime_approved = COALESCE($5::integer, 0) > 0,
                  resolved_at = now(), resolved_by = $6,
                  -- The attribution says a human agreed to a time nobody's phone recorded,
                  -- which is exactly what somebody disputing a payslip is entitled to see.
                  edited_by = $6, edited_at = now(), edit_field = 'last_out',
                  edit_old_value = NULL, edit_new_value = $2::text,
                  edit_reason = 'Accepted the leaving time given by the employee.',
                  updated_at = now()
            WHERE id = $1`,
          [
            claim.attendance_id,
            claimedOut,
            derived?.dayStatus ?? null,
            derived?.workedMinutes ?? null,
            derived?.overtimeMinutes ?? null,
            who.id,
          ],
        );
        applied = (rowCount ?? 0) > 0;
      }

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'attendance.checkout_claim_decided',
        entity: 'checkout_claims',
        entityId: id,
        before: { status: 'pending' },
        after: { status: decision, applied, lastOut: claim.claimed_out },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return { userId: claim.user_id, workDate: claim.work_date };
    });

    await push.notify(
      tenant.companyId,
      [result.userId],
      checkoutClaimDecidedPush(decision, result.workDate),
    );

    return { ok: true };
  });

  /**
   * The reason a day looks the way it does — ANY day, not only today.
   *
   * NOT A CORRECTION, and the separation is the design. PATCH above changes what the
   * record says happened and is bound to today by edit_today_only; this explains what
   * the record already says, and is most useful weeks later, with a payroll register
   * open and four half days to account for.
   *
   * It writes to attendance_notes, which has no time, status or amount column on it.
   * That is what makes "any date" safe: the worst this route can do to a historic day
   * is attach the wrong sentence to it.
   *
   * The INSERT selects company_id and user_id FROM THE ATTENDANCE ROW rather than
   * taking them from the request. An id RLS will not show yields zero rows and a 404;
   * an id from another company cannot be re-pointed at this one.
   */
  fastify.put('/owner/attendance/:id/reason', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const body = AttendanceReasonRequest.parse(req.body);
    const who = await actor(req);

    const saved = await fastify.withTenant(tenant, async (client) => {
      const { rows: existing } = await client.query<{ reason: string }>(
        `SELECT reason FROM attendance_notes WHERE attendance_id = $1`,
        [id],
      );

      const { rows } = await client.query<{
        reason: string;
        updated_at: string;
        work_date: string;
        user_id: string;
      }>(
        `INSERT INTO attendance_notes (company_id, attendance_id, user_id, reason, written_by)
         SELECT a.company_id, a.id, a.user_id, $2, $3
           FROM attendance a
          WHERE a.id = $1
         ON CONFLICT (attendance_id) DO UPDATE
            SET reason = EXCLUDED.reason,
                written_by = EXCLUDED.written_by,
                updated_at = now()
         RETURNING reason, updated_at,
                   (SELECT work_date FROM attendance WHERE id = $1) AS work_date,
                   user_id`,
        [id, body.reason, who.id],
      );

      const row = rows[0];
      if (!row) return null;

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        // Its own action, not attendance.edit: an auditor filtering for corrections
        // must not have to read every note to find out none of them moved a time.
        action: 'attendance.reason.set',
        entity: 'attendance',
        entityId: id,
        before: { reason: existing[0]?.reason ?? null },
        after: { reason: row.reason, workDate: row.work_date, userId: row.user_id },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return row;
    });

    if (!saved) {
      throw new AppError(404, 'NOT_FOUND', 'No such attendance record.');
    }

    return {
      reason: { text: saved.reason, by: who.name, at: new Date(saved.updated_at).toISOString() },
    };
  });

  /**
   * Taking a reason back off a day.
   *
   * Deletable, unlike a correction — and the difference is that a correction records
   * what somebody DID to the record, while this records what somebody SAID about it. A
   * sentence typed against the wrong row is noise, and leaving it struck through on a
   * payslip serves nobody. The audit entry survives the row.
   */
  fastify.delete('/owner/attendance/:id/reason', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const who = await actor(req);

    const removed = await fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{ reason: string }>(
        `DELETE FROM attendance_notes WHERE attendance_id = $1 RETURNING reason`,
        [id],
      );
      if (!rows[0]) return false;

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'attendance.reason.cleared',
        entity: 'attendance',
        entityId: id,
        before: { reason: rows[0].reason },
        after: { reason: null },
        ip: who.ip,
        userAgent: who.userAgent,
      });
      return true;
    });

    /*
     * A 404 only when there was nothing there. Clearing a day that already has no
     * reason is not an error worth a dialog — it is the state the caller asked for.
     */
    if (!removed) return { ok: true, cleared: false };
    return { ok: true, cleared: true };
  });

  /**
   * -------------------------------------------------------------------------
   * Holidays — the days the office is shut.
   * -------------------------------------------------------------------------
   *
   * The table, its RLS and every reader have existed since 0001. Nothing could WRITE
   * one outside the provisioning transaction, which meant a company's holidays were
   * whatever it was seeded with and could never be corrected — and migration 0008
   * records what an unreadable holiday costs: markAbsent marks the entire company
   * absent on a festival, and it surfaces as wrong salaries a month later.
   *
   * WRITES GO THROUGH `app_sees_all_users()`, which is what 0008's split policies
   * require. `owner` on these routes is the authorisation layer; RLS is the boundary.
   */
  fastify.get('/owner/holidays', owner, async (req) => {
    const { tenant } = context(req);
    const { year } = req.query as { year?: string };

    /*
     * A YEAR AT A TIME, because that is the unit a calendar is planned in and it bounds
     * the response without pagination — no company has enough holidays in a year for
     * the count to matter.
     */
    const from = `${/^\d{4}$/.test(year ?? '') ? year : new Date().getUTCFullYear()}-01-01`;
    const to = `${from.slice(0, 4)}-12-31`;

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query(
        `SELECT h.id, h.holiday_date::text AS date, h.name, h.holiday_type, h.is_paid,
                -- What is already recorded on that day. The screen needs it to say
                -- whether adding this holiday changes anything that has happened.
                (SELECT count(*) FROM attendance a WHERE a.work_date = h.holiday_date)
                  AS recorded_days
           FROM holidays h
          WHERE h.holiday_date BETWEEN $1 AND $2
          ORDER BY h.holiday_date`,
        [from, to],
      );

      return {
        year: from.slice(0, 4),
        holidays: rows.map((row) => ({
          id: row.id,
          date: row.date,
          name: row.name,
          holidayType: row.holiday_type,
          isPaid: row.is_paid,
          recordedDays: Number(row.recorded_days),
        })),
      };
    });
  });

  /**
   * Add one, or rename the one already on that date.
   *
   * UPSERT ON THE DATE rather than POST-then-409. `UNIQUE (company_id, holiday_date)`
   * has always said a day has at most one holiday, so "create" and "rename" are the
   * same intent expressed twice — and an owner correcting a typo should not first have
   * to discover that the way to do it is to delete the day and add it back.
   */
  fastify.put('/owner/holidays/:date', owner, async (req) => {
    const { tenant } = context(req);
    const { date } = req.params as { date: string };
    IsoDate.parse(date);
    const body = HolidayUpsertRequest.parse(req.body);
    const who = await actor(req);

    const saved = await fastify.withTenant(tenant, async (client) => {
      const { rows: existing } = await client.query<{
        name: string;
        holiday_type: string;
        is_paid: boolean;
      }>(
        `SELECT name, holiday_type, is_paid FROM holidays WHERE holiday_date = $1`,
        [date],
      );

      const { rows } = await client.query(
        `INSERT INTO holidays (company_id, holiday_date, name, holiday_type, is_paid)
         VALUES ($1, $2, $3, $4::holiday_type, $5)
         ON CONFLICT (company_id, holiday_date) DO UPDATE
            SET name = EXCLUDED.name,
                holiday_type = EXCLUDED.holiday_type,
                is_paid = EXCLUDED.is_paid
         RETURNING id, holiday_date::text AS date, name, holiday_type, is_paid`,
        [tenant.companyId, date, body.name, body.holidayType, body.isPaid],
      );

      const row = rows[0];

      /*
       * How many days are already recorded on this date — returned so the console can
       * say what the change did and did not touch. Adding a holiday is PROSPECTIVE for
       * attendance: rows already derived keep their status, and nothing here rewrites
       * them (invariant 4). It is RETROSPECTIVE for pay, because the payroll engine
       * reads holidays live. Those two facts together are the thing an owner has to be
       * told, and they cannot be inferred from a 200.
       */
      const { rows: affected } = await client.query<{ count: string }>(
        `SELECT count(*) AS count FROM attendance WHERE work_date = $1`,
        [date],
      );

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: existing[0] ? 'holiday.update' : 'holiday.create',
        entity: 'holidays',
        entityId: row.id,
        before: existing[0]
          ? {
              date,
              name: existing[0].name,
              holidayType: existing[0].holiday_type,
              isPaid: existing[0].is_paid,
            }
          : null,
        after: {
          date,
          name: body.name,
          holidayType: body.holidayType,
          isPaid: body.isPaid,
        },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return {
        holiday: {
          id: row.id,
          date: row.date,
          name: row.name,
          holidayType: row.holiday_type,
          isPaid: row.is_paid,
          recordedDays: Number(affected[0]?.count ?? 0),
        },
      };
    });

    // After the commit: the strip names a holiday within two days of it.
    noticesChanged(tenant.companyId);
    return saved;
  });

  fastify.delete('/owner/holidays/:date', owner, async (req) => {
    const { tenant } = context(req);
    const { date } = req.params as { date: string };
    IsoDate.parse(date);
    const who = await actor(req);

    const result = await fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{ id: string; name: string }>(
        `DELETE FROM holidays WHERE holiday_date = $1 RETURNING id, name`,
        [date],
      );

      const removed = rows[0];
      // Removing a day that is not a holiday is the state the caller asked for, not an
      // error — the same reasoning as clearing an attendance reason that was never set.
      if (!removed) return { ok: true, removed: false };

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'holiday.delete',
        entity: 'holidays',
        entityId: removed.id,
        before: { date, name: removed.name },
        after: null,
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return { ok: true, removed: true };
    });

    if (result.removed) noticesChanged(tenant.companyId);
    return result;
  });

  /**
   * -------------------------------------------------------------------------
   * Announcements — the noticeboard, and who has read what.
   * -------------------------------------------------------------------------
   *
   * THE COUNT IS THE FEATURE. Every row comes back with how many of the people it was
   * addressed to have opened it, because "did they see it?" is the first thing anybody
   * asks after posting one. The receipts themselves are written by the READER and only
   * the reader — 0018's `self_marks` — so the number on this screen is evidence rather
   * than the owner's own claim.
   */
  fastify.get('/owner/announcements', owner, async (req) => {
    const { tenant, company } = context(req);
    const today = localDateFor(company.timezone);

    return fastify.withTenant(tenant, async (client) => {
      /*
       * ONE QUERY FOR THE BOARD AND ITS COUNTS. The obvious shape — a list, then a
       * receipt count per row — is a round trip per notice on a screen that opens with
       * all of them. Both counts are scalar subqueries against indexed keys.
       *
       * `audience_size` is the denominator and it is not a stored number: for a notice
       * to everyone it is the roster AS IT STANDS, so somebody approved this morning
       * makes it 13 of 13 rather than leaving a stale 12 on last week's notice.
       */
      const { rows } = await client.query(
        /*
         * THE ROSTER COUNT IS COMPUTED ONCE, not once per row. It was a scalar subquery
         * inside the CASE, which is the same `count(*)` over `users` repeated for every
         * company-wide notice on the board — twenty identical answers to draw twenty
         * denominators. A CTE cross-joined in states the intent as well as the saving:
         * there is one roster, and every "of 12" on this screen is the same 12.
         */
        `WITH roster AS (SELECT count(*) AS size FROM users WHERE status = 'approved')
         SELECT a.id, a.title, a.body, a.audience::text AS audience, a.urgent,
                a.starts_on::text AS starts_on, a.ends_on::text AS ends_on,
                a.updated_at, u.name AS written_by,
                (SELECT count(*) FROM announcement_reads r
                  WHERE r.announcement_id = a.id) AS seen_count,
                CASE
                  WHEN a.audience = 'everyone' THEN roster.size
                  ELSE (SELECT count(*) FROM announcement_recipients ar
                         WHERE ar.announcement_id = a.id)
                END AS audience_size
           FROM announcements a
           CROSS JOIN roster
           JOIN users u ON u.id = a.written_by
          -- Live ones first, then the expired, each newest first: the board is read
          -- top-down and what is still running is what somebody came here for.
          ORDER BY (a.ends_on >= $1) DESC, a.starts_on DESC, a.created_at DESC`,
        [today],
      );

      return {
        today,
        announcements: rows.map((row) => ({
          id: row.id,
          title: row.title,
          body: row.body,
          audience: row.audience,
          urgent: row.urgent,
          startsOn: row.starts_on,
          endsOn: row.ends_on,
          writtenBy: row.written_by,
          updatedAt: new Date(row.updated_at).toISOString(),
          // Not yet started, running, or over — decided here against the COMPANY'S
          // today, so a console open in another zone cannot disagree with the board.
          live: row.starts_on <= today && row.ends_on >= today,
          expired: row.ends_on < today,
          seenCount: Number(row.seen_count),
          audienceSize: Number(row.audience_size),
        })),
      };
    });
  });

  /**
   * Who has actually read one — the names behind the count.
   *
   * A SEPARATE REQUEST, opened on demand. The list screen needs two integers per row;
   * this needs a roster join per notice, and fetching it for every row to fill a drawer
   * nobody pressed is the same mistake the attendance table avoids with its eye icon.
   *
   * It returns the people who have NOT read it as well, which is the half an owner acts
   * on: "seen by 7 of 12" is a fact, and the other five names are a to-do list.
   */
  fastify.get('/owner/announcements/:id/readers', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };

    return fastify.withTenant(tenant, async (client) => {
      const { rows: found } = await client.query<{ audience: string }>(
        `SELECT audience::text AS audience FROM announcements WHERE id = $1`,
        [id],
      );
      if (!found[0]) throw new AppError(404, 'NOT_FOUND', 'No such announcement.');

      const { rows } = await client.query(
        /*
         * The audience, left-joined to its receipts. `WHERE` picks the roster for a
         * notice to everyone and the named list otherwise — one query rather than a
         * branch in JavaScript that would drift between the two shapes.
         */
        `SELECT u.id, u.name, u.employee_code, r.read_at
           FROM users u
           LEFT JOIN announcement_reads r
                  ON r.announcement_id = $1 AND r.user_id = u.id
          WHERE u.status = 'approved'
            AND ($2 = 'everyone'
                 OR EXISTS (SELECT 1 FROM announcement_recipients ar
                             WHERE ar.announcement_id = $1 AND ar.user_id = u.id))
          ORDER BY r.read_at NULLS FIRST, u.employee_code NULLS LAST, u.name`,
        [id, found[0].audience],
      );

      return {
        readers: rows.map((row) => ({
          id: row.id,
          name: row.name,
          employeeCode: row.employee_code,
          readAt: row.read_at ? new Date(row.read_at).toISOString() : null,
        })),
      };
    });
  });

  /**
   * Posting one.
   *
   * The window defaults to today through a week today. A notice with no end is one that
   * stays on the board until somebody remembers it, and the top of the list becomes
   * archaeology — which is the state every office pinboard is already in.
   */
  fastify.post('/owner/announcements', owner, async (req, reply) => {
    const { tenant, company } = context(req);
    const body = AnnouncementUpsertRequest.parse(req.body);
    const who = await actor(req);
    const today = localDateFor(company.timezone);

    const startsOn = body.startsOn ?? today;

    const created = await fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        // `$3::date + 7` rather than a date computed in JavaScript: the default is
        // relative to the notice's own start, and date arithmetic belongs where dates
        // are a type rather than where they are a string with a timezone attached.
        `INSERT INTO announcements
           (company_id, title, body, audience, urgent, starts_on, ends_on, written_by)
         VALUES ($1, $2, $3, $4::announcement_audience, $5, $6::date,
                 COALESCE($7::date, $6::date + 7), $8)
         RETURNING id`,
        [
          tenant.companyId,
          body.title,
          body.body,
          body.audience,
          body.urgent,
          startsOn,
          body.endsOn ?? null,
          who.id,
        ],
      );

      // Checked rather than asserted: an INSERT ... RETURNING that produced no row
      // means the WITH CHECK refused it, and a `!` here would turn that into a
      // TypeError several lines later instead of the refusal it actually was.
      const id = rows[0]?.id;
      if (!id) throw new AppError(403, 'NOT_PERMITTED', 'The notification could not be saved.');

      await replaceRecipients(client, tenant.companyId, id, body);

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'announcement.create',
        entity: 'announcements',
        entityId: id,
        before: null,
        after: {
          title: body.title,
          audience: body.audience,
          urgent: body.urgent,
          recipients: body.audience === 'chosen' ? body.recipientIds.length : null,
        },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      /**
       * WHOSE PHONE THIS SHOULD BUZZ — resolved here, and only for an URGENT notice.
       *
       * A board where every notice interrupts every phone is a board whose notifications
       * get switched off within a week, and then the burst pipe does not reach anybody
       * either. Urgency is already the flag that decides whether a notice takes the strip
       * across the top of the console (see /me/notices), so this is the same rule applied
       * to the same judgement rather than a second one that could disagree with it.
       *
       * Read back from `announcement_recipients` rather than from `body.recipientIds`,
       * because replaceRecipients filters those ids through `users` — an id for somebody
       * who is not on this roster never becomes a row, and it must not become a
       * notification either. `status = 'approved'` excludes a pending account, who has no
       * console to open the notice in.
       *
       * `u.id <> writer` for the same reason the bell excludes it: a notification for
       * words you have just typed is one that teaches people to ignore the channel.
       */
      const recipients = body.urgent
        ? (
            await client.query<{ id: string }>(
              `SELECT u.id
                 FROM users u
                WHERE u.status = 'approved'
                  AND u.id <> $2
                  AND ($3 = 'everyone'
                       OR EXISTS (SELECT 1 FROM announcement_recipients ar
                                   WHERE ar.announcement_id = $1 AND ar.user_id = u.id))`,
              [id, who.id, body.audience],
            )
          ).rows.map((row) => row.id)
        : [];

      return { id, recipients };
    });

    if (created.recipients.length > 0) {
      void push.notify(
        tenant.companyId,
        created.recipients,
        announcementPush(body.title, body.body, who.name),
      );
    } else {
      /*
       * NOT URGENT, so no phone buzzes — and the bell on every open console should
       * still count it. `push.notify` above announces the urgent case by itself; this is
       * the same signal for the notice that was deliberately kept quiet.
       */
      live.publish({
        companyId: tenant.companyId,
        to: body.audience === 'everyone' ? 'everyone' : body.recipientIds,
        topic: 'notices',
      });
    }

    return reply.status(201).send({ id: created.id });
  });

  /**
   * Editing one — AND WHAT IT DOES TO THE RECEIPTS.
   *
   * A receipt records "this person saw THESE WORDS". If "office shut Friday" quietly
   * becomes "office shut Monday" with twelve receipts still attached, the board is now
   * asserting something false about twelve people — and the owner would act on it.
   *
   * So a change to the TITLE OR BODY clears them and the notice goes back to unread for
   * everyone. A change to the dates, the urgency or the audience does not: extending a
   * notice by two days is not a new thing to have read, and resetting on it would train
   * people to ignore a board that keeps re-flagging notices they have already seen.
   *
   * Changing the AUDIENCE does not reset either, but it does re-point the list — anyone
   * added now has no receipt, which is already the truth about them.
   */
  fastify.patch('/owner/announcements/:id', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const body = AnnouncementUpsertRequest.parse(req.body);
    const who = await actor(req);

    const result = await fastify.withTenant(tenant, async (client) => {
      const { rows: before } = await client.query<{
        title: string;
        body: string;
        audience: string;
        urgent: boolean;
        starts_on: string;
        ends_on: string;
      }>(
        `SELECT title, body, audience::text AS audience, urgent,
                starts_on::text AS starts_on, ends_on::text AS ends_on
           FROM announcements WHERE id = $1`,
        [id],
      );

      const previous = before[0];
      if (!previous) return null;

      const { rows } = await client.query<{ starts_on: string; ends_on: string }>(
        `UPDATE announcements
            SET title = $2, body = $3, audience = $4::announcement_audience,
                urgent = $5,
                starts_on = COALESCE($6::date, starts_on),
                ends_on = COALESCE($7::date, ends_on),
                written_by = $8, updated_at = now()
          WHERE id = $1
         RETURNING starts_on::text AS starts_on, ends_on::text AS ends_on`,
        [
          id,
          body.title,
          body.body,
          body.audience,
          body.urgent,
          body.startsOn ?? null,
          body.endsOn ?? null,
          who.id,
        ],
      );
      if (!rows[0]) return null;

      await replaceRecipients(client, tenant.companyId, id, body);

      const rewritten = previous.title !== body.title || previous.body !== body.body;
      let cleared = 0;
      if (rewritten) {
        const { rowCount } = await client.query(
          `DELETE FROM announcement_reads WHERE announcement_id = $1`,
          [id],
        );
        cleared = rowCount ?? 0;
      }

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'announcement.update',
        entity: 'announcements',
        entityId: id,
        before: {
          title: previous.title,
          body: previous.body,
          audience: previous.audience,
          urgent: previous.urgent,
        },
        // The reset is recorded, because it destroys evidence: without this line the
        // audit trail would show an edit and give no account of the receipts that
        // vanished with it.
        after: { title: body.title, audience: body.audience, urgent: body.urgent, receiptsCleared: cleared },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return { cleared, rewritten };
    });

    if (!result) throw new AppError(404, 'NOT_FOUND', 'No such announcement.');

    // To everyone rather than the new audience: somebody just taken OFF the list is
    // exactly the person whose strip has to change.
    noticesChanged(tenant.companyId);

    /*
     * The console says what the edit did to the receipts rather than only that it
     * saved — an owner who has just reset twelve of them should be told so on the spot,
     * not discover it when the count reads zero.
     */
    return { ok: true, receiptsCleared: result.cleared, rewritten: result.rewritten };
  });

  fastify.delete('/owner/announcements/:id', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const who = await actor(req);

    const removed = await fastify.withTenant(tenant, async (client) => {
      // Recipients and receipts go with it, by ON DELETE CASCADE. That is right for a
      // notice being withdrawn: a receipt for something nobody can read any more is a
      // record about nothing, and the audit row below survives all of it.
      const { rows } = await client.query<{ title: string }>(
        `DELETE FROM announcements WHERE id = $1 RETURNING title`,
        [id],
      );
      if (!rows[0]) return false;

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'announcement.delete',
        entity: 'announcements',
        entityId: id,
        before: { title: rows[0].title },
        after: null,
        ip: who.ip,
        userAgent: who.userAgent,
      });
      return true;
    });

    if (removed) noticesChanged(tenant.companyId);

    // Taking down a notice that is already gone is the state the caller asked for.
    return { ok: true, removed };
  });

  /**
   * -------------------------------------------------------------------------
   * Leaderboard — ranking a month, and the record of who was recognised.
   * -------------------------------------------------------------------------
   *
   * THE RANKING IS DERIVED, THE AWARD IS NOT. This route recomputes the table from
   * attendance every time it is asked, so a correction lands in it immediately; the
   * award below is a decision somebody made on a day and is stored as one. See 0020 for
   * why those must not be the same thing.
   *
   * The arithmetic lives in leaderboard.service.ts and takes every input as an argument
   * — this route's whole job is to count the days honestly and hand them over.
   */
  fastify.get('/owner/leaderboard', owner, async (req) => {
    const { tenant, company } = context(req);
    const query = req.query as Record<string, string | undefined>;

    /*
     * A MONTH, not an arbitrary range. An award is monthly, the wall calendar is
     * monthly, and a leaderboard for "the 3rd to the 19th" is a number nobody can act
     * on. Defaulted to the company's current month — in the company's zone, because a
     * console open in another one must not open on a month the office has not had.
     */
    const today = localDateFor(company.timezone);
    // Narrowed rather than asserted: the regex already proves the string is there,
    // but a `!` says that to the reader in the one notation the codebase forbids.
    const asked = query.month;
    const month = asked && /^\d{4}-\d{2}$/.test(asked) ? asked : today.slice(0, 7);
    const from = `${month}-01`;
    const to = endOfMonth(from);

    const rules = await fastify.withTenant(tenant, (client) =>
      loadRules(client, rulesCache, tenant.companyId, company.timezone),
    );
    if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

    return fastify.withTenant(tenant, async (client) => {
      /**
       * ONE QUERY FOR THE WHOLE ROSTER, counted in the database.
       *
       * The obvious shape is a query per employee, which on a thirty-person company is
       * thirty round trips to draw one table — the same mistake the payroll export
       * avoids. Every count below is a FILTER over one scan of the month.
       *
       * `joining_date` bounds the range PER PERSON: somebody who started on the 20th is
       * measured against the days from the 20th, not the whole month. Without that a new
       * hire's first month is a wall of absences they could not have attended.
       */
      const { rows } = await client.query<{
        user_id: string;
        name: string;
        employee_code: string | null;
        department: string | null;
        present_days: string;
        half_days: string;
        absent_days: string;
        leave_days: string;
        late_days: string;
        worked_minutes: string;
        joining_date: string | null;
        photo_key: string | null;
      }>(
        `SELECT u.id AS user_id, u.name, u.employee_code, u.department,
                u.joining_date::text AS joining_date, u.photo_key,
                count(*) FILTER (WHERE a.day_status = 'present')   AS present_days,
                count(*) FILTER (WHERE a.day_status = 'half_day')  AS half_days,
                count(*) FILTER (WHERE a.day_status = 'absent')    AS absent_days,
                count(*) FILTER (WHERE a.day_status = 'leave')     AS leave_days,
                -- Late is a column on the row, frozen with the rules that judged it
                -- (invariant 4) — recomputing it here against today's cutoff would
                -- re-rank a past month every time the owner edited the rules.
                count(*) FILTER (WHERE a.is_late)                  AS late_days,
                COALESCE(sum(a.worked_minutes), 0)                 AS worked_minutes
           FROM users u
           LEFT JOIN attendance a
                  ON a.user_id = u.id AND a.work_date BETWEEN $1 AND $2
          WHERE u.status = 'approved'
          GROUP BY u.id, u.name, u.employee_code, u.department, u.joining_date,
                   u.photo_key
          ORDER BY u.name`,
        [from, to],
      );

      /*
       * Working days in the range, from the company's own rules — the same week-off set
       * and holiday list every other calculation uses, so the leaderboard's denominator
       * and the payroll register's agree.
       */
      const { rows: holidays } = await client.query<{ holiday_date: string }>(
        `SELECT holiday_date::text AS holiday_date FROM holidays
          WHERE holiday_date BETWEEN $1 AND $2`,
        [from, to],
      );
      const holidayDates = new Set(holidays.map((h) => h.holiday_date));

      const workingDaysFrom = (start: string): number => {
        let count = 0;
        for (let day = new Date(`${start}T00:00:00Z`); ; day.setUTCDate(day.getUTCDate() + 1)) {
          const iso = day.toISOString().slice(0, 10);
          if (iso > to) break;
          if (rules.weekOffDays.includes(localDayOfWeek(iso))) continue;
          if (holidayDates.has(iso)) continue;
          count += 1;
        }
        return count;
      };

      const ranked = rankAll(
        rows.map((row) => {
          /*
           * The range starts at whichever is later: the month, or the day they joined.
           * `joining_date` is a calendar day and compares as a string here for the same
           * reason it does everywhere else in this codebase — '2026-07-20' > '2026-07-01'
           * is a fact about the calendar, not about any timezone.
           */
          const start =
            row.joining_date && row.joining_date > from ? row.joining_date : from;

          const leaveDays = Number(row.leave_days);

          return {
            userId: row.user_id,
            name: row.name,
            employeeCode: row.employee_code,
            department: row.department,
            /*
             * APPROVED LEAVE COMES OUT OF WHAT WAS EXPECTED. It is not scored as a miss
             * and it is not scored as attendance — those days simply are not part of
             * what this person was asked to work. An award that costs somebody for
             * taking leave the owner approved is worse than no award.
             */
            expectedDays: Math.max(0, workingDaysFrom(start) - leaveDays),
            presentDays: Number(row.present_days),
            halfDays: Number(row.half_days),
            absentDays: Number(row.absent_days),
            leaveDays,
            lateDays: Number(row.late_days),
            workedMinutes: Number(row.worked_minutes),
            fullDayMinutes: rules.minFullDayMinutes,
          };
        }),
      );

      const { rows: awards } = await client.query<{
        id: string;
        month: string;
        title: string;
        note: string | null;
        score: string | null;
        name: string;
        user_id: string;
        awarded_at: string;
        awarded_by_name: string;
      }>(
        `SELECT aw.id, aw.month::text AS month, aw.title, aw.note, aw.score,
                aw.user_id, u.name, aw.awarded_at, g.name AS awarded_by_name
           FROM awards aw
           JOIN users u ON u.id = aw.user_id
           JOIN users g ON g.id = aw.awarded_by
          ORDER BY aw.month DESC, aw.title`,
      );

      /**
       * PHOTOS FOR THE TOP THREE, AND NOBODY ELSE.
       *
       * Signing is per-object work against storage, and this table is the whole roster —
       * signing every row would be thirty round trips to draw a page that shows three
       * faces. The podium is the only place a photo appears; the list below it is an ID,
       * a name and a score, so a link for row nineteen would be minted, never used, and
       * expired five minutes later.
       *
       * `signPhoto` never throws — an unsignable photo costs that face its thumbnail
       * and falls back to initials, which is the same state somebody with no photo on
       * file gets. That is why this can run in parallel without a catch: there are at
       * most three calls and none of them can reject.
       */
      const keys = new Map(rows.map((row) => [row.user_id, row.photo_key]));
      /*
       * `?top=5` is the dashboard asking for its short list. It is cut AFTER the ranking,
       * so the five on the dashboard are the first five here and can never disagree.
       */
      const top = /^\d{1,3}$/.test(query.top ?? '') ? Number(query.top) : ranked.length;
      const withPhotos = await Promise.all(
        ranked.slice(0, top).map(async (row, index) => {
          const key = index < 3 && row.ranked ? keys.get(row.userId) : null;
          return { ...row, photoUrl: key ? await signPhoto(req, key) : null };
        }),
      );

      return {
        month,
        period: { from, to },
        /** So the screen can say what a full day is here rather than assuming eight. */
        fullDayMinutes: rules.minFullDayMinutes,
        minRankedDays: MIN_RANKED_DAYS,
        weights: WEIGHTS,
        rows: withPhotos,
        awards: awards.map((row) => ({
          id: row.id,
          month: row.month.slice(0, 7),
          title: row.title,
          note: row.note,
          score: row.score === null ? null : Number(row.score),
          userId: row.user_id,
          name: row.name,
          awardedAt: new Date(row.awarded_at).toISOString(),
          awardedBy: row.awarded_by_name,
        })),
      };
    });
  });

  /**
   * Giving one.
   *
   * The score is stored WITH the award, and never recomputed — see 0020. It is not what
   * decides anything later; it is the figure the owner was looking at when they made the
   * call, kept so the decision can be read in its own context a year on.
   */
  fastify.post('/owner/leaderboard/awards', owner, async (req, reply) => {
    const { tenant } = context(req);
    const body = AwardCreateRequest.parse(req.body);
    const who = await actor(req);

    const created = await fastify.withTenant(tenant, async (client) => {
      try {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO awards (company_id, month, user_id, title, note, score, awarded_by)
           VALUES ($1, ($2 || '-01')::date, $3, $4, $5, $6, $7)
           RETURNING id`,
          [
            tenant.companyId,
            body.month,
            body.userId,
            body.title,
            body.note ?? null,
            body.score ?? null,
            who.id,
          ],
        );
        return rows[0]?.id ?? null;
      } catch (err) {
        /*
         * UNIQUE (company_id, month, title). One winner per award per month is the
         * point of the constraint, and an owner who has changed their mind should be
         * told to withdraw the first one rather than quietly ending up with two.
         */
        if ((err as { code?: string }).code === '23505') {
          throw new AppError(
            409,
            'AWARD_ALREADY_GIVEN',
            'That award has already been given for this month. Withdraw it first if you ' +
              'want to give it to somebody else.',
          );
        }
        /* 23503 is the foreign key: an id that is not on this company's roster. */
        if ((err as { code?: string }).code === '23503') {
          throw new AppError(404, 'NOT_FOUND', 'That employee is not on the roster.');
        }
        throw err;
      }
    });

    if (!created) throw new AppError(500, 'INTERNAL_ERROR', 'The award could not be saved.');

    await fastify.withTenant(tenant, (client) =>
      writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'award.give',
        entity: 'awards',
        entityId: created,
        before: null,
        after: { month: body.month, title: body.title, userId: body.userId },
        ip: who.ip,
        userAgent: who.userAgent,
      }),
    );

    return reply.status(201).send({ id: created });
  });

  fastify.delete('/owner/leaderboard/awards/:id', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const who = await actor(req);

    const removed = await fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{ title: string; month: string; user_id: string }>(
        `DELETE FROM awards WHERE id = $1
         RETURNING title, month::text AS month, user_id`,
        [id],
      );
      if (!rows[0]) return false;

      /*
       * Withdrawable, unlike a leave decision — and the difference is who it is about.
       * A decision recorded against somebody's pay must survive being regretted; an
       * award given to the wrong person is a mistake that should be correctable, and
       * leaving it standing helps nobody. The audit row survives it either way.
       */
      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'award.withdraw',
        entity: 'awards',
        entityId: id,
        before: { month: rows[0].month, title: rows[0].title, userId: rows[0].user_id },
        after: null,
        ip: who.ip,
        userAgent: who.userAgent,
      });
      return true;
    });

    return { ok: true, removed };
  });

  /**
   * -------------------------------------------------------------------------
   * Permissions — accounts that can look at this console and change nothing.
   * -------------------------------------------------------------------------
   *
   * WHAT THIS REPLACES is sharing the owner's password, which is what people do when
   * a supervisor needs to see a rota. That shares everything — salaries, the roster,
   * the power to correct attendance — and leaves an audit trail saying the owner did
   * it. A delegate is named, scoped to screens, second-factored, and changes only the
   * screens they were given change access to — under their own name in the audit trail.
   *
   * `delegates` is owner-only at the database (0019), so a delegate cannot read this
   * screen even if somebody grants them every area on the list: the access-control
   * configuration is not one of the things being delegated.
   */
  /**
   * "That address already has a viewing account" — the one refusal a delegate's email
   * can meet, on creating an account and on moving one to a new address.
   *
   * ONE ADDRESS HOLDS ONE VIEWING ACCOUNT across the whole platform (0034): the sign-in
   * form asks for an email and a password and nothing else, so the address alone has to
   * name exactly one account. The rule is delegate_directory's primary key; this is only
   * the sentence for it.
   *
   * IT DOES NOT SAY WHERE the other account is, and must not. Most of the time it is in
   * this owner's own list, where they can see it. When it is not, "in use at another
   * company" would be this route confirming a fact about somebody else's tenant — so
   * the wording is the same in both cases and names only what to do next.
   */
  const delegateEmailTaken = () =>
    new AppError(
      409,
      'EMAIL_TAKEN',
      'That email address already has a Designate Owner account, and one address can ' +
        'only hold one. Use a different address for this account.',
    );

  fastify.get('/owner/permissions', owner, async (req) => {
    const { tenant } = context(req);

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query(
        // No password_hash, ever. Nothing on this screen needs it, and a column that is
        // never selected cannot be logged, cached or serialised into a response by
        // accident later.
        `SELECT id, name, email, permissions, write_permissions, is_active,
                last_login_at, created_at,
                -- Only while it is still in force. A lock that has run out is not a
                -- state the account is in, and showing it would send an owner to fix
                -- something that has already fixed itself.
                CASE WHEN locked_until > now() THEN locked_until END AS locked_until
           FROM delegates
          ORDER BY is_active DESC, name, email`,
      );

      return {
        delegates: rows.map((row) => ({
          id: row.id,
          name: row.name,
          email: row.email,
          permissions: row.permissions as string[],
          writePermissions: row.write_permissions as string[],
          isActive: row.is_active as boolean,
          lastLoginAt: row.last_login_at
            ? new Date(row.last_login_at).toISOString()
            : null,
          /*
           * LOCKED BY WRONG PASSWORDS, and until when. The owner is who gets the phone
           * call — "it says my account is locked" — and this screen showed them an
           * account that looked perfectly healthy. They are also the one person who
           * can end it, by setting a new password.
           */
          lockedUntil: row.locked_until ? new Date(row.locked_until).toISOString() : null,
          createdAt: new Date(row.created_at).toISOString(),
        })),
      };
    });
  });

  fastify.post('/owner/permissions', owner, async (req, reply) => {
    const { tenant } = context(req);
    const body = DelegateCreateRequest.parse(req.body);
    const who = await actor(req);
    const access = delegateAccessLists(body.permissions, body.writePermissions);

    const hash = await hashPassword(body.password);

    const created = await fastify.withTenant(tenant, async (client) => {
      try {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO delegates
             (company_id, name, email, password_hash, permissions, write_permissions,
              created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [
            tenant.companyId,
            body.name,
            body.email,
            hash,
            access.permissions,
            access.writePermissions,
            who.id,
          ],
        );
        return rows[0]?.id ?? null;
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw delegateEmailTaken();
        throw err;
      }
    });

    if (!created) throw new AppError(500, 'INTERNAL_ERROR', 'The account could not be created.');

    await fastify.withTenant(tenant, (client) =>
      writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'delegate.create',
        entity: 'delegates',
        entityId: created,
        before: null,
        // The permission list is the interesting part of this record: "who could see
        // what, when" is the question an audit trail gets asked about access control.
        after: { email: body.email, ...access },
        ip: who.ip,
        userAgent: who.userAgent,
      }),
    );

    return reply.status(201).send({ id: created });
  });

  fastify.patch('/owner/permissions/:id', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const body = DelegateUpdateRequest.parse(req.body);
    const who = await actor(req);

    const result = await fastify.withTenant(tenant, async (client) => {
      // FOR UPDATE: the new lists are worked out from these, and a second save racing
      // this one must not write lists computed from a version neither of them saw.
      const { rows: before } = await client.query<{
        email: string;
        permissions: string[];
        write_permissions: string[];
        is_active: boolean;
      }>(
        `SELECT email, permissions, write_permissions, is_active
           FROM delegates WHERE id = $1 FOR UPDATE`,
        [id],
      );

      const previous = before[0];
      if (!previous) return null;

      /*
       * THE TWO LISTS MOVE TOGETHER. A change list sent alone keeps the view list and
       * adds what it names; a view list sent alone keeps whatever change access is still
       * on a screen they can see — unticking a screen must not leave the power to change
       * it behind (the CHECK in 0038 would refuse that row anyway).
       */
      const viewList = body.permissions ?? previous.permissions;
      const access = delegateAccessLists(
        viewList,
        body.writePermissions ??
          previous.write_permissions.filter((area) => viewList.includes(area)),
      );

      /*
       * THE ADDRESS IS THE SIGN-IN NOW (0034), so changing it is no longer a detail of
       * where a code gets sent: it is handing the account to whoever reads that inbox.
       * Compared case-insensitively because the column is citext and the request has
       * already been lower-cased — "Ravi@…" to "ravi@…" is not a change.
       */
      const emailChanged =
        body.email !== undefined && body.email !== previous.email.toLowerCase();

      let rowCount: number | null;
      try {
        ({ rowCount } = await client.query(
          // COALESCE per field: the console sends what changed, and a PATCH that
          // blanked everything it was not told about would clear a permission list by
          // omission.
          `UPDATE delegates
              SET name = COALESCE($2, name),
                  email = COALESCE($3, email),
                  permissions = $4::text[],
                  write_permissions = $5::text[],
                  is_active = COALESCE($6, is_active),
                  updated_at = now()
            WHERE id = $1`,
          [
            id,
            body.name ?? null,
            body.email ?? null,
            access.permissions,
            access.writePermissions,
            body.isActive ?? null,
          ],
        ));
      } catch (err) {
        // The new address already signs somebody else in. See delegateEmailTaken.
        if ((err as { code?: string }).code === '23505') throw delegateEmailTaken();
        throw err;
      }
      if (!rowCount) return null;

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'delegate.update',
        entity: 'delegates',
        entityId: id,
        before: {
          permissions: previous.permissions,
          writePermissions: previous.write_permissions,
          isActive: previous.is_active,
          // Only when it moved: "which inbox could open this account, and when" is the
          // question this trail gets asked after something has gone wrong.
          ...(emailChanged ? { email: previous.email } : {}),
        },
        after: {
          ...access,
          isActive: body.isActive ?? previous.is_active,
          ...(emailChanged ? { email: body.email } : {}),
        },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return { previous, emailChanged };
    });

    if (!result) throw new AppError(404, 'NOT_FOUND', 'No such account.');

    /*
     * A MOVED ADDRESS ENDS THE ACCOUNT'S SESSIONS, for the reason a new password does.
     * The usual cause is the account changing hands — a new supervisor, the same
     * account — and the person who held it must not stay signed in for the week a
     * refresh token lasts. As the system, because `self_only` on refresh_sessions keys
     * on app.user_id, which here is the owner (see the password route below).
     */
    if (result.emailChanged) {
      await fastify.withCompany(tenant.companyId, async (client) => {
        await client.query(
          `UPDATE refresh_sessions SET revoked_at = now()
            WHERE delegate_id = $1 AND revoked_at IS NULL`,
          [id],
        );
      });
    }

    /*
     * WHEN EACH CHANGE BITES, said plainly because the two differ and an owner acting
     * on a suspicion needs to know which they just did.
     *
     *   turning it OFF   the delegate's very next request, because `is_active` is read
     *                    live on every one of them (see requireOwner).
     *   changing SCREENS also their next request — the lists are read in the same
     *                    query. Only their MENU waits, until the console next loads.
     */
    return {
      ok: true,
      effect:
        body.isActive === false
          ? 'That account is now blocked — it stops working on its next request.'
          : result.emailChanged
            ? // The owner has just changed what somebody types to sign in. Saying so
              // here is the only place they will be told before that person is.
              `Saved. This account now signs in with ${body.email}, and any session it ` +
              'had has been ended.'
            : 'Saved. The new access applies from their next action — their menu updates ' +
              'the next time they open the console.',
    };
  });

  /**
   * Setting a delegate's password.
   *
   * SEPARATE FROM THE EDIT FORM on purpose: replacing somebody's password is a
   * different act from renaming them or ticking a box, and folding it into the same
   * request is how it happens by accident. It also revokes their sessions, because a
   * password change that leaves the old session alive is not one.
   */
  fastify.post('/owner/permissions/:id/password', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const body = DelegateSetPasswordRequest.parse(req.body);
    const who = await actor(req);

    const hash = await hashPassword(body.password);

    const changed = await fastify.withTenant(tenant, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE delegates
            SET password_hash = $2, failed_logins = 0, locked_until = NULL,
                updated_at = now()
          WHERE id = $1`,
        [id, hash],
      );
      if (!rowCount) return false;

      /*
       * `self_only` on refresh_sessions keys on app.user_id, which here is the OWNER —
       * so this UPDATE would match nothing if it ran in this context. It runs as the
       * system for the same reason the login's session insert does.
       */
      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'delegate.password',
        entity: 'delegates',
        entityId: id,
        before: null,
        after: { changed: true },
        ip: who.ip,
        userAgent: who.userAgent,
      });
      return true;
    });

    if (!changed) throw new AppError(404, 'NOT_FOUND', 'No such account.');

    await fastify.withCompany(tenant.companyId, async (client) => {
      await client.query(
        `UPDATE refresh_sessions SET revoked_at = now()
          WHERE delegate_id = $1 AND revoked_at IS NULL`,
        [id],
      );
    });

    return { ok: true, message: 'Password set. Any session they had has been ended.' };
  });

  fastify.delete('/owner/permissions/:id', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const who = await actor(req);

    const removed = await fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{ email: string }>(
        `DELETE FROM delegates WHERE id = $1 RETURNING email`,
        [id],
      );
      if (!rows[0]) return false;

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'delegate.delete',
        entity: 'delegates',
        entityId: id,
        before: { email: rows[0].email },
        after: null,
        ip: who.ip,
        userAgent: who.userAgent,
      });
      return true;
    });

    /*
     * Their sessions and their directory row go with them by ON DELETE CASCADE, so a
     * deleted account cannot keep a live session — which is why deleting is offered at
     * all rather than only disabling. The audit row survives both.
     */
    return { ok: true, removed };
  });

  // -------------------------------------------------------------------------
  // §8.7 Rules
  // -------------------------------------------------------------------------
  /**
   * A CARD HELD UP TO THE CONSOLE'S CAMERA (0040) — attendance recorded for the person
   * whose card it is, by whoever is holding the scanner.
   *
   * WHAT IT IS AND IS NOT. It is the gate's punch: one row in `punches` with
   * `source = 'scan'`, judged by the SCANNED PERSON'S rules — their fence, their cutoff
   * — and recorded through the same durable path as a phone punch. It is not a face
   * check: a card can be lent, and the owner who chose Card scan chose that trade in
   * the Rules screen, where it is spelled out. What it adds over a password is a thing
   * that has to be physically present at the gate, and a scanner whose location is
   * checked when the rules ask.
   *
   * WHO MAY SCAN. The owner, or a delegate with change access to Live — it writes, so
   * view alone is refused. The audit row names them (action 'attendance.scan').
   *
   * WHICH WAY. Decided here from the day so far — PostgreSQL plus this process's
   * un-flushed mirror — so a card held up for three seconds is one check-in, not a
   * check-in and a check-out. A closed day takes nothing more; see scan.service.ts.
   *
   * ONLINE ONLY, by nature: the scanner is the console. So the server's clock is the
   * punch time, and a scan that cannot reach the server is told so rather than queued.
   */
  const SCAN_LIMIT = byUser(60, 60_000);

  /** The scanner's fix against the fence, when the person's rules ask for it. */
  function scannerLocation(
    coords: { lat: number; lng: number; accuracy: number } | null | undefined,
    rules: { requireLocationPunch: boolean; geofence: GeofenceRules },
  ): Extract<GeofenceVerdict, { ok: true }> {
    const unfenced: Extract<GeofenceVerdict, { ok: true }> = {
      ok: true,
      flagged: false,
      distance: null,
      accuracy: coords?.accuracy ?? 0,
      radius: rules.geofence.radiusM,
    };
    if (!rules.requireLocationPunch || rules.geofence.lat === null) return unfenced;
    if (!coords) {
      throw new AppError(
        428,
        'LOCATION_REQUIRED',
        'This company checks where the scanner is. Allow location on this device and ' +
          'scan the card again.',
      );
    }
    const verdict = verifyPunch(coords, rules.geofence);
    if (!verdict.ok) {
      throw new AppError(422, verdict.code, geofenceMessage(verdict), {
        distance: verdict.distance === null ? null : Math.round(verdict.distance),
        accuracy: Math.round(verdict.accuracy),
        radius: verdict.radius,
      });
    }
    return verdict;
  }

  fastify.post(
    '/owner/live/scan',
    { ...owner, config: { rateLimit: SCAN_LIMIT } },
    async (req, reply) => {
      const { tenant, company } = context(req);
      const body = CardScanRequest.parse(req.body);

      // The server's clock — see the header. The work date follows from it (§6.4).
      const punchedAt = new Date();
      const workDate = localDateFor(company.timezone, punchedAt);

      const companyRules = await fastify.withTenant(tenant, (client) =>
        loadRules(client, rulesCache, tenant.companyId, company.timezone),
      );
      if (!companyRules) {
        throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');
      }
      // THEIRS: the scanned person's fence and cutoff, not the owner's and not the default.
      const rules = rulesForUser(companyRules, body.employeeId);

      if (!rules.requireQrPunch) {
        throw new AppError(
          409,
          'SCAN_NOT_ENABLED',
          'Card scanning is off for this person. Turn on Card scan under Rules → ' +
            'Attendance check — for everyone, or for a group they are in.',
        );
      }

      const found = await fastify.withTenant(tenant, async (client) => {
        const { rows } = await client.query<{
          id: string;
          name: string;
          employee_code: string | null;
          photo_key: string | null;
          role: string;
        }>(
          `SELECT id, name, employee_code, photo_key, role
             FROM users
            WHERE id = $1 AND status = 'approved'`,
          [body.employeeId],
        );
        const person = rows[0];
        if (!person) return null;
        const { rows: recorded } = await client.query<{
          punch_type: 'in' | 'out';
          punched_at: Date;
          client_event_id: string;
        }>(
          `SELECT p.punch_type, p.punched_at, p.client_event_id
             FROM punches p
             JOIN attendance a ON a.id = p.attendance_id
            WHERE a.user_id = $1 AND a.work_date = $2`,
          [person.id, workDate],
        );
        return { person, recorded };
      });
      if (!found) {
        throw new AppError(
          404,
          'NOT_ON_ROSTER',
          'That card is not for anyone on this roster. It may be from another company, ' +
            'or for somebody who has left.',
        );
      }
      const { person, recorded } = found;

      const verdict = scannerLocation(body.coords, rules);

      const punches = mergePunches(
        recorded.map((p) => ({
          punchType: p.punch_type,
          punchedAt: new Date(p.punched_at).toISOString(),
          clientEventId: p.client_event_id,
        })),
        writeRouter.mirroredPunches(tenant.companyId, person.id, workDate),
      );
      const decision = nextScanDirection(punches, punchedAt);
      if (!decision.ok) {
        const at = new Intl.DateTimeFormat('en-IN', {
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
          timeZone: company.timezone,
        }).format(new Date(decision.lastAt));
        throw new AppError(
          409,
          decision.code,
          decision.code === 'SCANNED_JUST_NOW'
            ? `${person.name} was scanned a moment ago, at ${at}. Nothing more was recorded.`
            : `${person.name} already checked out at ${at}. Attendance is one check in and ` +
                'one check out a day, so there is nothing more to record today.',
          { lastAt: decision.lastAt },
        );
      }
      const punchType = decision.punchType;

      /*
       * A LATE ARRIVAL AT THE GATE IS RECORDED AS IT IS. The phone asks the person why
       * before it checks them in; a scanner cannot, and holding up the queue for a
       * sentence typed by somebody else is not the answer. So the punch lands, the day
       * derives to a half day exactly as it would, and the scanner says so out loud.
       */
      let late: { halfDayAfter: string; lateByMinutes: number } | null = null;
      if (punchType === 'in') {
        const arrival = localMinutes(punchedAt, rules.timezone);
        const cutoff = parseHhMm(rules.halfDayAfter);
        if (arrival > cutoff) {
          late = { halfDayAfter: rules.halfDayAfter, lateByMinutes: arrival - cutoff };
        }
      }

      const payload: PunchRecordPayload = {
        userId: person.id,
        workDate,
        punchType,
        punchedAt: punchedAt.toISOString(),
        // The scanner's position, kept for the record whether or not it was checked.
        lat: body.coords?.lat ?? null,
        lng: body.coords?.lng ?? null,
        accuracyM: body.coords?.accuracy ?? null,
        distanceM: verdict.distance === null ? null : Number(verdict.distance.toFixed(2)),
        flagged: verdict.flagged,
        photoKey: null,
        photoExpiresAt: null,
        deviceHash: devices.identify(req, reply),
        // No face was involved, and the row says so — NULL, never true.
        faceSimilarity: null,
        faceVerified: null,
        faceDescriptorHash: null,
        faceLiveness: null,
        faceAntispoof: null,
        lateReason: null,
        source: 'scan',
        clientEventId: body.clientEventId,
        rulesSnapshot: toRulesSnapshot(rules),
      };

      // Durable before this returns — SQLite first, PostgreSQL second, as every punch.
      const result = writeRouter.enqueuePunch(
        { companyId: tenant.companyId, userId: person.id, role: person.role },
        payload,
      );

      if (!result.duplicate) {
        // Who held the scanner — under the delegate's own name when it was one.
        const who = await actor(req);
        await fastify.withTenant(tenant, (client) =>
          writeAudit(client, tenant.companyId, {
            actorId: who.id,
            actorName: who.name,
            actorRole: 'owner',
            action: 'attendance.scan',
            entity: 'user',
            entityId: person.id,
            after: {
              punchType,
              punchedAt: payload.punchedAt,
              workDate,
              clientEventId: body.clientEventId,
              flagged: verdict.flagged,
            },
            ip: who.ip,
            userAgent: who.userAgent,
          }),
        );
        // The other consoles with Live open, and the person's own phone.
        live.publish({ companyId: tenant.companyId, to: 'owner', topic: 'attendance' });
        live.publish({ companyId: tenant.companyId, to: [person.id], topic: 'attendance' });
      }

      return reply.status(201).send({
        accepted: true,
        duplicate: result.duplicate,
        queued: !result.synced,
        employee: {
          id: person.id,
          name: person.name,
          employeeCode: person.employee_code,
          photoUrl: person.photo_key ? await signPhoto(req, person.photo_key) : null,
        },
        punchType,
        punchedAt: payload.punchedAt,
        workDate,
        late,
        geofence: {
          flagged: verdict.flagged,
          distance: verdict.distance === null ? null : Math.round(verdict.distance),
          radius: verdict.radius,
        },
      });
    },
  );

  fastify.get('/owner/rules', owner, async (req) => {
    const { tenant, company } = context(req);
    const rules = await fastify.withTenant(tenant, (client) =>
      loadRules(client, rulesCache, tenant.companyId, company.timezone),
    );
    if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

    const { companyId: _companyId, ...rest } = rules;
    return {
      ...rest,
      /**
       * §8.7 rule 5: the scheme locks once an EMPLOYEE code has been issued, because
       * renumbering a workforce whose ID cards are printed is not a thing you can undo.
       *
       * `> empIdStart + 1`, not `> empIdStart`. Provisioning gives the owner the base
       * code and sets emp_id_next = emp_id_start + 1, so the older test was true from
       * the instant the company existed — the scheme was locked before anyone could
       * ever change it, and the screen showed "codes have already been issued" to an
       * owner with no staff. The owner's own code is the one that CAN be reissued,
       * since it is the same person doing the reissuing.
       */
      employeeIdLocked: rules.empIdNext > rules.empIdStart + 1,
      /**
       * Whether ANYBODY here is recorded by card scan — the default or any group — so
       * the Live page knows to offer the scanner. The scan route decides per person.
       */
      cardScanning:
        rules.requireQrPunch ||
        rules.overrides.some((o) => o.section === 'check' && o.values.requireQrPunch),
    };
  });

  /**
   * The per-group variants (0039), with their members, for the Rules screen.
   *
   * ITS OWN ROUTE rather than a field on GET /owner/rules, which the Live screen also
   * reads: a company that has put most of its roster in groups would otherwise send the
   * membership of every group to a page that wants two booleans and a cutoff.
   *
   * Read from the tables, not the cache, so the screen shows what was last SAVED — the
   * cache may be a minute behind on another instance, and this is the page that edits
   * the thing.
   */
  fastify.get('/owner/rules/overrides', owner, async (req) => {
    const { tenant } = context(req);
    return fastify.withTenant(tenant, async (client) => ({
      overrides: await fetchOverrideSnapshot(client),
    }));
  });

  fastify.patch('/owner/rules', owner, async (req) => {
    const { tenant, company } = context(req);
    const body = RulesUpdateRequest.parse(req.body);
    const who = await actor(req);

    await fastify.withTenant(tenant, async (client) => {
      const SNAPSHOT = `SELECT week_off_days, workday_start::text, half_day_after::text,
                absent_after::text, min_full_day_minutes, min_half_day_minutes,
                geofence_label, geofence_lat, geofence_lng, geofence_radius_m,
                geofence_strict, require_face_punch, require_location_punch,
                require_qr_punch, phone_with_card, emp_id_prefix, emp_id_start,
                default_pf_percent, default_allowance, paid_leave_per_month,
                night_cutoff::text, overtime_after_minutes, overtime_cap_minutes,
                overtime_needs_approval, checkout_reminder_minutes, late_reason_required
           FROM attendance_rules`;

      const { rows: before } = await client.query(SNAPSHOT);
      const previous = before[0];
      if (!previous) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

      /**
       * THE THREE TICKS, JUDGED TOGETHER (0040): what was sent laid over what is stored.
       * The CHECK constraint would refuse the same thing, as a 23514 with no sentence;
       * this says which rule, in the owner's words, before anything is written.
       */
      /*
       * `phoneWithCard` (0044) is written whenever any tick is, and always as what it
       * means AFTER this save: Card scan turned off takes "card or phone" with it, so a
       * screen that does not know the setting cannot leave it stranded on a company
       * with no card scan — which the CHECK would refuse.
       */
      let phoneWithCard: boolean | null = null;
      if (
        body.requireFacePunch !== undefined ||
        body.requireLocationPunch !== undefined ||
        body.requireQrPunch !== undefined ||
        body.phoneWithCard !== undefined
      ) {
        const stored = previous as {
          require_face_punch: boolean;
          require_location_punch: boolean;
          require_qr_punch: boolean;
          phone_with_card: boolean;
        };
        const requireQrPunch = body.requireQrPunch ?? stored.require_qr_punch;
        phoneWithCard = requireQrPunch && (body.phoneWithCard ?? stored.phone_with_card);
        const problem = checkMethodProblem({
          requireFacePunch: body.requireFacePunch ?? stored.require_face_punch,
          requireLocationPunch: body.requireLocationPunch ?? stored.require_location_punch,
          requireQrPunch,
          phoneWithCard,
        });
        if (problem) throw new AppError(400, 'CHECK_METHOD_INVALID', problem);
      }

      /**
       * §8.7 rule 5 — the ID scheme is editable only until an EMPLOYEE holds a code.
       *
       * Read from a fresh row inside this transaction rather than from whatever the
       * client last saw: two owners on the screen at once, or an approval landing
       * between page load and save, must not be able to renumber issued cards.
       */
      const changingScheme =
        body.empIdPrefix !== undefined || body.empIdStart !== undefined;

      if (changingScheme) {
        const { rows: issued } = await client.query<{ locked: boolean }>(
          `SELECT emp_id_next > emp_id_start + 1 AS locked FROM attendance_rules`,
        );
        if (issued[0]?.locked) {
          throw new AppError(
            409,
            'EMPLOYEE_ID_LOCKED',
            'Employee codes have already been issued, so the prefix and starting ' +
              'number cannot change — renumbering staff whose ID cards are printed ' +
              'cannot be undone.',
          );
        }
      }

      const { rowCount } = await client.query(
        `UPDATE attendance_rules SET
            week_off_days        = COALESCE($1, week_off_days),
            workday_start        = COALESCE($2::time, workday_start),
            half_day_after       = COALESCE($3::time, half_day_after),
            absent_after         = COALESCE($4::time, absent_after),
            min_full_day_minutes = COALESCE($5, min_full_day_minutes),
            min_half_day_minutes = COALESCE($6, min_half_day_minutes),
            geofence_label       = COALESCE($7, geofence_label),
            geofence_lat         = COALESCE($8, geofence_lat),
            geofence_lng         = COALESCE($9, geofence_lng),
            geofence_radius_m    = COALESCE($10, geofence_radius_m),
            geofence_strict      = COALESCE($11, geofence_strict),
            require_face_punch   = COALESCE($19, require_face_punch),
            require_location_punch = COALESCE($25::boolean, require_location_punch),
            require_qr_punch       = COALESCE($26::boolean, require_qr_punch),
            phone_with_card        = COALESCE($27::boolean, phone_with_card),
            default_pf_percent   = COALESCE($12, default_pf_percent),
            default_allowance    = COALESCE($13, default_allowance),
            paid_leave_per_month = COALESCE($14, paid_leave_per_month),
            emp_id_prefix        = COALESCE($15, emp_id_prefix),
            emp_id_start         = COALESCE($16, emp_id_start),
            -- Moving the start moves the next allocation with it, or the first hire
            -- would be numbered from the OLD sequence and collide with the owner.
            emp_id_next          = CASE
                                     WHEN $16::int IS NULL THEN emp_id_next
                                     ELSE $16::int + 1
                                   END,
            -- The overnight and overtime settings, prospective like every rule here: a
            -- cap raised today changes what tomorrow records and cannot reach back into
            -- a day already derived (invariant 4, and see toRulesSnapshot).
            night_cutoff              = COALESCE($20::time,    night_cutoff),
            overtime_after_minutes    = COALESCE($21::int,     overtime_after_minutes),
            overtime_cap_minutes      = COALESCE($22::int,     overtime_cap_minutes),
            overtime_needs_approval   = COALESCE($23::boolean, overtime_needs_approval),
            checkout_reminder_minutes = COALESCE($24::int,     checkout_reminder_minutes),
            late_reason_required      = COALESCE($28::boolean, late_reason_required),
            updated_by = $17, updated_at = now()
          WHERE company_id = $18`,
        [
          body.weekOffDays ?? null,
          body.workdayStart ?? null,
          body.halfDayAfter ?? null,
          body.absentAfter ?? null,
          body.minFullDayMinutes ?? null,
          body.minHalfDayMinutes ?? null,
          body.geofence?.label ?? null,
          body.geofence?.lat ?? null,
          body.geofence?.lng ?? null,
          body.geofence?.radiusM ?? null,
          body.geofence?.strict ?? null,
          body.defaultPfPercent ?? null,
          body.defaultAllowance ?? null,
          body.paidLeavePerMonth ?? null,
          body.empIdPrefix ?? null,
          body.empIdStart ?? null,
          who.id,
          tenant.companyId,
          body.requireFacePunch ?? null,
          body.nightCutoff ?? null,
          body.overtimeAfterMinutes ?? null,
          body.overtimeCapMinutes ?? null,
          body.overtimeNeedsApproval ?? null,
          body.checkoutReminderMinutes ?? null,
          body.requireLocationPunch ?? null,
          body.requireQrPunch ?? null,
          phoneWithCard,
          body.lateReasonRequired ?? null,
        ],
      );
      if ((rowCount ?? 0) === 0) throw new AppError(500, 'RULES_MISSING', 'No rules row updated.');

      /**
       * The owner's own code follows the scheme it describes.
       *
       * Provisioning gives the owner the base code (GFD + 1000 -> GFD1000). If the
       * scheme changes and this does not, the owner keeps EMP1000 while every hire is
       * numbered GFD1001 upward — a roster with two prefixes and no explanation.
       * Nobody else can hold a code at this point, which is what the lock above
       * guarantees, so there is nothing to collide with.
       */
      if (changingScheme) {
        await client.query(
          `UPDATE users u
              SET employee_code = r.emp_id_prefix || r.emp_id_start::text,
                  updated_at = now()
             FROM attendance_rules r
            WHERE u.role = 'owner' AND r.company_id = u.company_id`,
        );
      }

      const { rows: after } = await client.query(SNAPSHOT);

      // The audit entry carries only what changed, so the change-history drawer can
      // show field / old / new without the reader diffing two blobs themselves.
      const changes = diff(previous, after[0] ?? {});
      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'rules.update',
        entity: 'attendance_rules',
        entityId: null,
        before: changes.before,
        after: changes.after,
        ip: who.ip,
        userAgent: who.userAgent,
      });

      /**
       * THE PER-GROUP VARIANTS (0039), section by section, in the same transaction as
       * the defaults above. Each section sent is replaced whole — see
       * replaceSectionOverrides — and audited as its own entry, before and after, so the
       * change history can say "the Saturday crew gained two people" rather than bury it
       * inside a diff of the company row.
       */
      if (body.overrides) {
        for (const section of RULE_SECTIONS) {
          const variants = body.overrides[section];
          if (!variants) continue;

          const beforeVariants = await fetchOverrideSnapshot(client, section);
          try {
            await replaceSectionOverrides(client, {
              companyId: tenant.companyId,
              section,
              variants,
              actorId: who.id,
            });
          } catch (err) {
            if (err instanceof UnknownMemberError) {
              throw new AppError(
                400,
                'UNKNOWN_EMPLOYEE',
                'One of the people chosen for a group is not on this roster. Reload the ' +
                  'page and pick them again.',
                { section, missing: err.ids },
              );
            }
            throw err;
          }
          const afterVariants = await fetchOverrideSnapshot(client, section);

          await writeAudit(client, tenant.companyId, {
            actorId: who.id,
            actorName: who.name,
            actorRole: 'owner',
            action: 'rules.overrides.update',
            entity: 'rule_overrides',
            entityId: null,
            before: { section, variants: beforeVariants },
            after: { section, variants: afterVariants },
            ip: who.ip,
            userAgent: who.userAgent,
          });
        }
      }
    });

    /**
     * PROSPECTIVE ONLY.
     *
     * Dropping the cache makes the new rules apply to punches from now on. It does
     * NOT touch history: every attendance row carries its own rules_snapshot, so a
     * cutoff moved in August cannot re-derive July (invariant 4).
     */
    invalidateRules(rulesCache, tenant.companyId, cacheBus);
    invalidateCompany(companyCache, company.id, cacheBus);

    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Leave decisions (§8.4 queue, §9 round trip)
  // -------------------------------------------------------------------------
  fastify.get('/owner/leave', owner, async (req) => {
    const { tenant } = context(req);
    return fastify.withTenant(tenant, async (client) => ({
      requests: await fetchLeaveRequests(client),
    }));
  });

  /**
   * Approving does two things atomically: decides the request, and writes the
   * attendance rows so the day flips to `leave` on both calendars.
   *
   * Runs under withCompany — a SYSTEM context — because no other context can do both:
   * `owner_decides` gates the decision and `edit_today_only` gates attendance for any
   * date that is not today, and leave is almost never for today. See 0009 for why
   * that is safe: 'system' is unforgeable from a token, and the authorisation happens
   * here at the route, which is behind requireOwner.
   */
  fastify.post('/owner/leave/:id/decision', owner, async (req) => {
    const { tenant, company } = context(req);
    const { id } = req.params as { id: string };
    const body = LeaveDecisionRequest.parse(req.body);
    const who = await actor(req);

    const rules = await fastify.withTenant(tenant, (client) =>
      loadRules(client, rulesCache, tenant.companyId, company.timezone),
    );
    if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

    try {
      const result = await fastify.withCompany(tenant.companyId, (client) =>
        decideLeaveRequest(client, {
          companyId: tenant.companyId,
          leaveId: id,
          status: body.status,
          note: body.note,
          actorId: who.id,
          actorName: who.name,
          // Resolved for whoever the request turns out to belong to (0039).
          rulesFor: (userId) => rulesForUser(rules, userId),
          ip: who.ip,
          userAgent: who.userAgent,
        }),
      );

      /*
       * The dates are read back rather than taken from the request, because the request
       * does not carry them — a decision names the leave id and a verdict, and the days
       * it covers are whatever the employee asked for. Read AFTER the decision so a
       * refused one costs no query at all, and under the owner's own context, where the
       * row is plainly visible.
       */
      const when = await fastify.withTenant(tenant, async (client) => {
        const { rows } = await client.query<{ from_date: string; to_date: string }>(
          `SELECT from_date::text, to_date::text FROM leave_requests WHERE id = $1`,
          [id],
        );
        return rows[0] ?? null;
      });

      if (when) {
        void push.notify(
          tenant.companyId,
          [result.userId],
          leaveDecidedPush(body.status, when.from_date, when.to_date),
        );
      }
      queueChanged(tenant.companyId);

      return { ok: true, daysMarked: result.daysMarked };
    } catch (err) {
      if (err instanceof LeaveConflictError) {
        throw new AppError(409, 'ALREADY_DECIDED', err.message);
      }
      throw err;
    }
  });

  // -------------------------------------------------------------------------
  // Photo change requests — see 0012
  // -------------------------------------------------------------------------

  /**
   * The queue, with the photo being replaced attached to each row.
   *
   * The current photo is signed and sent because the decision is meaningless without
   * it: "may Priya replace her photo" is answerable only by looking at the one on file
   * and knowing whether it still resembles her.
   */
  fastify.get('/owner/photo-requests', owner, async (req) => {
    const { tenant } = context(req);

    return fastify.withTenant(tenant, async (client) => {
      const rows = await fetchPhotoChangeRequests(client);

      // One unsigned photo must not empty the queue — signPhoto returns null and the
      // row still shows a name and a date, which is enough to decide on.
      const requests = await Promise.all(
        rows.map(async ({ photoKey, proposedPhotoKey, ...rest }) => ({
          ...rest,
          photoUrl: photoKey ? await signPhoto(req, photoKey) : null,
          /*
           * The photo the employee UPLOADED, when they did (0043) — the one approving
           * would put on file. Only while it is still undecided: after a decision it is
           * either the current photo already or gone, and a signed link to it would be
           * a link to nothing.
           */
          proposedPhotoUrl:
            proposedPhotoKey && rest.status === 'pending'
              ? await signPhoto(req, proposedPhotoKey)
              : null,
          kind: proposedPhotoKey ? ('upload' as const) : ('live' as const),
        })),
      );

      return { requests };
    });
  });

  /**
   * Approve or reject.
   *
   * Two kinds of request, told apart by whether a photo came with it (0043):
   *
   *   * A request to take a new photo LIVE. Approving stores no image: it opens a
   *     window in which the employee captures one under the liveness checks, and the
   *     window closes the moment it is used (see spendPhotoChangeApproval).
   *   * An UPLOADED photo. The owner has seen the exact picture, so approving puts it
   *     on file there and then, and rejecting deletes it.
   */
  fastify.post('/owner/photo-requests/:id/decision', owner, async (req) => {
    const { tenant } = context(req);
    const { id } = req.params as { id: string };
    const body = PhotoChangeDecisionRequest.parse(req.body);
    const who = await actor(req);

    try {
      const decided = await fastify.withTenant(tenant, async (client) => {
        const result = await decidePhotoChangeRequest(client, {
          requestId: id,
          status: body.status,
          note: body.note,
          actorId: who.id,
        });

        /*
         * AN UPLOADED PHOTO IS APPLIED BY THE APPROVAL ITSELF, in this transaction. The
         * owner has looked at the exact picture, so there is no window left for the
         * employee to use — the decision and the new face commit together or not at all.
         */
        let applied: Awaited<ReturnType<typeof applyUploadedPhoto>> = null;
        if (body.status === 'approved' && result.proposedPhotoKey) {
          applied = await applyUploadedPhoto(client, id);
          if (!applied) throw new Error('the approved photo could not be applied');
        }

        await writeAudit(client, tenant.companyId, {
          actorId: who.id,
          actorName: who.name,
          actorRole: 'owner',
          action: 'photoRequest.decide',
          entity: 'photo_change_requests',
          entityId: id,
          after: {
            status: body.status,
            userId: result.userId,
            note: body.note ?? null,
            uploaded: Boolean(result.proposedPhotoKey),
          },
          ip: who.ip,
          userAgent: who.userAgent,
        });

        if (applied) {
          await writeAudit(client, tenant.companyId, {
            actorId: who.id,
            actorName: who.name,
            actorRole: 'owner',
            action: 'face.replace',
            entity: 'users',
            entityId: result.userId,
            after: { self: false, photoChangeRequestId: id, uploaded: true },
            ip: who.ip,
            userAgent: who.userAgent,
          });
        }

        return { ...result, applied };
      });

      /*
       * A rejected upload is never going on file, so its object goes — after the commit,
       * best effort: a leftover costs storage, never a wrong face. The photo an approved
       * upload REPLACED is kept, exactly as a live replacement keeps it.
       */
      if (body.status === 'rejected' && decided.proposedPhotoKey) {
        void storage.deleteObjects([decided.proposedPhotoKey]).catch(() => {});
      }

      /*
       * Approving does not change the photo — it opens a WINDOW in which the employee may
       * capture a new one, and the window closes the moment it is used. So this is not a
       * receipt, it is an instruction with an expiry, and it is the case where a
       * notification earns its place most clearly: an approval nobody knows about is a
       * window that closes unused.
       */
      void push.notify(
        tenant.companyId,
        [decided.userId],
        photoDecidedPush(body.status, Boolean(decided.proposedPhotoKey)),
      );
      queueChanged(tenant.companyId);

      return { ok: true, name: decided.name, status: body.status };
    } catch (err) {
      if (err instanceof PhotoRequestConflictError) {
        throw new AppError(409, 'ALREADY_DECIDED', err.message);
      }
      throw err;
    }
  });

  // -------------------------------------------------------------------------
  // §8.2 Profile and change history
  // -------------------------------------------------------------------------
  fastify.get('/owner/profile', owner, async (req) => {
    const { tenant, company } = context(req);
    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query(
        `SELECT c.name, c.company_code, c.logo_key, c.gstin, c.organization_size, c.timezone,
                c.address_line1, c.address_line2, c.address_city, c.address_state,
                c.address_pincode, c.address_country, c.created_at,
                u.name AS owner_name, u.email AS owner_email, u.phone AS owner_phone,
                u.employee_code AS owner_code
           FROM companies c
           JOIN users u ON u.company_id = c.id AND u.role = 'owner'
          WHERE c.id = $1`,
        [company.id],
      );

      const row = rows[0];
      if (!row) throw new AppError(404, 'NOT_FOUND', 'Company not found.');

      return {
        company: {
          name: row.name,
          /*
           * Signed here rather than sent as a key, because the bucket is private and a
           * key is not something a browser can render. Read from the ROW rather than the
           * cached context: this is the screen the logo is changed on, and it must show
           * what was just saved rather than what the LRU still remembers.
           */
          logoUrl: row.logo_key ? await signPhoto(req, String(row.logo_key)) : null,
          // Immutable, and shown large with a copy button and a QR (§8.2).
          companyCode: row.company_code,
          gstin: row.gstin,
          organizationSize: row.organization_size,
          timezone: row.timezone,
          address: {
            line1: row.address_line1,
            line2: row.address_line2,
            city: row.address_city,
            state: row.address_state,
            pincode: row.address_pincode,
            country: row.address_country,
          },
          registeredAt: new Date(row.created_at).toISOString(),
        },
        owner: {
          name: row.owner_name,
          email: String(row.owner_email),
          phone: row.owner_phone,
          employeeCode: row.owner_code,
        },
      };
    });
  });

  /**
   * The owner's own name and phone.
   *
   * THE THIRD FORM ON THIS SCREEN, and built like the other two: partial by key, audited
   * field by field, silent when nothing changed.
   *
   * NOT `/me/profile`, though the owner is a user and that route would reach their row.
   * It does not accept a name — a member of staff's is set by their employer — and
   * widening it to take one would hand every employee the ability to rename themselves
   * on the roster and on their own payslips. The owner is the one person with nobody
   * above them to do it, so the exception lives on the owner's side of the API.
   *
   * THE EMAIL IS NOT ACCEPTED HERE. It is the sign-in address and is changed through
   * /auth/email/change, which proves the new mailbox first.
   */
  fastify.patch('/owner/profile', owner, async (req) => {
    const { tenant } = context(req);
    const body = OwnerProfileRequest.parse(req.body);

    const COLUMNS = { name: 'name', phone: 'phone' } as const;
    const sent = (Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]).filter(
      (key) => key in body,
    );
    if (sent.length === 0) {
      throw new AppError(400, 'NOTHING_TO_UPDATE', 'No details were sent.');
    }

    // Read BEFORE the write, so the history says who made the change under the name
    // they had when they made it.
    const who = await actor(req);

    await fastify.withTenant(tenant, async (client) => {
      const SNAPSHOT = `SELECT name, phone FROM users WHERE id = $1`;
      const { rows: before } = await client.query(SNAPSHOT, [tenant.userId]);
      if (!before[0]) throw new AppError(404, 'NOT_FOUND', 'Account not found.');

      // $1 is the user id, so the value placeholders start at $2.
      const assignments = sent.map((key, i) => `${COLUMNS[key]} = $${i + 2}`);
      await client.query(
        `UPDATE users SET ${assignments.join(', ')}, updated_at = now() WHERE id = $1`,
        // A blank phone is stored as NULL; the schema has already refused a blank name.
        [tenant.userId, ...sent.map((key) => body[key] || null)],
      );

      const { rows: after } = await client.query(SNAPSHOT, [tenant.userId]);

      const changes = diff(before[0], after[0] ?? {});
      if (Object.keys(changes.after).length > 0) {
        await writeAudit(client, tenant.companyId, {
          actorId: who.id,
          actorName: who.name,
          actorRole: 'owner',
          action: 'owner.profile.update',
          entity: 'users',
          entityId: tenant.userId,
          before: changes.before,
          after: changes.after,
          ip: who.ip,
          userAgent: who.userAgent,
        });
      }
    });

    return { ok: true };
  });

  /**
   * The company address, edited here rather than at signup.
   *
   * WHY THIS ENDPOINT EXISTS AT ALL: the address was collected on step 1 of owner
   * onboarding and then never editable again — six optional inputs in front of
   * somebody creating an account, whose only consequence was a block of text on the
   * page below. Moving the inputs to the profile without this route would have made it
   * un-fillable, so the two changes are one change.
   *
   * PARTIAL BY KEY, NOT BY VALUE. `key in body` decides whether a column is touched;
   * the value decides what it becomes. That is what lets the form clear a line — `null`
   * and `''` both store NULL — while a key the client did not send keeps whatever is
   * there. A COALESCE-per-field update, which is the pattern most of this file uses,
   * cannot express "set this back to empty" and would silently keep the old city.
   *
   * `companies` carries no RLS — it is the row every other policy resolves against — so
   * the company predicate is written out here rather than inherited, and it comes from
   * the verified session, never from the request body.
   */
  fastify.patch('/owner/company/address', owner, async (req) => {
    const { tenant, company } = context(req);
    const body = CompanyAddressRequest.parse(req.body);
    const who = await actor(req);

    const COLUMNS = {
      addressLine1: 'address_line1',
      addressLine2: 'address_line2',
      addressCity: 'address_city',
      addressState: 'address_state',
      addressPincode: 'address_pincode',
      addressCountry: 'address_country',
    } as const;

    const sent = (Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]).filter(
      (key) => key in body,
    );
    if (sent.length === 0) {
      throw new AppError(400, 'NOTHING_TO_UPDATE', 'No address fields were sent.');
    }

    await fastify.withTenant(tenant, async (client) => {
      const SNAPSHOT = `SELECT address_line1, address_line2, address_city,
                               address_state, address_pincode, address_country
                          FROM companies WHERE id = $1`;
      const { rows: before } = await client.query(SNAPSHOT, [company.id]);
      if (!before[0]) throw new AppError(404, 'NOT_FOUND', 'Company not found.');

      // $1 is the company id, so the value placeholders start at $2.
      const assignments = sent.map((key, i) => `${COLUMNS[key]} = $${i + 2}`);
      await client.query(
        `UPDATE companies SET ${assignments.join(', ')}, updated_at = now() WHERE id = $1`,
        [
          company.id,
          // An empty string is how a text input says "cleared". Stored as NULL so the
          // profile's em dash means one thing — not set — rather than sometimes
          // meaning a line that exists and is blank.
          ...sent.map((key) => (body[key] ? body[key] : null)),
        ],
      );

      const { rows: after } = await client.query(SNAPSHOT, [company.id]);

      // Only what changed, so the change-history drawer can show field / old / new
      // without the reader diffing two blobs themselves.
      const changes = diff(before[0], after[0] ?? {});
      if (Object.keys(changes.after).length > 0) {
        await writeAudit(client, tenant.companyId, {
          actorId: who.id,
          actorName: who.name,
          actorRole: 'owner',
          action: 'company.address.update',
          entity: 'companies',
          entityId: company.id,
          before: changes.before,
          after: changes.after,
          ip: who.ip,
          userAgent: who.userAgent,
        });
      }
    });

    return { ok: true };
  });

  /**
   * The company's name, GSTIN and size — the three facts on the profile that were typed
   * at signup and could never be corrected afterwards.
   *
   * THE SAME SHAPE AS THE ADDRESS ROUTE ABOVE, deliberately: partial by key, audited
   * field by field, and silent in the history when nothing actually changed. They are two
   * forms on one screen writing to one row, and an owner should not have to learn that
   * one of them behaves differently.
   *
   * THE NAME IS CACHED, which the address is not. `CompanyContext` carries it, and
   * /auth/me — which both console headers are drawn from — reads it from there. Without
   * the invalidation at the end, the profile would show the new name while the header
   * above it went on showing the old one for the LRU's five minutes.
   *
   * WHAT A RENAME DOES NOT TOUCH: the company code, and the prefix on every employee ID.
   * Both were derived from the name once and are identifiers now — staff sign in with
   * the code — so they stay exactly as they are.
   */
  fastify.patch('/owner/company/details', owner, async (req) => {
    const { tenant, company } = context(req);
    const body = CompanyDetailsRequest.parse(req.body);
    const who = await actor(req);

    const COLUMNS = {
      name: 'name',
      gstin: 'gstin',
      organizationSize: 'organization_size',
    } as const;

    const sent = (Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]).filter(
      (key) => key in body,
    );
    if (sent.length === 0) {
      throw new AppError(400, 'NOTHING_TO_UPDATE', 'No company details were sent.');
    }

    await fastify.withTenant(tenant, async (client) => {
      const SNAPSHOT = `SELECT name, gstin, organization_size FROM companies WHERE id = $1`;
      const { rows: before } = await client.query(SNAPSHOT, [company.id]);
      if (!before[0]) throw new AppError(404, 'NOT_FOUND', 'Company not found.');

      // $1 is the company id, so the value placeholders start at $2.
      const assignments = sent.map((key, i) => `${COLUMNS[key]} = $${i + 2}`);
      await client.query(
        `UPDATE companies SET ${assignments.join(', ')}, updated_at = now() WHERE id = $1`,
        [
          company.id,
          // Only the GSTIN can arrive empty — the schema refuses a blank name or a size
          // of zero — and an empty one is stored as NULL, so the profile's em dash means
          // "not set" rather than sometimes meaning a GSTIN that exists and is blank.
          ...sent.map((key) => (key === 'gstin' ? body.gstin || null : body[key])),
        ],
      );

      const { rows: after } = await client.query(SNAPSHOT, [company.id]);

      const changes = diff(before[0], after[0] ?? {});
      if (Object.keys(changes.after).length > 0) {
        await writeAudit(client, tenant.companyId, {
          actorId: who.id,
          actorName: who.name,
          actorRole: 'owner',
          action: 'company.details.update',
          entity: 'companies',
          entityId: company.id,
          before: changes.before,
          after: changes.after,
          ip: who.ip,
          userAgent: who.userAgent,
        });
      }
    });

    invalidateCompany(companyCache, company.id, cacheBus);

    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // The company logo.
  //
  // Uploaded as a FILE, unlike every other image here. A profile photo is taken live
  // because it is the face attendance is matched against and a file from a disk says
  // nothing about who chose it. A logo is the opposite kind of thing: it is a document
  // the company already owns, drawn by a designer months ago, and demanding it be
  // photographed with a webcam would be absurd.
  //
  // The bytes still never touch this server — the client PUTs to storage with the
  // presigned URL from /attendance/upload-url and sends only the key here (invariant 9).
  // -------------------------------------------------------------------------
  fastify.put('/owner/company/logo', owner, async (req) => {
    const { tenant, company } = context(req);
    const body = CompanyLogoRequest.parse(req.body);

    /*
     * THE KEY IS VERIFIED, NOT TRUSTED. The presigned URL constrains what the client
     * could WRITE; this constrains what it may CLAIM. Without it an owner could point
     * their company's logo at another company's stored object — the prefix is the only
     * thing that makes a leaked or guessed key useless across tenants.
     */
    try {
      assertKeyBelongsToCompany(body.photoKey, company.id, 'logo');
    } catch (err) {
      if (err instanceof PhotoKeyError) {
        throw new AppError(400, 'BAD_PHOTO_KEY', err.message);
      }
      throw err;
    }

    const who = await actor(req);

    const previous = await fastify.withTenant(tenant, async (client) => {
      /*
       * `companies` carries no RLS — it is the row every other policy resolves against
       * — so the company predicate here is written out rather than inherited. It comes
       * from the verified session, never from the request body.
       */
      const { rows } = await client.query<{ logo_key: string | null }>(
        `SELECT logo_key FROM companies WHERE id = $1`,
        [company.id],
      );
      await client.query(
        `UPDATE companies SET logo_key = $1, updated_at = now() WHERE id = $2`,
        [body.photoKey, company.id],
      );
      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'company.logo.set',
        entity: 'companies',
        entityId: company.id,
        before: { logoKey: rows[0]?.logo_key ?? null },
        after: { logoKey: body.photoKey },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      // The key it REPLACED, read before the write — that is the object to delete, and
      // the `before` half of the audit entry above.
      return rows[0]?.logo_key ?? null;
    });

    /*
     * The row points at the new object before the old one is removed, and a failure to
     * remove it is not allowed to fail the request. An orphaned object costs a few
     * kilobytes; deleting first and then failing to save would leave the console
     * showing a logo that no longer exists.
     */
    if (previous && previous !== body.photoKey) {
      await storage.deleteObjects([previous]).catch((err: unknown) => {
        req.log.warn({ err }, 'could not delete the replaced company logo');
        return [];
      });
    }

    // The context cache holds logoKey, so without this every screen keeps showing the
    // old mark for up to the LRU's five minutes.
    invalidateCompany(companyCache, company.id, cacheBus);

    return { logoUrl: await signPhoto(req, body.photoKey) };
  });

  /** Back to the platform mark. The stored object goes with it — nothing points at it. */
  fastify.delete('/owner/company/logo', owner, async (req) => {
    const { tenant, company } = context(req);
    const who = await actor(req);

    const previous = await fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query<{ logo_key: string | null }>(
        `SELECT logo_key FROM companies WHERE id = $1`,
        [company.id],
      );
      await client.query(
        `UPDATE companies SET logo_key = NULL, updated_at = now() WHERE id = $1`,
        [company.id],
      );

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'company.logo.cleared',
        entity: 'companies',
        entityId: company.id,
        before: { logoKey: rows[0]?.logo_key ?? null },
        after: { logoKey: null },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return rows[0]?.logo_key ?? null;
    });

    if (previous) {
      await storage.deleteObjects([previous]).catch((err: unknown) => {
        req.log.warn({ err }, 'could not delete the removed company logo');
        return [];
      });
    }

    invalidateCompany(companyCache, company.id, cacheBus);

    return { logoUrl: null };
  });

  // -------------------------------------------------------------------------
  // Offer letters and leaving letters (0029).
  //
  // The owner writes the wording once and picks one of ten fixed designs; a letter is
  // then made for one employee by the browser, which prints it the way it prints a
  // payslip. So everything below is about the TEMPLATE and the things printed on it —
  // there is no route that produces a letter, because nothing on this server does.
  //
  // OWNER ONLY, AND NOT GRANTABLE. `letters` is deliberately absent from DELEGATE_AREAS,
  // so the guard refuses a delegate here before any of this runs, and the policies on
  // both tables name `app_is_owner()` underneath it.
  // -------------------------------------------------------------------------

  /** Signs the two images a letter prints. A link that cannot be signed is just absent. */
  async function signedSigning(req: FastifyRequest, signing: LetterSigning) {
    const [signatureUrl, stampUrl] = await Promise.all([
      signing.signatureKey ? signPhoto(req, signing.signatureKey) : null,
      signing.stampKey ? signPhoto(req, signing.stampKey) : null,
    ]);
    return {
      signatureUrl,
      stampUrl,
      signatoryName: signing.signatoryName,
      signatoryTitle: signing.signatoryTitle,
    };
  }

  /**
   * The owner's signature, the company stamp, and the name printed under them.
   *
   * ONE ROW FOR BOTH KINDS OF LETTER, which is why this is not under `:kind`. The person
   * who signs an offer is the person who signs a relieving letter, and asking for the same
   * stamp twice would only produce two that drift apart.
   *
   * PARTIAL BY KEY, like the company address above: a key that was not sent leaves its
   * column alone, and `null` — or a blank name — clears it.
   *
   * It sits beside `/owner/letters/:kind` without colliding: the router prefers a static
   * segment to a parameter, whatever order the two are registered in.
   */
  fastify.put('/owner/letters/signing', owner, async (req) => {
    const { tenant, company } = context(req);
    const body = LetterSigningRequest.parse(req.body);

    const KEYS = ['signatureKey', 'stampKey', 'signatoryName', 'signatoryTitle'] as const;
    const sent = KEYS.filter((key) => key in body);
    if (sent.length === 0) {
      throw new AppError(400, 'NOTHING_TO_UPDATE', 'No signature details were sent.');
    }

    /*
     * THE KEYS ARE VERIFIED, NOT TRUSTED — the same check the logo gets, against the
     * `letter` kind. Without it an owner could print another company's stamp on their own
     * letters by sending its key, and the kind is what stops an employee's profile photo
     * being saved as a signature.
     */
    try {
      for (const key of ['signatureKey', 'stampKey'] as const) {
        const value = body[key];
        if (value) assertKeyBelongsToCompany(value, company.id, 'letter');
      }
    } catch (err) {
      if (err instanceof PhotoKeyError) {
        throw new AppError(400, 'BAD_PHOTO_KEY', err.message);
      }
      throw err;
    }

    const who = await actor(req);

    const { next, replaced } = await fastify.withTenant(tenant, async (client) => {
      const before = await fetchLetterSigning(client);
      const next: LetterSigning = { ...before };
      for (const key of sent) {
        // A blank name is how a text box says "cleared". Stored as NULL, so "not set"
        // means one thing rather than sometimes meaning an empty string.
        next[key] = body[key] || null;
      }

      await saveLetterSigning(client, tenant.companyId, next);

      const changes = diff({ ...before }, { ...next });
      if (Object.keys(changes.after).length > 0) {
        await writeAudit(client, tenant.companyId, {
          actorId: who.id,
          actorName: who.name,
          actorRole: 'owner',
          action: 'letter.signing.update',
          entity: 'letter_signing',
          entityId: company.id,
          before: changes.before,
          after: changes.after,
          ip: who.ip,
          userAgent: who.userAgent,
        });
      }

      // The objects nothing points at any more — read before the write, deleted after it.
      const kept = new Set([next.signatureKey, next.stampKey]);
      const replaced = [before.signatureKey, before.stampKey].filter(
        (key): key is string => key !== null && !kept.has(key),
      );
      return { next, replaced };
    });

    /*
     * After the commit, and never allowed to fail the request — the same order as the
     * logo. An orphaned object costs a few kilobytes; deleting first and then failing to
     * save would leave every letter pointing at a signature that no longer exists.
     */
    if (replaced.length > 0) {
      await storage.deleteObjects(replaced).catch((err: unknown) => {
        req.log.warn({ err }, 'could not delete a replaced letter image');
        return [];
      });
    }

    return { signing: await signedSigning(req, next) };
  });

  /**
   * One person's record, for the letter being made for them.
   *
   * A SEPARATE READ FROM THE ROSTER because it carries what the roster does not — the
   * address, and the pay in force today — and because it is asked for one person at the
   * moment they are chosen rather than for everybody on the off chance.
   */
  fastify.get('/owner/letters/recipients/:id', owner, async (req) => {
    const { tenant, company } = context(req);
    const id = Uuid.parse((req.params as { id: string }).id);

    const recipient = await fastify.withTenant(tenant, (client) =>
      fetchLetterRecipient(client, id, localDateFor(company.timezone)),
    );
    if (!recipient) {
      throw new AppError(404, 'NOT_FOUND', 'That employee is not on your roster.');
    }
    return { recipient };
  });

  /** The saved wording for one kind of letter — null until it has been designed. */
  fastify.get('/owner/letters/:kind', owner, async (req) => {
    const { tenant } = context(req);
    const kind = LetterKind.parse((req.params as { kind: string }).kind);

    const { template, signing } = await fastify.withTenant(tenant, async (client) => ({
      template: await fetchLetterTemplate(client, kind),
      signing: await fetchLetterSigning(client),
    }));

    return { template, signing: await signedSigning(req, signing) };
  });

  /**
   * Saves the wording — the letterhead details, the pages, and the chosen design.
   *
   * THE WHOLE TEMPLATE, EVERY TIME. It is one document the owner edits on one screen, and
   * a partial update would have to describe "page three, second field" in a request body.
   * Replacing it is what the form already holds.
   */
  fastify.put('/owner/letters/:kind', owner, async (req) => {
    const { tenant } = context(req);
    const kind = LetterKind.parse((req.params as { kind: string }).kind);
    const body = LetterTemplateRequest.parse(req.body);
    const who = await actor(req);

    const template = await fastify.withTenant(tenant, async (client) => {
      const { created } = await saveLetterTemplate(client, {
        companyId: tenant.companyId,
        kind,
        userId: tenant.userId,
        body,
      });

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: created ? 'letter.template.create' : 'letter.template.update',
        entity: 'letter_templates',
        entityId: null,
        /*
         * A SUMMARY, not the wording. The audit log is append-only and shown on the
         * profile's change history; a six-thousand-character page pasted into it on every
         * save would bury the entries around it and could never be removed.
         */
        after: { kind, design: body.design, pages: body.pages.length },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return fetchLetterTemplate(client, kind);
    });

    return { template };
  });

  /**
   * Chooses one of the ten designs for a letter that already has its wording.
   *
   * ITS OWN ROUTE, so the design gallery can change the look without holding — or
   * resending — the wording it is drawn over.
   */
  fastify.put('/owner/letters/:kind/design', owner, async (req) => {
    const { tenant } = context(req);
    const kind = LetterKind.parse((req.params as { kind: string }).kind);
    const body = LetterDesignRequest.parse(req.body);
    const who = await actor(req);

    return fastify.withTenant(tenant, async (client) => {
      const changed = await setLetterDesign(client, {
        kind,
        design: body.design,
        userId: tenant.userId,
      });
      if (!changed) {
        throw new AppError(
          409,
          'LETTER_NOT_DESIGNED',
          'Write the letter first, then choose a design for it.',
        );
      }

      if (changed.previous !== body.design) {
        await writeAudit(client, tenant.companyId, {
          actorId: who.id,
          actorName: who.name,
          actorRole: 'owner',
          action: 'letter.design.set',
          entity: 'letter_templates',
          entityId: null,
          before: { kind, design: changed.previous },
          after: { kind, design: body.design },
          ip: who.ip,
          userAgent: who.userAgent,
        });
      }

      return { design: body.design };
    });
  });

  // -------------------------------------------------------------------------
  // Saved letters (0030) — the letters a company has actually issued.
  //
  // A SAVED LETTER IS A COPY, NOT A REFERENCE. It holds the pages with every blank
  // already filled, so opening it a year later shows what was written then and not what
  // the template and the employee's record would produce now.
  // -------------------------------------------------------------------------

  /** The list for one kind, newest first — names and dates, without the pages. */
  fastify.get('/owner/letters/:kind/saved', owner, async (req) => {
    const { tenant } = context(req);
    const kind = LetterKind.parse((req.params as { kind: string }).kind);

    const letters = await fastify.withTenant(tenant, (client) =>
      fetchSavedLetters(client, kind),
    );
    return { letters };
  });

  /**
   * Saves a letter that has been made for one employee.
   *
   * THE BODY IS THE FINISHED LETTER — see `SavedLetterRequest` for why the server does
   * not rebuild it. What IS checked here is the one thing that cannot be taken from a
   * request: that the employee belongs to this company. The lookup runs under RLS, so a
   * person from another tenant is simply not found, and the name stored with the letter
   * is the one on that row.
   *
   * EVERY SAVE IS A NEW ROW. Saving a second letter for the same person does not replace
   * the first: a revised offer and the offer it revised are two letters, and the earlier
   * one is exactly what somebody will ask to see.
   */
  fastify.post('/owner/letters/:kind/saved', owner, async (req, reply) => {
    const { tenant, company } = context(req);
    const kind = LetterKind.parse((req.params as { kind: string }).kind);
    const body = SavedLetterRequest.parse(req.body);
    const who = await actor(req);

    const letter = await fastify.withTenant(tenant, async (client) => {
      const employee = await fetchLetterRecipient(
        client,
        body.employeeId,
        localDateFor(company.timezone),
      );
      if (!employee) {
        throw new AppError(404, 'NOT_FOUND', 'That employee is not on your roster.');
      }

      const saved = await insertSavedLetter(client, {
        companyId: tenant.companyId,
        kind,
        createdBy: tenant.userId,
        employee: { id: employee.id, name: employee.name, employeeCode: employee.employeeCode },
        body,
      });

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'letter.saved.create',
        entity: 'saved_letters',
        entityId: saved.id,
        // WHO AND WHICH KIND — never the letter. It is a person's pay and address, the
        // log is shown on the profile and can never be edited, and the letter itself is
        // one click away for anybody entitled to read it.
        after: { kind, employee: employee.name, pages: body.pages.length },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return saved;
    });

    return reply.status(201).send({ letter });
  });

  /** One saved letter in full, to be drawn again exactly as it was. */
  fastify.get('/owner/letters/:kind/saved/:id', owner, async (req) => {
    const { tenant } = context(req);
    const params = req.params as { kind: string; id: string };
    const kind = LetterKind.parse(params.kind);
    const id = Uuid.parse(params.id);

    const letter = await fastify.withTenant(tenant, (client) =>
      fetchSavedLetter(client, kind, id),
    );
    if (!letter) throw new AppError(404, 'NOT_FOUND', 'That saved letter was not found.');
    return { letter };
  });

  /**
   * Corrects a saved letter — its wording, its fields, who signs each page (0031).
   *
   * A SAVED LETTER IS STILL A COPY. Nothing here rebuilds it from the template or the
   * employee's record; the owner sends the pages as they should now read, and those are
   * stored. What this adds is that the copy's own owner can fix it, where before the only
   * way to change one word was to delete the letter and make it again.
   *
   * IT IS STAMPED AS EDITED, and the change history names who did it. A record that can
   * be rewritten has to show that it was, or a letter corrected today would sit in the
   * list under the date it was first saved as though it had always said this.
   *
   * WHO IT IS FOR, ITS LETTERHEAD AND ITS DESIGN CANNOT BE CHANGED HERE — the schema does
   * not carry them and the query does not set them. A letter for somebody else, or in
   * another design, is another letter.
   */
  fastify.put('/owner/letters/:kind/saved/:id', owner, async (req) => {
    const { tenant } = context(req);
    const params = req.params as { kind: string; id: string };
    const kind = LetterKind.parse(params.kind);
    const id = Uuid.parse(params.id);
    const body = SavedLetterEditRequest.parse(req.body);
    const who = await actor(req);

    const letter = await fastify.withTenant(tenant, async (client) => {
      const updated = await updateSavedLetter(client, { kind, id, userId: tenant.userId, body });
      if (!updated) throw new AppError(404, 'NOT_FOUND', 'That saved letter was not found.');

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'letter.saved.update',
        entity: 'saved_letters',
        entityId: updated.id,
        // That it was edited and whose it is — not the old or the new wording, for the
        // reason given on the save route: this log is permanent and widely shown.
        after: { kind, employee: updated.employeeName, pages: body.pages.length },
        ip: who.ip,
        userAgent: who.userAgent,
      });

      return fetchSavedLetter(client, kind, id);
    });

    return { letter };
  });

  /**
   * Removes a saved letter — for the one saved by mistake, or for the wrong person.
   *
   * IT IS A REAL DELETE, and the change history is what remembers that it happened: who
   * removed whose letter, and when. A saved letter is the company's own copy of a
   * document it also holds on paper, not a ledger entry, so it is theirs to discard.
   */
  fastify.delete('/owner/letters/:kind/saved/:id', owner, async (req) => {
    const { tenant } = context(req);
    const params = req.params as { kind: string; id: string };
    const kind = LetterKind.parse(params.kind);
    const id = Uuid.parse(params.id);
    const who = await actor(req);

    await fastify.withTenant(tenant, async (client) => {
      const removed = await deleteSavedLetter(client, kind, id);
      if (!removed) throw new AppError(404, 'NOT_FOUND', 'That saved letter was not found.');

      await writeAudit(client, tenant.companyId, {
        actorId: who.id,
        actorName: who.name,
        actorRole: 'owner',
        action: 'letter.saved.delete',
        entity: 'saved_letters',
        entityId: removed.id,
        before: { kind, employee: removed.employeeName, savedAt: removed.savedAt },
        ip: who.ip,
        userAgent: who.userAgent,
      });
    });

    return { ok: true };
  });

  /**
   * The `userId` an audit entry recorded, if it recorded one.
   *
   * Entries about a PERSON'S day — a corrected status, a reason, a question about a
   * check-out, an award, a photo decision — store whose it was as `userId`, because the
   * id is the one reference that survives a rename and never names the wrong person.
   */
  const auditedUserId = (side: unknown): string | null => {
    if (!side || typeof side !== 'object' || Array.isArray(side)) return null;
    const id = (side as Record<string, unknown>).userId;
    return typeof id === 'string' && Uuid.safeParse(id).success ? id : null;
  };

  /**
   * §8.2 — reverse-chronological change history. Append-only, so this is the record.
   *
   * WHO AN ENTRY IS ABOUT IS NAMED HERE, ON THE WAY OUT. The history printed
   * `userId 4d962e65-b44f-…` beside a corrected day, which is a faithful copy of what
   * was stored and tells an owner nothing: nobody knows their staff by UUID. Each such
   * field is replaced with `employee: "Anoop Kumar (EMP1001)"` — the name and the
   * employee ID, the two things an owner does know them by.
   *
   * RESOLVED AT READ TIME, NOT WRITTEN INTO THE LOG, for two reasons. The log cannot be
   * rewritten (UPDATE is revoked from this role — invariant 6), so every entry already
   * in it could only ever be fixed here. And an id read against today's roster is right
   * for a name corrected since, where a name frozen into the entry would go on showing
   * the typo. One query for the whole page, whatever its length.
   *
   * An id that no longer resolves is left exactly as it was stored: a raw id is an
   * unhelpful answer, but dropping the field would be a wrong one.
   */
  fastify.get('/owner/audit', owner, async (req) => {
    const { tenant } = context(req);
    const query = req.query as Record<string, string | undefined>;
    const limit = Math.min(200, Math.max(1, Number(query.limit ?? 50)));

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query(
        `SELECT id, actor_name, actor_role, action, entity, entity_id,
                before, after, at
           FROM audit_log
          ${query.action ? 'WHERE action = $2' : ''}
          ORDER BY at DESC
          LIMIT $1`,
        query.action ? [limit, query.action] : [limit],
      );

      const ids = new Set<string>();
      for (const row of rows) {
        for (const side of [row.before, row.after]) {
          const id = auditedUserId(side);
          if (id) ids.add(id);
        }
      }

      const names = new Map<string, string>();
      if (ids.size > 0) {
        const { rows: people } = await client.query<{
          id: string;
          name: string;
          employee_code: string | null;
        }>(`SELECT id, name, employee_code FROM users WHERE id = ANY($1::uuid[])`, [[...ids]]);
        for (const person of people) {
          names.set(
            person.id,
            // No code yet for somebody still waiting to be approved; the name alone is
            // still more than the id said.
            person.employee_code ? `${person.name} (${person.employee_code})` : person.name,
          );
        }
      }

      /** One side of an entry, with its `userId` swapped for who that is. */
      const named = (side: unknown): unknown => {
        const id = auditedUserId(side);
        const who = id ? names.get(id) : undefined;
        if (!who) return side;
        // Rebuilt entry by entry so the field keeps its PLACE: the history lists a
        // change's fields in the order they were written, and the person belongs where
        // their id was rather than at the end.
        return Object.fromEntries(
          Object.entries(side as Record<string, unknown>).map(([field, value]) =>
            field === 'userId' ? ['employee', who] : [field, value],
          ),
        );
      };

      return {
        entries: rows.map((row) => ({
          id: String(row.id),
          actorName: row.actor_name,
          actorRole: row.actor_role,
          action: row.action,
          entity: row.entity,
          entityId: row.entity_id,
          before: named(row.before),
          after: named(row.after),
          at: new Date(row.at).toISOString(),
        })),
      };
    });
  });
}

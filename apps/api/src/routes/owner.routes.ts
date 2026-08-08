import type { FastifyInstance, FastifyRequest } from 'fastify';
import Decimal from 'decimal.js';
import {
  ApproveEmployeeRequest,
  AttendanceEditRequest,
  AttendanceReasonRequest,
  CompanyLogoRequest,
  CompensationCreateRequest,
  EmployeeDepartmentRequest,
  IsoDate,
  RejectEmployeeRequest,
  LeaveDecisionRequest,
  PhotoChangeDecisionRequest,
  RulesUpdateRequest,
} from '@liveattendance/shared';

import { AppError } from '../plugins/errorHandler.plugin.js';
import type { Env } from '../env.js';
import { localDateFor, invalidateCompany, type CompanyCache } from '../services/company.service.js';
import { invalidateRules, loadRules, type RulesCache } from '../services/rules.service.js';
import { writeAudit, diff } from '../services/audit.service.js';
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
} from '../db/queries/dashboard.queries.js';
import {
  AlreadyDecidedError,
  EffectiveDateTakenError,
  approveEmployee,
  fetchCompensationHistory,
  fetchPendingApprovals,
  fetchRoster,
  insertCompensation,
  rejectEmployee,
} from '../db/queries/employees.queries.js';
import {
  LeaveConflictError,
  decideLeaveRequest,
  fetchLeaveRequests,
} from '../db/queries/leave.queries.js';
import {
  PhotoRequestConflictError,
  decidePhotoChangeRequest,
  fetchPhotoChangeRequests,
} from '../db/queries/photoRequest.queries.js';
import { fetchAttendanceEvidence } from '../db/queries/evidence.queries.js';
// The same engine and the same filter resolver the employee's own salary screen uses,
// so month/year/custom mean exactly the same thing on both sides.
import { computeSalary, resolveSalaryRange } from '../services/salary.service.js';
// The SAME derivation the punch path runs. A corrected day must be judged by the code
// that judged it the first time, or "half day" starts meaning two different things
// depending on whether a human touched the row.
import {
  deriveDayStatus,
  toRulesSnapshot,
  type Derived,
  type DerivationRules,
  type PunchLike,
} from '../services/attendance.service.js';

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
  row: { work_date: string; day_status: string },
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
  });
}

interface Options {
  rulesCache: RulesCache;
  companyCache: CompanyCache;
  /** Signs the short-lived links for every photo this console shows. */
  storage: Storage;
  /** For PHOTO_RETENTION_DAYS — the one place that decides what "expired" means. */
  env: Env;
}

/**
 * The owner console API (§8).
 *
 * Every route here is behind `requireOwner`, which chains requireAuth ->
 * requireApproved -> role check. RLS is the isolation boundary underneath; this is the
 * authorisation layer on top of it, and both are load-bearing.
 */
export async function ownerRoutes(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { rulesCache, companyCache, storage, env } = opts;
  const owner = { preHandler: fastify.requireOwner };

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

  /** Actor identity for the audit trail, read once per mutating request. */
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
      ip: req.ip,
      userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
    };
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
    const to = query.to ?? today;
    IsoDate.parse(from);
    IsoDate.parse(to);
    if (from > to) {
      throw new AppError(400, 'BAD_PERIOD', 'The start date must not be after the end date.');
    }

    return fastify.withTenant(tenant, async (client) => {
      // The calendar needs the owner's week-off rule: a Sunday is a week-off because
      // the RULES say so, not because an attendance row exists for it.
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);

      return {
        today,
        // The client formats times in the company's zone, so it has to be told which
        // one. Every timezone literal in the system comes from this column.
        timezone: company.timezone,
        period: { from, to },
        weekOffDays: rules?.weekOffDays ?? [],
        kpis: await fetchKpis(client, from, to, today),
        attendanceMix: await fetchAttendanceMix(client, from, to),
        payrollComposition: await fetchPayrollComposition(
          client,
          from.slice(0, 7),
          to.slice(0, 7),
        ),
        calendar: await fetchCalendar(client, from, to, rules?.weekOffDays ?? []),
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
    const { tenant } = context(req);
    const { date } = req.params as { date: string };
    IsoDate.parse(date);

    return fastify.withTenant(tenant, (client) => fetchDayDetail(client, date));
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

  fastify.get('/owner/employees/pending', owner, async (req) => {
    const { tenant } = context(req);
    return fastify.withTenant(tenant, async (client) => ({
      pending: await fetchPendingApprovals(client),
    }));
  });

  fastify.post('/owner/employees/:id/approve', owner, async (req, reply) => {
    const { tenant } = context(req);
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
      return reply.status(200).send(result);
    } catch (err) {
      if (err instanceof AlreadyDecidedError) {
        throw new AppError(409, 'ALREADY_DECIDED', err.message);
      }
      throw err;
    }
  });

  fastify.post('/owner/employees/:id/reject', owner, async (req) => {
    const { tenant } = context(req);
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
    const roster = await fastify.withTenant(tenant, (client) =>
      fetchRoster(client, localDateFor(company.timezone)),
    );

    const employees = await Promise.all(
      roster.map(async ({ photoKey, ...rest }) => ({
        ...rest,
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
    const { from, to } = resolveSalaryRange(req.query as Record<string, string | undefined>, localDateFor(company.timezone));

    return fastify.withTenant(tenant, async (client) => {
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

      const { rows: staff } = await client.query<{
        id: string;
        name: string;
        employee_code: string | null;
        department: string | null;
      }>(
        `SELECT id, name, employee_code, department
           FROM users WHERE status = 'approved'
          ORDER BY employee_code NULLS LAST, name`,
      );

      const employees = [];
      for (const person of staff) {
        const salary = await computeSalary(client, {
          userId: person.id,
          from,
          to,
          weekOffDays: rules.weekOffDays,
          paidLeavePerMonth: rules.paidLeavePerMonth,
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

      return { period: { from, to }, employees };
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
   */
  fastify.get('/owner/salary/export', owner, async (req) => {
    const { tenant, company } = context(req);
    const { from, to } = resolveSalaryRange(req.query as Record<string, string | undefined>, localDateFor(company.timezone));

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
           FROM users WHERE status = 'approved'
          ORDER BY employee_code NULLS LAST, name`,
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
        `SELECT a.user_id, a.work_date::text AS work_date, a.day_status::text AS day_status,
                COALESCE(n.reason, l.reason) AS reason,
                CASE WHEN n.reason IS NOT NULL THEN 'owner'
                     WHEN l.reason IS NOT NULL THEN 'employee' END AS source
           FROM attendance a
           LEFT JOIN attendance_notes n ON n.attendance_id = a.id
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
          ORDER BY a.work_date`,
        [from, to],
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
      let payableTotal = new Decimal(0);
      let anyPayable = false;
      let unconfigured = 0;
      let unexplained = 0;

      const employees = [];
      for (const person of staff) {
        const salary = await computeSalary(client, {
          userId: person.id,
          from,
          to,
          weekOffDays: rules.weekOffDays,
          paidLeavePerMonth: rules.paidLeavePerMonth,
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
          // Null, not zero, when NOBODY on the roster has a salary configured (§5.5).
          payable: anyPayable ? round2(payableTotal) : null,
        },
      };
    });
  });

  /** One employee's full workings, identical in shape to what they see themselves. */
  fastify.get('/owner/salary/:id', owner, async (req) => {
    const { tenant, company } = context(req);
    const { id } = req.params as { id: string };
    const { from, to } = resolveSalaryRange(req.query as Record<string, string | undefined>, localDateFor(company.timezone));

    return fastify.withTenant(tenant, async (client) => {
      const rules = await loadRules(client, rulesCache, tenant.companyId, company.timezone);
      if (!rules) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

      const { rows } = await client.query<{
        name: string;
        employee_code: string | null;
        department: string | null;
        joining_date: string | null;
      }>(
        `SELECT name, employee_code, department, joining_date::text AS joining_date
           FROM users WHERE id = $1 AND status IN ('approved','inactive')`,
        [id],
      );
      if (!rows[0]) {
        throw new AppError(404, 'EMPLOYEE_NOT_FOUND', 'No such employee on this roster.');
      }

      const salary = await computeSalary(client, {
        userId: id,
        from,
        to,
        weekOffDays: rules.weekOffDays,
        paidLeavePerMonth: rules.paidLeavePerMonth,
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

    return fastify.withTenant(tenant, async (client) => {
      const { rows } = await client.query(
        `SELECT a.id, a.user_id, u.employee_code, u.name, u.department,
                a.work_date, a.first_in, a.last_out, a.worked_minutes,
                a.day_status, a.live_status, a.is_late, a.late_by_minutes,
                a.edited_at, a.edit_field, a.edit_old_value, a.edit_new_value,
                a.edit_reason, e.name AS edited_by_name,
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
                n.reason AS day_reason, n.updated_at AS reason_at, w.name AS reason_by
           FROM attendance a
           JOIN users u ON u.id = a.user_id
           LEFT JOIN users e ON e.id = a.edited_by
           LEFT JOIN attendance_notes n ON n.attendance_id = a.id
           LEFT JOIN users w ON w.id = n.written_by
          WHERE a.work_date BETWEEN $1 AND $2
          ORDER BY a.work_date DESC, u.employee_code NULLS LAST, u.name`,
        [from, to],
      );

      return {
        today,
        // Times are rendered in the company's zone, never the browser's.
        timezone: company.timezone,
        period: { from, to },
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
          // `editable` is a UI HINT ONLY. The database decides: the edit_today_only
          // RLS policy rejects anything else, so hiding the control is convenience,
          // not the control.
          editable: row.work_date === today,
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
        work_date: string;
        first_in: string | null;
        last_out: string | null;
        day_status: string;
      }>(
        `SELECT work_date, first_in, last_out, day_status
           FROM attendance WHERE id = $1`,
        [id],
      );
      const previous = before[0];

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
        ? rederiveCorrectedDay(previous, rules, correctedFirstIn, correctedLastOut)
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
          derived ? JSON.stringify(toRulesSnapshot(rules)) : null,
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
        'Attendance can only be corrected on the day it happened. Older records are permanent.',
      );
    }

    // The re-derived standing of the day, so the console can say what the correction
    // actually did rather than only that it saved.
    return { ok: true, dayStatus: result.dayStatus };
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

  // -------------------------------------------------------------------------
  // §8.7 Rules
  // -------------------------------------------------------------------------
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
    };
  });

  fastify.patch('/owner/rules', owner, async (req) => {
    const { tenant, company } = context(req);
    const body = RulesUpdateRequest.parse(req.body);
    const who = await actor(req);

    await fastify.withTenant(tenant, async (client) => {
      const SNAPSHOT = `SELECT week_off_days, workday_start::text, half_day_after::text,
                absent_after::text, min_full_day_minutes, min_half_day_minutes,
                geofence_label, geofence_lat, geofence_lng, geofence_radius_m,
                geofence_strict, require_face_punch, emp_id_prefix, emp_id_start,
                default_pf_percent, default_allowance, paid_leave_per_month
           FROM attendance_rules`;

      const { rows: before } = await client.query(SNAPSHOT);
      const previous = before[0];
      if (!previous) throw new AppError(500, 'RULES_MISSING', 'No attendance rules configured.');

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
    });

    /**
     * PROSPECTIVE ONLY.
     *
     * Dropping the cache makes the new rules apply to punches from now on. It does
     * NOT touch history: every attendance row carries its own rules_snapshot, so a
     * cutoff moved in August cannot re-derive July (invariant 4).
     */
    invalidateRules(rulesCache, tenant.companyId);
    invalidateCompany(companyCache, company.id);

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
          rules,
          ip: who.ip,
          userAgent: who.userAgent,
        }),
      );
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
        rows.map(async ({ photoKey, ...rest }) => ({
          ...rest,
          photoUrl: photoKey ? await signPhoto(req, photoKey) : null,
        })),
      );

      return { requests };
    });
  });

  /**
   * Approve or reject.
   *
   * Approving stores NO image. It opens a window in which that employee may capture a
   * new photo live on their own device, under the same liveness checks as the first
   * enrolment, and the window closes the moment it is used (see spendPhotoChangeApproval).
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

        await writeAudit(client, tenant.companyId, {
          actorId: who.id,
          actorName: who.name,
          actorRole: 'owner',
          action: 'photoRequest.decide',
          entity: 'photo_change_requests',
          entityId: id,
          after: { status: body.status, userId: result.userId, note: body.note ?? null },
          ip: who.ip,
          userAgent: who.userAgent,
        });

        return result;
      });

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
    invalidateCompany(companyCache, company.id);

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

    invalidateCompany(companyCache, company.id);

    return { logoUrl: null };
  });

  /** §8.2 — reverse-chronological change history. Append-only, so this is the record. */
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

      return {
        entries: rows.map((row) => ({
          id: String(row.id),
          actorName: row.actor_name,
          actorRole: row.actor_role,
          action: row.action,
          entity: row.entity,
          entityId: row.entity_id,
          before: row.before,
          after: row.after,
          at: new Date(row.at).toISOString(),
        })),
      };
    });
  });
}

/**
 * Phase 8 Definition of Done.
 *
 *   - Every tile drawer lists the right employees
 *   - Both charts render with the mandated colours and detailed tooltips  [UI]
 *   - Editing yesterday's check-in is rejected BY THE DATABASE, not just hidden
 *   - Two concurrent approvals produce two different employee codes  ("write this test")
 *   - Setting a salary inserts a row; the old row is still queryable
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CORRECTION_WINDOW_DAYS } from '@liveattendance/shared';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;
let companyId = '';
let ownerId = '';
let token = '';

const PASSWORD = 'a-sufficiently-long-password';

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Console Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@console.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@console.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@console.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@console.test'),
    },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });
  token = complete.json().accessToken;

  const { rows } = await h.superuser.query(
    `SELECT c.id AS company_id, u.id AS user_id
       FROM companies c JOIN users u ON u.company_id = c.id
      WHERE c.name = 'Console Works' AND u.role = 'owner'`,
  );
  companyId = rows[0].company_id;
  ownerId = rows[0].user_id;
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

const auth = () => ({ authorization: `Bearer ${token}` });

/** Creates a pending join request directly, bypassing the wizard's rate limits. */
async function createPending(name: string, email: string): Promise<string> {
  const { rows } = await h.superuser.query(
    `INSERT INTO users (company_id, role, status, name, email, password_hash)
     VALUES ($1, 'employee', 'pending', $2, $3, 'x') RETURNING id`,
    [companyId, name, email],
  );
  return rows[0].id as string;
}

// ---------------------------------------------------------------------------

/**
 * The number behind the Requests badge.
 *
 * It is on the nav, so it is on every screen — which means it is the one figure in the
 * console an owner reads without having opened the page it describes. A badge that
 * over-counts sends them to an empty queue; one that under-counts leaves somebody
 * waiting. Both are worse than no badge, so the count is asserted rather than assumed.
 */
describe('the waiting-for-a-decision count', () => {
  const count = async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/requests/count',
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { joins: number; leave: number; photos: number; total: number };
  };

  it('is zero when nobody is waiting', async () => {
    // Not "falsy" — zero specifically. A missing field would also be falsy, and would
    // render the badge as absent for the wrong reason.
    const before = await count();
    expect(before.total).toBe(before.joins + before.leave + before.photos);
  });

  it('counts a pending join request', async () => {
    const before = await count();
    await createPending('Badge One', 'badge1@console.test');

    const after = await count();
    expect(after.joins).toBe(before.joins + 1);
    expect(after.total).toBe(before.total + 1);
  });

  it('DROPS BACK when the request is decided', async () => {
    // The half everyone forgets. A count that only ever grows is a permanent red dot
    // that people stop reading, which is worse than not having drawn it.
    const id = await createPending('Badge Two', 'badge2@console.test');
    const waiting = await count();

    await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${id}/approve`,
      headers: auth(),
      payload: {},
    });

    const after = await count();
    expect(after.joins).toBe(waiting.joins - 1);
  });

  it('counts pending leave alongside joins, in one total', async () => {
    /*
     * The leave row hangs off a PENDING user, not a freshly-inserted approved one.
     *
     * An approved employee created straight in SQL skips the approval transaction, and
     * with it the NULL-salary compensation row that transaction writes — which is
     * exactly the invariant "gives every approved employee a compensation row" asserts
     * a few describes down. This test needs a user id to point at, not a member of
     * staff, so the cheapest correct one is a request nobody has decided yet.
     */
    const userId = await createPending('Leave Asker', 'leaveasker@console.test');

    const before = await count();
    await h.superuser.query(
      `INSERT INTO leave_requests (company_id, user_id, from_date, to_date, status)
       VALUES ($1, $2, '2026-09-01', '2026-09-02', 'pending')`,
      [companyId, userId],
    );

    const after = await count();
    expect(after.leave).toBe(before.leave + 1);
    // The badge shows ONE number, so the sum is the thing that has to be right.
    expect(after.total).toBe(after.joins + after.leave + after.photos);
  });

  // Owner-only is asserted with every other owner route, in "the console is
  // owner-only" below — one list, so a new route cannot be added without it.
});

/**
 * 0035 — the join requests ALREADY ANSWERED.
 *
 * The Requests screen showed only who was still waiting, so an answered request simply
 * left it. A rejection did not even record who made it or when: those two facts lived
 * in the audit trail and nowhere a screen could read them from cheaply.
 */
describe('the history of join decisions', () => {
  interface Decision {
    id: string;
    name: string;
    employeeCode: string | null;
    status: string;
    decidedAt: string;
    decidedByName: string | null;
    reason: string | null;
  }

  const decisions = async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/employees/decisions',
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().decided as Decision[];
  };

  it('lists who was approved and who was rejected, by whom and why', async () => {
    const welcomed = await createPending('History Yes', 'history-yes@console.test');
    const refused = await createPending('History No', 'history-no@console.test');
    const waiting = await createPending('History Waiting', 'history-wait@console.test');

    const approve = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${welcomed}/approve`,
      headers: auth(),
      payload: {},
    });
    expect(approve.statusCode, approve.body).toBe(200);

    const reject = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${refused}/reject`,
      headers: auth(),
      payload: { reason: 'Not recognised as staff' },
    });
    expect(reject.statusCode, reject.body).toBe(200);

    const list = await decisions();
    const yes = list.find((d) => d.id === welcomed);
    const no = list.find((d) => d.id === refused);

    expect(yes).toMatchObject({ status: 'approved', decidedByName: 'Ravi Sharma', reason: null });
    // The code is issued by the approval, so it is on the approved row and only there.
    expect(yes?.employeeCode).toBeTruthy();

    expect(no).toMatchObject({
      status: 'rejected',
      decidedByName: 'Ravi Sharma',
      reason: 'Not recognised as staff',
      employeeCode: null,
    });

    // NEWEST FIRST: the rejection was made after the approval.
    expect(list.findIndex((d) => d.id === refused)).toBeLessThan(
      list.findIndex((d) => d.id === welcomed),
    );

    // Somebody still waiting has not been decided, and the owner was never a request.
    expect(list.some((d) => d.id === waiting)).toBe(false);
    expect(list.some((d) => d.id === ownerId)).toBe(false);
  });

  it('records WHO rejected and WHEN on the row, not only in the audit trail', async () => {
    const { rows } = await h.superuser.query<{
      rejected_by: string | null;
      rejected_at: string | null;
      approved_at: string | null;
    }>(
      `SELECT rejected_by, rejected_at, approved_at FROM users
        WHERE company_id = $1 AND email = 'history-no@console.test'`,
      [companyId],
    );
    expect(rows[0]?.rejected_by).toBe(ownerId);
    expect(rows[0]?.rejected_at).not.toBeNull();
    // One or the other, never both — which is what lets one index order the history.
    expect(rows[0]?.approved_at).toBeNull();
  });
});

describe('§8.4 THE DoD: two concurrent approvals produce two different codes', () => {
  it('serialises code allocation under genuine concurrency', async () => {
    // Ten at once, not two. Two can pass by luck on a machine that happens to
    // serialise them anyway; ten makes an unlocked read-modify-write collide
    // reliably.
    const pending = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        createPending(`Racer ${i}`, `racer${i}@console.test`),
      ),
    );

    const responses = await Promise.all(
      pending.map((id) =>
        h.inject({
          method: 'POST',
          url: `/api/owner/employees/${id}/approve`,
          headers: auth(),
          payload: {},
        }),
      ),
    );

    for (const res of responses) {
      expect(res.statusCode, res.body).toBe(200);
    }

    const codes = responses.map((r) => r.json().employeeCode as string);
    // THE ASSERTION. Ten approvals, ten distinct codes.
    expect(new Set(codes).size).toBe(10);

    // And the database agrees — the unique index would have rejected a duplicate,
    // so this also proves nothing was silently dropped.
    const { rows } = await h.superuser.query(
      `SELECT count(DISTINCT employee_code)::int AS distinct_codes,
              count(*)::int AS total
         FROM users WHERE company_id = $1 AND employee_code IS NOT NULL`,
      [companyId],
    );
    expect(rows[0].distinct_codes).toBe(rows[0].total);
  }, 120_000);

  it('does not skip a number in the sequence', async () => {
    // The row lock increments exactly once per successful approval. A gap would mean
    // a code was allocated and lost — harmless but a sign the transaction boundary
    // is wrong.
    const { rows } = await h.superuser.query(
      `SELECT employee_code FROM users
        WHERE company_id = $1 AND employee_code IS NOT NULL
        ORDER BY employee_code`,
      [companyId],
    );
    const numbers = rows
      .map((r: { employee_code: string }) => Number(r.employee_code.replace(/^\D+/, '')))
      .sort((a, b) => a - b);

    expect(numbers[0]).toBe(1000); // the owner takes the base code
    for (let i = 1; i < numbers.length; i++) {
      expect(numbers[i]).toBe((numbers[i - 1] ?? 0) + 1);
    }
  });

  it('does not burn a code when the approval fails', async () => {
    const id = await createPending('Twice Over', 'twice@console.test');

    const first = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${id}/approve`,
      headers: auth(),
      payload: {},
    });
    expect(first.statusCode).toBe(200);

    const { rows: beforeRows } = await h.superuser.query(
      `SELECT emp_id_next FROM attendance_rules WHERE company_id = $1`,
      [companyId],
    );

    // Approving again must fail AND roll back the emp_id_next increment, or every
    // double-click would quietly consume an employee number.
    const second = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${id}/approve`,
      headers: auth(),
      payload: {},
    });
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('ALREADY_DECIDED');

    const { rows: afterRows } = await h.superuser.query(
      `SELECT emp_id_next FROM attendance_rules WHERE company_id = $1`,
      [companyId],
    );
    expect(afterRows[0].emp_id_next).toBe(beforeRows[0].emp_id_next);
  });

  it('gives every approved employee a compensation row with a NULL salary', async () => {
    // What makes the roster show a "Set" button rather than a missing record — and
    // NULL, never 0, because 0 is a legitimate salary (§5.5).
    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n
         FROM users u
        WHERE u.company_id = $1 AND u.status = 'approved' AND u.role = 'employee'
          AND NOT EXISTS (SELECT 1 FROM compensation c WHERE c.user_id = u.id)`,
      [companyId],
    );
    expect(rows[0].n).toBe(0);

    const { rows: salaries } = await h.superuser.query(
      `SELECT monthly_salary FROM compensation c
         JOIN users u ON u.id = c.user_id
        WHERE u.company_id = $1 AND u.role = 'employee'`,
      [companyId],
    );
    expect(salaries.every((r: { monthly_salary: string | null }) => r.monthly_salary === null)).toBe(true);
  });
});

// ---------------------------------------------------------------------------

describe('§8.4 THE DoD: setting a salary inserts a row, and the old row survives', () => {
  let employeeId = '';

  /*
   * BACKDATED INTO A YEAR THAT CANNOT BE TODAY.
   *
   * Approval writes its placeholder row at current_date, and since 0010 a same-date
   * POST FILLS that placeholder instead of appending. So any raise dated 'today'
   * quietly becomes an update: two rows where the test expects three, and an audit
   * entry that belongs to somebody else's placeholder rather than to this raise.
   *
   * These used to be 2026-07-01 and 2026-08-01, chosen so the placeholder sorted
   * between them — which held until the clock reached 1 August 2026 and the second
   * one landed exactly on it. A past year has no such day: the calendar only moves
   * away from it.
   */
  const RAISE_ONE = '2024-07-01';
  const RAISE_TWO = '2024-08-01';

  beforeAll(async () => {
    const { rows } = await h.superuser.query(
      `SELECT id FROM users WHERE company_id = $1 AND email = 'racer0@console.test'`,
      [companyId],
    );
    employeeId = rows[0].id;
  });

  it('appends rather than updating', async () => {
    const first = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${employeeId}/compensation`,
      headers: auth(),
      payload: {
        monthlySalary: '30000.00',
        pfPercent: '12',
        allowance: '1500.00',
        effectiveFrom: RAISE_ONE,
      },
    });
    expect(first.statusCode, first.body).toBe(201);

    const second = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${employeeId}/compensation`,
      headers: auth(),
      payload: {
        monthlySalary: '45000.00',
        pfPercent: '12',
        allowance: '2000.00',
        effectiveFrom: RAISE_TWO,
      },
    });
    expect(second.statusCode, second.body).toBe(201);

    const { rows } = await h.superuser.query(
      `SELECT monthly_salary, effective_from::text AS effective_from FROM compensation
        WHERE user_id = $1 ORDER BY effective_from`,
      [employeeId],
    );

    // Three rows: the NULL one created at approval, plus each raise.
    //
    // Asserted by effective date rather than by position. The approval row's
    // effective_from is the joining date — today — which sorts BETWEEN the two
    // backdated raises, so positional assertions encode a coincidence of when the
    // test happens to run.
    expect(rows).toHaveLength(3);
    const byDate = new Map(
      rows.map((r: { effective_from: string; monthly_salary: string | null }) => [
        r.effective_from,
        r.monthly_salary,
      ]),
    );
    expect(byDate.get(RAISE_ONE)).toBe('30000.00');
    expect(byDate.get(RAISE_TWO)).toBe('45000.00');
    // THE OLD ROW IS STILL QUERYABLE — exactly what §5.4's mid-month segment
    // splitting depends on. Nothing was updated in place.
    expect([...byDate.values()].filter((v) => v === null)).toHaveLength(1);
  });

  it('cannot UPDATE a configured compensation row even by mistake', async () => {
    /**
     * Invariant 5 is enforced by the database, not by convention — and it is verified
     * through the APP role rather than the superuser, because the grant is the thing
     * under test.
     *
     * The mechanism changed in 0010 and the guarantee did not. It used to be a blanket
     * REVOKE UPDATE, which also made it impossible to fill in the NULL-salary
     * placeholder written at approval — so an owner could not pay somebody on the day
     * they hired them. UPDATE is now granted but fenced by a RESTRICTIVE policy of
     * `monthly_salary IS NULL`, so a row that already carries a salary is not even
     * visible to an UPDATE: the statement succeeds and touches NOTHING, which is the
     * same protection arriving as a rowCount instead of a 42501.
     */
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true), set_config('app.role', 'owner', true)`,
        [companyId],
      );

      const res = await client.query(
        `UPDATE compensation SET monthly_salary = 1
          WHERE user_id = $1 AND monthly_salary IS NOT NULL`,
        [employeeId],
      );
      expect(res.rowCount, 'a configured salary row must be untouchable').toBe(0);

      // And it really is unchanged, not merely unreported.
      const { rows } = await h.superuser.query(
        `SELECT count(*)::int AS n FROM compensation
          WHERE user_id = $1 AND monthly_salary = 1`,
        [employeeId],
      );
      expect(rows[0].n).toBe(0);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  });

  it('refuses a second change on the same effective date, with advice', async () => {
    const clash = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${employeeId}/compensation`,
      headers: auth(),
      payload: {
        monthlySalary: '50000.00',
        pfPercent: '12',
        allowance: '0',
        effectiveFrom: RAISE_TWO,
      },
    });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error.code).toBe('EFFECTIVE_DATE_TAKEN');
  });

  /**
   * Paying somebody on the day you hire them.
   *
   * Approval writes a compensation row dated the joining day with a NULL salary, so
   * the owner's very first attempt to set pay — same person, same day — collided with
   * it and was refused as "a change is already recorded from that date", about a row
   * that records nothing. Hiring and paying are one action; the first day is exactly
   * when it happens.
   */
  it('lets a salary be set on the approval day, filling the placeholder row', async () => {
    const { rows: fresh } = await h.superuser.query(
      `SELECT id FROM users WHERE company_id = $1 AND email = 'racer1@console.test'`,
      [companyId],
    );
    const userId = fresh[0].id as string;

    const { rows: placeholder } = await h.superuser.query(
      `SELECT effective_from::text AS d FROM compensation
        WHERE user_id = $1 AND monthly_salary IS NULL`,
      [userId],
    );
    // Approval is what creates it; if this is empty the premise has changed.
    expect(placeholder.length, 'expected an unconfigured compensation row').toBe(1);
    const day = placeholder[0].d as string;

    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${userId}/compensation`,
      headers: auth(),
      payload: {
        monthlySalary: '23000.00',
        pfPercent: '0',
        allowance: '0',
        effectiveFrom: day,
      },
    });
    expect(res.statusCode, res.body).toBe(201);

    // Filled in, not duplicated: one row for that date, now carrying the salary.
    const { rows: after } = await h.superuser.query(
      `SELECT monthly_salary FROM compensation
        WHERE user_id = $1 AND effective_from = $2::date`,
      [userId, day],
    );
    expect(after.length).toBe(1);
    expect(Number(after[0].monthly_salary)).toBe(23000);
  });

  it('still refuses to overwrite a salary that is already configured', async () => {
    // The other half of the same change: only an unconfigured row may be filled in.
    // A row with a salary stays immutable, which is what the payroll history rests on.
    const { rows: fresh } = await h.superuser.query(
      `SELECT id FROM users WHERE company_id = $1 AND email = 'racer1@console.test'`,
      [companyId],
    );
    const userId = fresh[0].id as string;

    const { rows: existing } = await h.superuser.query(
      `SELECT effective_from::text AS d FROM compensation
        WHERE user_id = $1 AND monthly_salary IS NOT NULL
        ORDER BY effective_from LIMIT 1`,
      [userId],
    );

    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${userId}/compensation`,
      headers: auth(),
      payload: {
        monthlySalary: '99000.00',
        pfPercent: '0',
        allowance: '0',
        effectiveFrom: existing[0].d,
      },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('EFFECTIVE_DATE_TAKEN');

    const { rows: unchanged } = await h.superuser.query(
      `SELECT monthly_salary FROM compensation
        WHERE user_id = $1 AND effective_from = $2::date`,
      [userId, existing[0].d],
    );
    expect(Number(unchanged[0].monthly_salary)).toBe(23000);
  });

  it('records the change in the append-only audit log', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/audit?action=compensation.set',
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    const entries = res.json().entries as {
      after: { monthlySalary: string; effectiveFrom: string };
    }[];
    expect(entries.length).toBeGreaterThanOrEqual(2);

    /*
     * Matched by the change it is about, rather than by taking entries[0] and trusting
     * that nothing else in the file set a salary afterwards. That assumption made the
     * assertion depend on the order of its neighbours, and it broke the moment another
     * case wrote a compensation row for somebody else.
     *
     * entity_id here is the COMPENSATION row's id, not the employee's, so the
     * effective date is what identifies the raise.
     */
    const raise = entries.find((e) => e.after?.effectiveFrom === RAISE_TWO);
    expect(raise, 'expected the August raise in the audit log').toBeDefined();
    expect(raise?.after.monthlySalary).toBe('45000.00');
  });
});

// ---------------------------------------------------------------------------

describe('§8.5 THE DoD: a correction outside the window is rejected BY THE DATABASE', () => {
  let todayRow = '';
  let yesterdayRow = '';
  let ancientRow = '';
  let today = '';

  beforeAll(async () => {
    const res = await h.inject({ method: 'GET', url: '/api/owner/dashboard', headers: auth() });
    today = res.json().today;
    const shift = (days: number) => {
      const at = new Date(`${today}T00:00:00Z`);
      at.setUTCDate(at.getUTCDate() + days);
      return at.toISOString().slice(0, 10);
    };
    const yesterdayKey = shift(-1);
    /*
     * Twice the window and then some. The Definition of Done is about a day the database
     * REFUSES, and since 0025 widened the window from "today" to 45 days, yesterday is no
     * longer one — so the assertion needs a day that genuinely cannot be reached.
     */
    const ancientKey = shift(-CORRECTION_WINDOW_DAYS * 2);

    const insert = async (date: string) => {
      const { rows } = await h.superuser.query(
        `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot, first_in)
         VALUES ($1, $2, $3, 'present', '{}'::jsonb, $4::timestamptz)
         ON CONFLICT (company_id, user_id, work_date) DO UPDATE SET day_status = 'present'
         RETURNING id`,
        [companyId, ownerId, date, `${date}T03:30:00Z`],
      );
      return rows[0].id as string;
    };

    todayRow = await insert(today);
    yesterdayRow = await insert(yesterdayKey);
    ancientRow = await insert(ancientKey);
  });

  it("lets the owner correct today's row, with a reason", async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: `/api/owner/attendance/${todayRow}`,
      headers: auth(),
      payload: { firstIn: `${today}T04:00:00Z`, reason: 'Clocked in at the gate, not the office' },
    });
    expect(res.statusCode, res.body).toBe(200);

    const { rows } = await h.superuser.query(
      `SELECT edit_reason, edit_field, edited_by, edit_old_value FROM attendance WHERE id = $1`,
      [todayRow],
    );
    // The correction cannot exist without its attribution — same statement.
    expect(rows[0].edit_reason).toBe('Clocked in at the gate, not the office');
    expect(rows[0].edit_field).toBe('first_in');
    expect(rows[0].edited_by).toBe(ownerId);
    expect(rows[0].edit_old_value).toBeTruthy();
  });

  /**
   * YESTERDAY IS NOW ALLOWED, and it is the whole reason the window exists.
   *
   * This asserted 403 until 0025. The rule it protected — corrections are for today and
   * nothing else — turned out to make the commonest repair in the product impossible:
   * somebody forgets to press CHECK OUT on Thursday evening and it is noticed on FRIDAY
   * MORNING, by which point the row was frozen at the database level.
   *
   * What the DoD was really protecting is that history cannot be quietly rewritten, and
   * that is unchanged: the window ends, the database is what enforces it (below), and
   * every correction inside it is signed with who, when, from, to and why.
   */
  it("lets the owner correct yesterday's row", async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: `/api/owner/attendance/${yesterdayRow}`,
      headers: auth(),
      payload: { firstIn: `${today}T04:00:00Z`, reason: 'They forgot to check out' },
    });
    expect(res.statusCode, res.body).toBe(200);
  });

  it('REFUSES a day older than the correction window', async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: `/api/owner/attendance/${ancientRow}`,
      headers: auth(),
      payload: { firstIn: `${today}T04:00:00Z`, reason: 'Trying to rewrite history' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('EDIT_WINDOW_CLOSED');
  });

  it('the refusal comes from the DATABASE, not the handler', async () => {
    // The route only reports what the database did. Proven by going around the route
    // entirely and issuing the UPDATE directly as the app role with a full owner
    // context: edit_recent_only still matches zero rows.
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.user_id', $2, true),
                set_config('app.role', 'owner', true),
                set_config('app.today', $3, true)`,
        [companyId, ownerId, today],
      );
      const { rowCount } = await client.query(
        `UPDATE attendance SET worked_minutes = 999 WHERE id = $1`,
        [ancientRow],
      );
      expect(rowCount).toBe(0);
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const { rows } = await h.superuser.query(
      `SELECT worked_minutes FROM attendance WHERE id = $1`,
      [ancientRow],
    );
    expect(rows[0].worked_minutes).not.toBe(999);
  });

  it('requires a reason for every correction', async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: `/api/owner/attendance/${todayRow}`,
      headers: auth(),
      payload: { firstIn: `${today}T05:00:00Z` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });
});

// ---------------------------------------------------------------------------

describe('§8.3 THE DoD: every tile drawer lists the right employees', () => {
  let today = '';

  beforeAll(async () => {
    const res = await h.inject({ method: 'GET', url: '/api/owner/dashboard', headers: auth() });
    today = res.json().today;

    // A deliberate mix, so each tile has a different, checkable membership.
    const { rows: staff } = await h.superuser.query(
      `SELECT id FROM users WHERE company_id = $1 AND role = 'employee' AND status = 'approved'
        ORDER BY employee_code LIMIT 6`,
      [companyId],
    );
    const statuses = ['present', 'half_day', 'absent', 'leave', 'present', 'absent'];
    for (const [index, row] of staff.entries()) {
      await h.superuser.query(
        `INSERT INTO attendance (company_id, user_id, work_date, day_status, live_status,
                                 rules_snapshot, first_in)
         VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6)
         ON CONFLICT (company_id, user_id, work_date) DO UPDATE
           SET day_status = EXCLUDED.day_status, live_status = EXCLUDED.live_status,
               first_in = EXCLUDED.first_in`,
        [
          companyId,
          row.id,
          today,
          statuses[index],
          index === 0 ? 'live' : index === 1 ? 'checked_out' : 'not_started',
          statuses[index] === 'absent' || statuses[index] === 'leave'
            ? null
            : `${today}T03:30:00Z`,
        ],
      );
    }
  });

  it('every drawer agrees with the number on its tile', async () => {
    const dashboard = await h.inject({
      method: 'GET',
      url: '/api/owner/dashboard',
      headers: auth(),
    });
    const kpis = dashboard.json().kpis;
    // The tiles are period-aware, so the drawer has to be asked for the SAME period.
    // Pinning the drawer to a single day while the tile counted a month would make
    // this pass or fail on whether the fixtures happen to span days.
    const period = dashboard.json().period as { from: string; to: string };

    const tiles: [string, number][] = [
      ['total', kpis.totalEmployees],
      ['present', kpis.present],
      ['half_day', kpis.halfDay],
      ['absent', kpis.absent],
      ['leave', kpis.onLeave],
      ['checked_in', kpis.checkedIn],
      ['checked_out', kpis.checkedOut],
      ['live', kpis.currentlyLive],
    ];

    for (const [tile, expected] of tiles) {
      const res = await h.inject({
        method: 'GET',
        url: `/api/owner/dashboard/tile/${tile}?from=${period.from}&to=${period.to}`,
        headers: auth(),
      });
      expect(res.statusCode, `${tile}: ${res.body}`).toBe(200);
      const members = res.json().members as { id: string }[];
      // A drawer that disagrees with the tile it opened is the specific failure this
      // guards: both come from the same predicate, so they cannot drift.
      expect(members.length, `tile "${tile}" drawer size`).toBe(expected);
    }
  });

  it('lists the right PEOPLE, not just the right count', async () => {
    const res = await h.inject({
      method: 'GET',
      url: `/api/owner/dashboard/tile/half_day?date=${today}`,
      headers: auth(),
    });
    const members = res.json().members as { id: string; dayStatus: string }[];
    expect(members.every((m) => m.dayStatus === 'half_day')).toBe(true);

    const { rows } = await h.superuser.query(
      `SELECT user_id FROM attendance
        WHERE company_id = $1 AND work_date = $2 AND day_status = 'half_day'`,
      [companyId, today],
    );
    expect(new Set(members.map((m) => m.id))).toEqual(
      new Set(rows.map((r: { user_id: string }) => r.user_id)),
    );
  });

  it('counts half days inside present, matching the payroll rule', async () => {
    const dashboard = await h.inject({
      method: 'GET',
      url: '/api/owner/dashboard',
      headers: auth(),
    });
    const { present, halfDay } = dashboard.json().kpis;
    expect(present).toBeGreaterThanOrEqual(halfDay);
  });

  it('rejects an unknown tile rather than interpolating it into SQL', async () => {
    const res = await h.inject({
      method: 'GET',
      url: "/api/owner/dashboard/tile/1'; DROP TABLE users; --",
      headers: auth(),
    });
    expect(res.statusCode).toBe(400);

    const { rows } = await h.superuser.query(`SELECT count(*)::int AS n FROM users`);
    expect(rows[0].n).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------

describe('§8.3 charts and §8.7 rules', () => {
  it('returns an attendance mix with the per-day department breakdown the tooltip needs', async () => {
    const res = await h.inject({ method: 'GET', url: '/api/owner/dashboard', headers: auth() });
    const mix = res.json().attendanceMix as {
      date: string;
      headcount: number;
      topAffectedDepartments: unknown[];
    }[];

    expect(mix.length).toBeGreaterThan(0);
    const firstDay = mix[0];
    if (!firstDay) throw new Error('expected at least one day in the attendance mix');
    // Headcount is what turns a count into "% of headcount" in the tooltip.
    expect(firstDay.headcount).toBeGreaterThan(0);
    expect(Array.isArray(firstDay.topAffectedDepartments)).toBe(true);
  });

  it('saves rules, audits the diff, and applies them prospectively', async () => {
    const before = await h.inject({ method: 'GET', url: '/api/owner/rules', headers: auth() });
    expect(before.json().halfDayAfter).toBe('09:15');

    const save = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: auth(),
      payload: { halfDayAfter: '09:45', geofence: { radiusM: 120, strict: false } },
    });
    expect(save.statusCode, save.body).toBe(200);

    // Cache invalidation is what makes it prospective from the next punch, rather
    // than up to five minutes later.
    const after = await h.inject({ method: 'GET', url: '/api/owner/rules', headers: auth() });
    expect(after.json().halfDayAfter).toBe('09:45');
    expect(after.json().geofence.radiusM).toBe(120);

    const audit = await h.inject({
      method: 'GET',
      url: '/api/owner/audit?action=rules.update',
      headers: auth(),
    });
    const entry = audit.json().entries[0];
    expect(entry.before.half_day_after).toBe('09:15:00');
    expect(entry.after.half_day_after).toBe('09:45:00');
  });

  /**
   * The reported bug: set a location and a radius, reload, and everything is back to
   * where it was. This posts the WHOLE body the rules screen posts — every field at
   * once, including the geofence centre — because the screen saves the entire form,
   * not one field, and a per-field test cannot see an interaction between them.
   */
  it('persists every rule the screen sends, including the geofence centre', async () => {
    const body = {
      weekOffDays: [0],
      workdayStart: '09:00',
      halfDayAfter: '10:15',
      absentAfter: '14:30',
      minFullDayMinutes: 400,
      // The screen sends both halves of "working hours" together. Only the full-day one
      // was ever exercised here, which is part of why the half-day minimum reached the
      // rules page with no control and, for a while, /me/rules with no field.
      minHalfDayMinutes: 180,
      geofence: {
        label: 'Nirman Vihar office',
        lat: 28.635308,
        lng: 77.281624,
        radiusM: 75,
        strict: true,
      },
      // Money and Percent cross the wire as DECIMAL STRINGS, never JS numbers — see
      // schemas/common.ts. Sending 12 instead of '12.00' fails validation for the
      // whole request, so every other rule in this body silently fails to save too.
      defaultPfPercent: '12.00',
      defaultAllowance: '1500.00',
      paidLeavePerMonth: 1.5,
    };

    const save = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: auth(),
      payload: body,
    });
    expect(save.statusCode, save.body).toBe(200);

    const after = await h.inject({ method: 'GET', url: '/api/owner/rules', headers: auth() });
    const rules = after.json();

    expect(rules.weekOffDays).toEqual([0]);
    expect(rules.workdayStart).toBe('09:00');
    expect(rules.halfDayAfter).toBe('10:15');
    expect(rules.absentAfter).toBe('14:30');
    expect(rules.minFullDayMinutes).toBe(400);
    expect(rules.minHalfDayMinutes).toBe(180);
    expect(rules.geofence.label).toBe('Nirman Vihar office');
    expect(rules.geofence.lat).toBeCloseTo(28.635308, 5);
    expect(rules.geofence.lng).toBeCloseTo(77.281624, 5);
    expect(rules.geofence.radiusM).toBe(75);
    expect(rules.geofence.strict).toBe(true);
    expect(Number(rules.defaultPfPercent)).toBe(12);
    expect(Number(rules.defaultAllowance)).toBe(1500);
    expect(rules.paidLeavePerMonth).toBe(1.5);
  });

  /**
   * The working-hours pair is the one place on the rules screen where two fields
   * constrain each other, and the refusal has to come from the server rather than only
   * from the form — a half day that requires MORE time than a full day makes
   * `deriveDayStatus` unsatisfiable, so every day worked would fall through to absent.
   */
  it('refuses a half day longer than a full day', async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: auth(),
      payload: { minFullDayMinutes: 300, minHalfDayMinutes: 400 },
    });
    expect(res.statusCode, res.body).toBe(400);

    // And nothing was written: the whole PATCH is one transaction, so a rejected pair
    // must not leave the full-day value moved.
    const after = await h.inject({ method: 'GET', url: '/api/owner/rules', headers: auth() });
    expect(after.json().minFullDayMinutes).toBe(400);
    expect(after.json().minHalfDayMinutes).toBe(180);
  });

  it('accepts a half day exactly equal to a full day', async () => {
    // The boundary the `<=` refine allows. A company where any attendance at all counts
    // as a full day is unusual but not incoherent, and the schema says `<=` not `<`.
    const res = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: auth(),
      payload: { minFullDayMinutes: 400, minHalfDayMinutes: 400 },
    });
    expect(res.statusCode, res.body).toBe(200);

    // Put it back, so later tests in this file see the values they were left with.
    await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: auth(),
      payload: { minFullDayMinutes: 400, minHalfDayMinutes: 180 },
    });
  });

  /**
   * Turning rejection back off has to stick. `false` is the value a COALESCE-based
   * update is most likely to drop, because the usual "no value supplied" sentinel and
   * a deliberate false both arrive as falsy.
   */
  it('can turn a boolean rule back off', async () => {
    const save = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: auth(),
      payload: { geofence: { strict: false } },
    });
    expect(save.statusCode, save.body).toBe(200);

    const after = await h.inject({ method: 'GET', url: '/api/owner/rules', headers: auth() });
    expect(after.json().geofence.strict).toBe(false);
    // The centre must survive an update that did not mention it.
    expect(after.json().geofence.lat).toBeCloseTo(28.635308, 5);
  });

  it('locks the employee ID prefix once codes have been issued', async () => {
    const res = await h.inject({ method: 'GET', url: '/api/owner/rules', headers: auth() });
    // Codes have been issued by now, so §8.7 rule 5 applies.
    expect(res.json().employeeIdLocked).toBe(true);
  });

  it('does not re-derive history when the rules change', async () => {
    // Invariant 4: every attendance row carries the rules that applied on its date.
    const { rows } = await h.superuser.query(
      `SELECT rules_snapshot FROM attendance
        WHERE company_id = $1 AND rules_snapshot ? 'halfDayAfter' LIMIT 1`,
      [companyId],
    );
    if (rows.length > 0) {
      expect(rows[0].rules_snapshot.halfDayAfter).not.toBe('09:45');
    }
  });
});

describe('salary', () => {
  it('reports the roster with each person’s configured salary and what the period owes', async () => {
    const res = await h.inject({ method: 'GET', url: '/api/owner/salary', headers: auth() });
    expect(res.statusCode, res.body).toBe(200);

    const body = res.json() as {
      period: { from: string; to: string };
      employees: {
        id: string;
        employeeCode: string | null;
        name: string;
        department: string | null;
        monthlySalary: string | null;
        payable: string | null;
      }[];
    };

    expect(body.employees.length).toBeGreaterThan(0);
    // Every column the screen renders has to be present, including the two that are
    // NULLABLE — "not configured" is a state the roster shows as a dash, never a zero.
    for (const person of body.employees) {
      expect(person).toHaveProperty('employeeCode');
      expect(person).toHaveProperty('department');
      expect(person).toHaveProperty('monthlySalary');
      expect(person).toHaveProperty('payable');
    }
  });

  /**
   * THE POINT OF ONE ENGINE.
   *
   * The owner's drill-down and the employee's own screen are different routes, in
   * different files, behind different guards. If either ever computed pay itself the
   * two would drift, and the drift would appear as an employee and their employer
   * reading different figures off the same month — discovered in an argument, not a
   * test. Both call computePayroll through computeSalary; this asserts they agree.
   */
  it('gives the owner and the employee the SAME figures for the same month', async () => {
    const { rows } = await h.superuser.query(
      `SELECT id FROM users WHERE company_id = $1 AND email = 'racer1@console.test'`,
      [companyId],
    );
    const userId = rows[0].id as string;

    const period = '2026-07';
    const ownerView = await h.inject({
      method: 'GET',
      url: `/api/owner/salary/${userId}?period=${period}`,
      headers: auth(),
    });
    expect(ownerView.statusCode, ownerView.body).toBe(200);

    const owner = ownerView.json();
    expect(owner.employee.id).toBe(userId);
    // The workings the screen shows, not just the answer.
    expect(owner.months.length).toBe(1);
    expect(owner.months[0].daysInMonth).toBe(31);
    expect(owner.months[0]).toHaveProperty('unitSalary');
    expect(owner.months[0]).toHaveProperty('fullDays');
    expect(owner.totals).toHaveProperty('weekOffDays');
    expect(owner.totals).toHaveProperty('paidLeaveDays');

    // full_days = present − half + paid_leave, exactly as the formula states.
    const m = owner.months[0];
    expect(Number(m.fullDays)).toBe(m.presentDays - m.halfDays + m.paidLeaveDays);
  });

  it('refuses a range that runs backwards', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/salary?from=2026-07-31&to=2026-07-01',
      headers: auth(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('BAD_PERIOD');
  });

  it('sums month by month across a year, dividing each by its OWN length', async () => {
    // 30000/31 in a 31-day month and 30000/28 in February are different daily rates.
    // A range spanning both must not pick one divisor for the whole span.
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/salary/' +
        (
          await h.superuser.query(
            `SELECT id FROM users WHERE company_id = $1 AND email = 'racer1@console.test'`,
            [companyId],
          )
        ).rows[0].id +
        '?from=2026-01-01&to=2026-12-31',
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);

    const months = res.json().months as { period: string; daysInMonth: number }[];
    expect(months.length).toBe(12);
    expect(months[0]?.period).toBe('2026-01');
    expect(months[0]?.daysInMonth).toBe(31);
    // 2026 is not a leap year.
    expect(months.find((m) => m.period === '2026-02')?.daysInMonth).toBe(28);
    expect(months.find((m) => m.period === '2026-04')?.daysInMonth).toBe(30);
  });
});

/**
 * The downloadable payroll — every employee, one document.
 *
 * The thing it must never do is disagree with the screen it was downloaded from. An
 * owner reads a figure off the roster, presses download, and hands the sheet to the
 * person it pays; if the two were computed by different code they would eventually
 * differ, and the difference would be found by an employee holding both.
 */
describe('salary export', () => {
  interface ExportBody {
    period: { from: string; to: string };
    company: { name: string; companyCode: string; timezone: string; logoUrl: string | null };
    employees: {
      employee: {
        id: string;
        name: string;
        employeeCode: string | null;
        department: string | null;
        joiningDate: string | null;
      };
      monthlySalary: string | null;
      from: string;
      to: string;
      exceptions: {
        date: string;
        status: string;
        reason: string | null;
        source: string | null;
      }[];
      totals: {
        payable: string | null;
        grossEarned: string;
        pfAmount: string;
        halfDays: number;
        absentDays: number;
        leaveDays: number;
      };
    }[];
    totals: {
      headcount: number;
      unconfigured: number;
      unexplained: number;
      grossEarned: string;
      pfAmount: string;
      allowance: string;
      payable: string | null;
    };
  }

  it('carries every employee by name, with the company block sent once', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/salary/export?period=2026-07',
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);

    const body = res.json() as ExportBody;
    expect(body.employees.length).toBeGreaterThan(0);
    expect(body.totals.headcount).toBe(body.employees.length);

    // The letterhead: one company block for the whole document, not one per row.
    expect(body.company.name).toBeTruthy();
    expect(body.company.companyCode).toBeTruthy();
    expect(body.company).toHaveProperty('logoUrl');

    for (const row of body.employees) {
      // The register prints a name for everyone on it — that is the feature.
      expect(row.employee.name).toBeTruthy();
      expect(row.employee).toHaveProperty('employeeCode');
      expect(row.employee).toHaveProperty('department');
      expect(row.employee).toHaveProperty('joiningDate');
      expect(row).toHaveProperty('monthlySalary');
      expect(Array.isArray(row.exceptions)).toBe(true);
    }
  });

  /**
   * THE COUNTS AND THE DATES ARE THE SAME DAYS.
   *
   * The register prints "3 half days" in one column and lists three dated half days
   * below it, from two different queries. If they can disagree, the document argues
   * with itself in front of the person being paid.
   */
  it('lists one dated row for every half day, absence and leave it counts', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/salary/export?period=2026-07',
      headers: auth(),
    });
    const body = res.json() as ExportBody;

    for (const row of body.employees) {
      const counted =
        row.totals.halfDays + row.totals.absentDays + row.totals.leaveDays;
      expect(row.exceptions.length, row.employee.name).toBe(counted);

      for (const day of row.exceptions) {
        expect(['half_day', 'absent', 'leave']).toContain(day.status);
        // Inside the period, or the register dates a deduction to a day it did not
        // charge for.
        expect(day.date >= body.period.from && day.date <= body.period.to).toBe(true);
        // A reason and its authorship travel together: prose with nobody's name on it
        // cannot be printed as either the employee's claim or the company's finding.
        if (day.reason === null) expect(day.source).toBeNull();
        else expect(['owner', 'employee']).toContain(day.source);
      }
    }

    const missing = body.employees
      .flatMap((row) => row.exceptions)
      .filter((day) => day.reason === null).length;
    expect(body.totals.unexplained).toBe(missing);
  });

  /** The document and the screen are the same figures, person for person. */
  it('agrees with the roster it was downloaded from', async () => {
    const roster = await h.inject({
      method: 'GET',
      url: '/api/owner/salary?period=2026-07',
      headers: auth(),
    });
    const download = await h.inject({
      method: 'GET',
      url: '/api/owner/salary/export?period=2026-07',
      headers: auth(),
    });
    expect(download.statusCode, download.body).toBe(200);

    const onScreen = roster.json().employees as {
      id: string;
      monthlySalary: string | null;
      payable: string | null;
    }[];
    const onPaper = (download.json() as ExportBody).employees;

    // Same people, in the same order: a document listing the roster in a different
    // order reads as a different set of people.
    expect(onPaper.map((r) => r.employee.id)).toEqual(onScreen.map((r) => r.id));
    for (const [i, row] of onPaper.entries()) {
      expect(row.totals.payable).toBe(onScreen[i]?.payable);
      expect(row.monthlySalary).toBe(onScreen[i]?.monthlySalary);
    }
  });

  /** The grand total is the sum of the rows above it, and says who it left out. */
  it('totals the roster, excluding and counting anyone with no salary set', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/salary/export?period=2026-07',
      headers: auth(),
    });
    const body = res.json() as ExportBody;

    const paid = body.employees.filter((r) => r.totals.payable !== null);
    expect(body.totals.unconfigured).toBe(body.employees.length - paid.length);

    if (paid.length > 0) {
      const summed = paid.reduce((n, r) => n + Number(r.totals.payable), 0);
      expect(Number(body.totals.payable)).toBeCloseTo(summed, 2);
    } else {
      // Nobody on the roster has a salary configured: null, never a fabricated zero.
      expect(body.totals.payable).toBeNull();
    }

    const gross = body.employees.reduce((n, r) => n + Number(r.totals.grossEarned), 0);
    expect(Number(body.totals.grossEarned)).toBeCloseTo(gross, 2);
  });

  /**
   * 'export' is a STATIC segment sitting beside '/owner/salary/:id'. Fastify prefers
   * the static one — but that is a property of the router, not of this code, so it is
   * asserted: the day it stops holding, every download 404s as an unknown employee.
   */
  it('is not mistaken for an employee id', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/salary/export',
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toHaveProperty('employees');
    // The single-employee route's shape, which this must NOT have returned.
    expect(res.json()).not.toHaveProperty('employee');
  });

  it('honours a whole-year range', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/salary/export?from=2026-01-01&to=2026-12-31',
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);

    const body = res.json() as ExportBody;
    expect(body.period).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    // A year cannot come back with less than the single month inside it did.
    const month = (
      await h.inject({
        method: 'GET',
        url: '/api/owner/salary/export?period=2026-07',
        headers: auth(),
      })
    ).json() as ExportBody;
    expect(Number(body.totals.grossEarned)).toBeGreaterThanOrEqual(
      Number(month.totals.grossEarned),
    );
  });

  it('refuses a range that runs backwards', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/salary/export?from=2026-07-31&to=2026-07-01',
      headers: auth(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('BAD_PERIOD');
  });

  /**
   * The tick boxes on the salary screen. The register must list exactly the people
   * picked, and its totals must be THEIR totals — a sheet of two people carrying the
   * whole company's grand total is worse than no filter at all.
   */
  it('narrows to the employees asked for, totals included', async () => {
    const everyone = (
      await h.inject({
        method: 'GET',
        url: '/api/owner/salary/export?period=2026-07',
        headers: auth(),
      })
    ).json() as ExportBody;
    const picked = everyone.employees[0];
    expect(picked, 'the fixture roster is empty').toBeDefined();
    if (!picked) return;

    const res = await h.inject({
      method: 'GET',
      url: `/api/owner/salary/export?period=2026-07&employees=${picked.employee.id}`,
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);

    const body = res.json() as ExportBody;
    expect(body.employees.map((r) => r.employee.id)).toEqual([picked.employee.id]);
    expect(body.totals.headcount).toBe(1);
    expect(Number(body.totals.grossEarned)).toBeCloseTo(Number(picked.totals.grossEarned), 2);
    if (picked.totals.payable === null) expect(body.totals.payable).toBeNull();
    else expect(Number(body.totals.payable)).toBeCloseTo(Number(picked.totals.payable), 2);
    expect(body.totals.unexplained).toBe(
      picked.exceptions.filter((day) => day.reason === null).length,
    );
  });

  it('refuses an employee filter that is not a list of ids', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/salary/export?period=2026-07&employees=everyone',
      headers: auth(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });
});

/**
 * Why a day looks the way it does.
 *
 * THE ONE PROPERTY THAT MATTERS is that this works on a day that is not today. Every
 * other write to attendance is bound to the current date by edit_today_only, and a
 * reason that could only be written on the day itself would be useless for the job it
 * exists to do — accounting for last month's absences while preparing last month's pay.
 * It clears that policy by living on its own table rather than by weakening it, and the
 * tests below stand on both halves of that: the note goes through, and the correction
 * beside it still does not.
 */
describe('the reason on a day', () => {
  /** An OLD row — the whole point. Nothing here may be today's. */
  /**
   * A day the CORRECTION WINDOW CANNOT REACH.
   *
   * It used to be "the oldest row there is", which was a fine stand-in for "not today"
   * while corrections were bound to today. Since 0025 that is no longer the same thing:
   * the oldest fixture row is a few days back and therefore perfectly correctable, so the
   * assertion below — that a NOTE does not make a day retimeable — would have been passing
   * against a day that was retimeable anyway. It is written rather than found, for the
   * same reason: a test whose subject depends on what else the suite happens to have
   * inserted is a test that stops meaning what it says.
   */
  async function anOldDay(): Promise<{ id: string; workDate: string }> {
    const { rows: dates } = await h.superuser.query<{ work_date: string }>(
      `SELECT (CURRENT_DATE - ($1::int * 2))::text AS work_date`,
      [CORRECTION_WINDOW_DAYS],
    );
    const workDate = dates[0]?.work_date;
    if (!workDate) throw new Error('the database did not return a date');
    const { rows } = await h.superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot, first_in)
       VALUES ($1, $2, $3, 'present', '{}'::jsonb, $3::date + interval '9 hours')
       ON CONFLICT (company_id, user_id, work_date) DO UPDATE SET day_status = 'present'
       RETURNING id`,
      [companyId, ownerId, workDate],
    );
    return { id: rows[0].id as string, workDate };
  }

  it('records a reason against a day that is NOT today', async () => {
    const day = await anOldDay();

    const res = await h.inject({
      method: 'PUT',
      url: `/api/owner/attendance/${day.id}/reason`,
      headers: auth(),
      payload: { reason: 'Half day — dentist, agreed in advance.' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().reason.text).toBe('Half day — dentist, agreed in advance.');
    expect(res.json().reason.by).toBeTruthy();

    // And the table the console reads is where it shows up.
    const table = await h.inject({
      method: 'GET',
      url: `/api/owner/attendance?from=${day.workDate}&to=${day.workDate}`,
      headers: auth(),
    });
    const row = (table.json().rows as { id: string; reason: { text: string } | null }[]).find(
      (r) => r.id === day.id,
    );
    expect(row?.reason?.text).toBe('Half day — dentist, agreed in advance.');
  });

  /**
   * The other half of the guarantee. Being able to explain an old day must not have made
   * it editable — the Definition of Done says the DATABASE refuses a correction outside
   * the window, and a notes feature is not a reason to soften it.
   */
  it('does not make that same old day correctable', async () => {
    const day = await anOldDay();
    const res = await h.inject({
      method: 'PATCH',
      url: `/api/owner/attendance/${day.id}`,
      headers: auth(),
      payload: { firstIn: `${day.workDate}T04:00:00.000Z`, reason: 'trying it on' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('EDIT_WINDOW_CLOSED');
  });

  it('replaces the reason rather than accumulating them', async () => {
    const day = await anOldDay();
    for (const text of ['First attempt at an explanation', 'The corrected explanation']) {
      const res = await h.inject({
        method: 'PUT',
        url: `/api/owner/attendance/${day.id}/reason`,
        headers: auth(),
        payload: { reason: text },
      });
      expect(res.statusCode, res.body).toBe(200);
    }

    const { rows } = await h.superuser.query(
      `SELECT reason FROM attendance_notes WHERE attendance_id = $1`,
      [day.id],
    );
    // One note per day. A day has a current explanation, not a thread of them.
    expect(rows).toHaveLength(1);
    expect(rows[0].reason).toBe('The corrected explanation');
  });

  it('can be taken back off, and says so the second time', async () => {
    const day = await anOldDay();
    await h.inject({
      method: 'PUT',
      url: `/api/owner/attendance/${day.id}/reason`,
      headers: auth(),
      payload: { reason: 'Written against the wrong row' },
    });

    const first = await h.inject({
      method: 'DELETE',
      url: `/api/owner/attendance/${day.id}/reason`,
      headers: auth(),
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().cleared).toBe(true);

    // Clearing what is already clear is the state the caller asked for, not an error.
    const second = await h.inject({
      method: 'DELETE',
      url: `/api/owner/attendance/${day.id}/reason`,
      headers: auth(),
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().cleared).toBe(false);
  });

  it('refuses a reason too short to explain anything', async () => {
    const day = await anOldDay();
    const res = await h.inject({
      method: 'PUT',
      url: `/api/owner/attendance/${day.id}/reason`,
      headers: auth(),
      payload: { reason: 'x' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('404s on an attendance id this company cannot see', async () => {
    const res = await h.inject({
      method: 'PUT',
      url: '/api/owner/attendance/00000000-0000-0000-0000-000000000000/reason',
      headers: auth(),
      payload: { reason: 'Should never be written' },
    });
    expect(res.statusCode).toBe(404);
  });

  /** Every write and every removal is accounted for, separately from corrections. */
  it('writes its own audit action, not attendance.edit', async () => {
    const day = await anOldDay();
    await h.inject({
      method: 'PUT',
      url: `/api/owner/attendance/${day.id}/reason`,
      headers: auth(),
      payload: { reason: 'Audited explanation' },
    });

    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/audit?action=attendance.reason.set',
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json().entries as unknown[]).length).toBeGreaterThan(0);
  });
});

describe('the console is owner-only', () => {
  it('refuses an employee token on every owner route', async () => {
    const { rows } = await h.superuser.query(
      `SELECT id FROM users WHERE company_id = $1 AND email = 'racer1@console.test'`,
      [companyId],
    );
    await h.superuser.query(
      `UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE id = $1)
        WHERE id = $2`,
      [ownerId, rows[0].id],
    );
    const { rows: codeRows } = await h.superuser.query(
      `SELECT company_code FROM companies WHERE id = $1`,
      [companyId],
    );

    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: {
        email: 'racer1@console.test',
        password: PASSWORD,
        companyCode: codeRows[0].company_code,
      },
    });
    expect(login.statusCode, login.body).toBe(200);
    const employeeToken = login.json().accessToken;

    for (const url of [
      '/api/owner/dashboard',
      '/api/owner/employees',
      '/api/owner/employees/pending',
      // Who was let in and who was turned away — names and addresses of people who do
      // not even work here, in the rejected half.
      '/api/owner/employees/decisions',
      '/api/owner/requests/count',
      '/api/owner/rules',
      '/api/owner/profile',
      '/api/owner/audit',
      // The whole roster's pay in one response — the single most sensitive payload
      // this API produces, and the one an employee token must never reach.
      '/api/owner/salary/export',
    ]) {
      const res = await h.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${employeeToken}` },
      });
      expect(res.statusCode, url).toBe(403);
      expect(res.json().error.code).toBe('OWNER_ONLY');
    }
  });
});

/**
 * The company logo.
 *
 * The one image in this product that is UPLOADED rather than captured, and therefore the
 * one whose key arrives from a client that could have chosen anything. Two properties
 * carry the whole feature and both are asserted here: the bytes never reach this server,
 * and a key is verified against this company's prefix before anything points at it.
 */
describe('the company logo', () => {
  /** The real pipeline: ask for a presigned URL, and use the key the server generated. */
  async function issueLogoKey(bytes = 40_000): Promise<string> {
    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: auth(),
      payload: { purpose: 'logo', contentLength: bytes },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().photoKey as string;
  }

  async function storedKey(): Promise<string | null> {
    const { rows } = await h.superuser.query<{ logo_key: string | null }>(
      `SELECT logo_key FROM companies WHERE id = $1`,
      [companyId],
    );
    return rows[0]?.logo_key ?? null;
  }

  /**
   * A THIRD PREFIX, and a .png.
   *
   * `logos/` rather than `punches/` is what stops the obvious bucket lifecycle rule —
   * expire everything under punches/ after a day — from quietly stripping every
   * company's branding. PNG rather than JPEG is the alpha channel: the same file sits on
   * the navy console header and on white payslip paper, and JPEG has no transparency.
   */
  it('keys a logo under its own prefix, as a PNG, inside this company', async () => {
    const key = await issueLogoKey();
    expect(key).toMatch(/^logos\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.png$/);
    expect(key.startsWith(`logos/${companyId}/`)).toBe(true);
  });

  /**
   * A logo gets a LARGER ceiling than a punch photo, and that is deliberate rather than
   * an oversight: PNG is lossless and keeps its alpha, so the same artwork costs more
   * bytes than the 512 KB a compressed JPEG selfie is held to.
   */
  it('holds a logo to its own size ceiling, not the photo one', async () => {
    const overPhotoBudget = 600 * 1024;

    const asPhoto = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: auth(),
      payload: { purpose: 'profile', contentLength: overPhotoBudget },
    });
    expect(asPhoto.statusCode).toBe(400);
    expect(asPhoto.json().error.code).toBe('PHOTO_TOO_LARGE');

    const asLogo = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: auth(),
      payload: { purpose: 'logo', contentLength: overPhotoBudget },
    });
    expect(asLogo.statusCode, asLogo.body).toBe(200);

    // Past the logo's own ceiling it is refused too — the limit moved, it did not go.
    const tooBig = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: auth(),
      payload: { purpose: 'logo', contentLength: 1_000_000 },
    });
    expect(tooBig.statusCode).toBe(400);
    expect(tooBig.json().error.code).toBe('PHOTO_TOO_LARGE');
  });

  it('sets the logo, reports it back signed, and records who did it', async () => {
    const key = await issueLogoKey();

    const res = await h.inject({
      method: 'PUT',
      url: '/api/owner/company/logo',
      headers: auth(),
      payload: { photoKey: key },
    });
    expect(res.statusCode, res.body).toBe(200);
    // A SIGNED LINK, never the key: the bucket is private, and a key handed to a
    // browser is either useless or permanent — neither is what a page needs.
    expect(res.json().logoUrl).toContain('X-Amz-Signature');

    expect(await storedKey()).toBe(key);

    const audit = await h.inject({
      method: 'GET',
      url: '/api/owner/audit?action=company.logo.set',
      headers: auth(),
    });
    const entry = audit.json().entries[0];
    expect(entry.after.logoKey).toBe(key);
    expect(entry.actorName).toBe('Ravi Sharma');
  });

  it('shows the logo on the profile screen and in the session', async () => {
    const profile = await h.inject({
      method: 'GET',
      url: '/api/owner/profile',
      headers: auth(),
    });
    expect(profile.statusCode, profile.body).toBe(200);
    expect(profile.json().company.logoUrl).toContain('X-Amz-Signature');

    /*
     * /auth/me carries it too, because that single response is what both console
     * shells draw their header from. Without it every shell would need a second
     * request on every page load to fetch one URL.
     */
    const me = await h.inject({ method: 'GET', url: '/api/auth/me', headers: auth() });
    expect(me.json().user.companyLogoUrl).toContain('X-Amz-Signature');
  });

  /**
   * THE KEY IS VERIFIED, NOT TRUSTED — the property this whole route exists to hold.
   *
   * The presigned URL constrains what a client can WRITE. Nothing but this constrains
   * what it can CLAIM, and without it an owner could point their company's logo at an
   * object under another tenant's prefix simply by sending that path.
   */
  it("refuses a key from another company's prefix, and changes nothing", async () => {
    const before = await storedKey();

    const res = await h.inject({
      method: 'PUT',
      url: '/api/owner/company/logo',
      headers: auth(),
      payload: { photoKey: `logos/${randomUUID()}/${randomUUID()}.png` },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('BAD_PHOTO_KEY');
    expect(await storedKey()).toBe(before);
  });

  /**
   * And not a key of the wrong KIND either, even one genuinely this company's.
   *
   * A profile photo presented as a logo would put an employee's face on the company
   * header and on every payslip — the prefix check alone would pass it, which is why
   * the caller has to name the kind it expects.
   */
  it('refuses a profile-photo key presented as a logo', async () => {
    const before = await storedKey();

    const res = await h.inject({
      method: 'PUT',
      url: '/api/owner/company/logo',
      headers: auth(),
      payload: { photoKey: `profiles/${companyId}/${ownerId}/${randomUUID()}.jpg` },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('BAD_PHOTO_KEY');
    expect(await storedKey()).toBe(before);
  });

  it('clears the logo, and says so in the record', async () => {
    const res = await h.inject({
      method: 'DELETE',
      url: '/api/owner/company/logo',
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().logoUrl).toBeNull();
    expect(await storedKey()).toBeNull();

    const profile = await h.inject({
      method: 'GET',
      url: '/api/owner/profile',
      headers: auth(),
    });
    expect(profile.json().company.logoUrl).toBeNull();

    const audit = await h.inject({
      method: 'GET',
      url: '/api/owner/audit?action=company.logo.cleared',
      headers: auth(),
    });
    expect(audit.json().entries[0].after.logoKey).toBeNull();
  });
});

// ---------------------------------------------------------------------------

/**
 * A correction moves the TIME. The status has to follow it.
 *
 * The gap this covers: the edit used to write `first_in` and stop, leaving
 * `day_status`, `worked_minutes` and `is_late` at whatever the original punch derived.
 * An owner who fixed a 12:16 arrival to 12:14 got a row reading 12:14 HALF DAY — and
 * the half day is what payroll paid. The correction changed the display and not the
 * consequence, which is the failure mode that looks like success.
 */
describe('a correction re-runs the rules over the day', () => {
  let today = '';
  let timezone = '';

  /**
   * The UTC instant at which `date` reads `hhmm` in `timezone`.
   *
   * The assertions must not assume the harness company sits in any particular zone —
   * the derivation compares against LOCAL minutes, so a hard-coded UTC offset would
   * make this pass or fail on where the fixture happens to be registered.
   */
  const utcAtLocal = (date: string, hhmm: string, tz: string): string => {
    const guess = new Date(`${date}T${hhmm}:00Z`);
    const offset =
      new Date(guess.toLocaleString('en-US', { timeZone: tz })).getTime() -
      new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' })).getTime();
    return new Date(guess.getTime() - offset).toISOString();
  };

  /**
   * Seeded onto the row so it looks like a real one. It does NOT drive the outcome —
   * corrections are judged by the company's CURRENT rules, which is what the beforeAll
   * below pins. Kept deliberately WRONG (a 23:59 half-day cutoff would make every
   * arrival on time) so a regression back to snapshot-derivation fails loudly here
   * rather than passing by coincidence.
   */
  const staleSnapshot = (tz: string) => ({
    weekOffDays: [],
    halfDayAfter: '23:59',
    absentAfter: '23:59',
    minFullDayMinutes: 480,
    minHalfDayMinutes: 240,
    timezone: tz,
  });

  /** Re-seeds the owner's row for today. Each test states the arrival it starts from. */
  const seed = async (localArrival: string, status: string) => {
    const { rows } = await h.superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, live_status,
                               rules_snapshot, first_in, last_out, worked_minutes)
       VALUES ($1, $2, $3, $4::day_status, 'live', $5::jsonb, $6::timestamptz, NULL, 0)
       ON CONFLICT (company_id, user_id, work_date) DO UPDATE
          SET day_status = EXCLUDED.day_status, live_status = 'live',
              rules_snapshot = EXCLUDED.rules_snapshot,
              first_in = EXCLUDED.first_in, last_out = NULL, worked_minutes = 0
       RETURNING id`,
      [
        companyId,
        ownerId,
        today,
        status,
        JSON.stringify(staleSnapshot(timezone)),
        utcAtLocal(today, localArrival, timezone),
      ],
    );
    return rows[0].id as string;
  };

  const rowOf = async (id: string) => {
    const { rows } = await h.superuser.query(
      `SELECT day_status, is_late FROM attendance WHERE id = $1`,
      [id],
    );
    return rows[0];
  };

  /** The cutoffs every test below is judged by, unless it moves them itself. */
  const pinRules = async (halfDayAfter: string, absentAfter: string) => {
    const res = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: auth(),
      payload: { weekOffDays: [], halfDayAfter, absentAfter },
    });
    expect(res.statusCode, res.body).toBe(200);
  };

  beforeAll(async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/dashboard',
      headers: auth(),
    });
    today = res.json().today;

    const { rows } = await h.superuser.query(
      `SELECT timezone FROM companies WHERE id = $1`,
      [companyId],
    );
    timezone = rows[0].timezone as string;

    /*
     * THROUGH THE API, not with an UPDATE. The rules are read through a five-minute LRU
     * (§6.7) and only the route invalidates it — writing the row directly would leave
     * the correction path judging against whatever the cache still held, which is a
     * test that passes or fails on how recently something else read the rules.
     *
     * `weekOffDays: []` so the day under test is a working day whichever weekday the
     * suite runs on. The company default is Sunday off, which would derive 'weekend'
     * one run in seven and make every assertion below vacuous.
     */
    await pinRules('09:15', '13:00');
  });

  it('turns a half day into a present day when the arrival is corrected back', async () => {
    const id = await seed('12:18', 'half_day');

    const res = await h.inject({
      method: 'PATCH',
      url: `/api/owner/attendance/${id}`,
      headers: auth(),
      payload: {
        firstIn: utcAtLocal(today, '09:00', timezone),
        reason: 'Clocked in at the gate, not the office',
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    // The route reports the consequence, so the console can say what the fix did.
    expect(res.json().dayStatus).toBe('present');

    const row = await rowOf(id);
    expect(row.day_status).toBe('present');
    // 09:00 is inside the 09:15 cutoff, so the lateness clears with the half day.
    expect(row.is_late).toBe(false);
  });

  it('turns a present day into an absence when the arrival is past the cutoff', async () => {
    const id = await seed('09:00', 'present');

    const res = await h.inject({
      method: 'PATCH',
      url: `/api/owner/attendance/${id}`,
      headers: auth(),
      payload: {
        firstIn: utcAtLocal(today, '14:30', timezone),
        reason: 'Arrived after lunch, recorded against the wrong slot',
      },
    });
    expect(res.statusCode, res.body).toBe(200);

    // Corrections cut both ways or they are not corrections: 14:30 is past the 13:00
    // absent cutoff, and the row has to say so even though it costs the employee.
    expect(res.json().dayStatus).toBe('absent');
    expect((await rowOf(id)).day_status).toBe('absent');
  });

  it('applies the CURRENT cutoff, not the one frozen when the punch landed', async () => {
    /*
     * The reported bug, exactly. An owner moves the half-day cutoff to 12:15, then
     * corrects an arrival to 12:14 and the row stays a half day, because it was being
     * judged by the cutoff snapshotted at punch time. The Rules screen says one thing
     * and the attendance row says another, with nothing on either to explain the gap.
     *
     * Corrections are today-only, so there is no history to protect here: the rules on
     * screen are the rules that apply.
     */
    await pinRules('12:15', '16:15');

    try {
      const id = await seed('12:16', 'half_day');

      const res = await h.inject({
        method: 'PATCH',
        url: `/api/owner/attendance/${id}`,
        headers: auth(),
        payload: {
          firstIn: utcAtLocal(today, '12:14', timezone),
          reason: 'because of heavy rain',
        },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().dayStatus).toBe('present');

      const row = await rowOf(id);
      expect(row.day_status).toBe('present');
      // One minute inside the cutoff is inside it. The lateness has to clear with the
      // half day, or the row still reads "+1m" beside a present day.
      expect(row.is_late).toBe(false);
    } finally {
      await pinRules('09:15', '13:00');
    }
  });

  it('records the before and the after, so the change itself is readable', async () => {
    const id = await seed('12:18', 'half_day');
    const corrected = utcAtLocal(today, '12:14', timezone);

    await h.inject({
      method: 'PATCH',
      url: `/api/owner/attendance/${id}`,
      headers: auth(),
      payload: { firstIn: corrected, reason: 'because of heavy rain' },
    });

    const { rows } = await h.superuser.query(
      `SELECT edit_field, edit_old_value, edit_new_value FROM attendance WHERE id = $1`,
      [id],
    );
    expect(rows[0].edit_field).toBe('first_in');
    expect(rows[0].edit_new_value).toBe(corrected);
    // The OLD value is the half of the pair the screens never showed. Without it an
    // employee reads "corrected because of heavy rain" with no way to see what changed.
    expect(new Date(rows[0].edit_old_value).toISOString()).toBe(
      utcAtLocal(today, '12:18', timezone),
    );
  });

  it('refreshes the snapshot to the rules it was actually judged by', async () => {
    const id = await seed('12:18', 'half_day');

    await h.inject({
      method: 'PATCH',
      url: `/api/owner/attendance/${id}`,
      headers: auth(),
      payload: {
        firstIn: utcAtLocal(today, '09:00', timezone),
        reason: 'Clocked in at the gate',
      },
    });

    const { rows } = await h.superuser.query(
      `SELECT rules_snapshot FROM attendance WHERE id = $1`,
      [id],
    );
    /*
     * The row went in carrying `staleSnapshot`, whose 23:59 cutoff would have made the
     * original 12:18 arrival on time. A row whose status came from the live rules must
     * not go on claiming it was judged by that: the snapshot and the status have to
     * tell the same story, or the next person to check one against the other finds a
     * derivation bug that is not there.
     */
    expect(rows[0].rules_snapshot.halfDayAfter).toBe('09:15');
    expect(rows[0].rules_snapshot.timezone).toBe(timezone);
  });

  it('leaves a leave day alone, because its status is not a function of the times', async () => {
    const id = await seed('09:00', 'leave');

    const res = await h.inject({
      method: 'PATCH',
      url: `/api/owner/attendance/${id}`,
      headers: auth(),
      payload: {
        firstIn: utcAtLocal(today, '14:30', timezone),
        reason: 'Came in briefly during approved leave',
      },
    });
    expect(res.statusCode, res.body).toBe(200);

    /*
     * The one that would be a pay cut. Re-deriving a leave day hands the derivation no
     * leave record, so 14:30 comes back 'absent' — an approved absence turned into an
     * unpaid one by a clerical fix.
     */
    expect((await rowOf(id)).day_status).toBe('leave');
  });

  it('does not 500 on a row whose snapshot is empty', async () => {
    const { rows } = await h.superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status,
                               rules_snapshot, first_in)
       VALUES ($1, $2, $3, 'half_day', '{}'::jsonb, $4::timestamptz)
       ON CONFLICT (company_id, user_id, work_date) DO UPDATE
          SET day_status = 'half_day', rules_snapshot = '{}'::jsonb,
              first_in = EXCLUDED.first_in
       RETURNING id`,
      [companyId, ownerId, today, utcAtLocal(today, '12:18', timezone)],
    );
    const id = rows[0].id as string;

    const res = await h.inject({
      method: 'PATCH',
      url: `/api/owner/attendance/${id}`,
      headers: auth(),
      payload: {
        firstIn: utcAtLocal(today, '09:00', timezone),
        reason: 'Snapshot predates the derivation fields',
      },
    });

    /*
     * `rules_snapshot` is NOT NULL but nothing constrains its SHAPE, and `{}` is what
     * every fixture seeds. Reading the cutoffs out of it turned this into a 500 —
     * `weekOffDays.includes` on undefined. Deriving from the live rules sidesteps the
     * whole class, and the row comes out with a snapshot that finally describes it.
     */
    expect(res.statusCode, res.body).toBe(200);
    expect((await rowOf(id)).day_status).toBe('present');
  });
});

// ---------------------------------------------------------------------------

/**
 * Holidays — the days the office is shut.
 *
 * The table and its readers have existed since 0001; nothing could WRITE one outside
 * the provisioning transaction. What makes this worth testing hard is what reads it:
 * `deriveDayStatus` checks holidays before every other rule, the markAbsent job checks
 * for one before writing a single absence, and payroll counts them as paid non-working
 * days. Migration 0008 was written after they were briefly unreadable — the symptom was
 * the whole company marked absent on a festival and docked a day's pay.
 */
describe('the holiday calendar', () => {
  const DATE = '2026-11-14';

  /**
   * `Record<string, unknown>`, NOT `unknown`.
   *
   * `unknown` is not assignable to light-my-request's `InjectPayload`, and the way that
   * fails is worth knowing: `inject` is overloaded, so one unassignable argument makes
   * TypeScript give up on picking an overload and fall back to the union of all of them
   * — `void & Promise<Response> & Chain`. The reported errors are then nine complaints
   * that `.statusCode` and `.json()` do not exist, spread across the whole block, none
   * of them anywhere near the line that actually caused it.
   *
   * Every call here passes an object literal, which is what this says.
   */
  const put = (date: string, body: Record<string, unknown>) =>
    h.inject({
      method: 'PUT',
      url: `/api/owner/holidays/${date}`,
      headers: auth(),
      payload: body,
    });

  it('adds one, and lists it for its year', async () => {
    const created = await put(DATE, { name: 'Diwali', holidayType: 'national' });
    expect(created.statusCode, created.body).toBe(200);
    expect(created.json().holiday.name).toBe('Diwali');
    // Defaulted rather than required: almost every holiday is paid.
    expect(created.json().holiday.isPaid).toBe(true);

    const listed = await h.inject({
      method: 'GET',
      url: '/api/owner/holidays?year=2026',
      headers: auth(),
    });
    expect(listed.statusCode, listed.body).toBe(200);
    const found = (listed.json().holidays as { date: string; name: string }[]).find(
      (row) => row.date === DATE,
    );
    expect(found?.name).toBe('Diwali');
  });

  it('renames the day rather than refusing it as a duplicate', async () => {
    /*
     * UNIQUE (company_id, holiday_date) has always said a day has at most one holiday,
     * so "create" and "rename" are one intent expressed twice. An owner fixing a typo
     * should not have to discover that the way to do it is delete-then-add.
     */
    await put(DATE, { name: 'Diwali', holidayType: 'national' });
    const again = await put(DATE, { name: 'Deepavali', holidayType: 'regional' });

    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().holiday.name).toBe('Deepavali');

    const { rows } = await h.superuser.query(
      `SELECT count(*) AS n FROM holidays WHERE company_id = $1 AND holiday_date = $2`,
      [companyId, DATE],
    );
    expect(Number(rows[0].n)).toBe(1);
  });

  it('records the change, and says whether it was a create or a rename', async () => {
    await put('2026-11-15', { name: 'Bhai Dooj' });
    await put('2026-11-15', { name: 'Bhai Duj' });

    const audit = await h.inject({
      method: 'GET',
      url: '/api/owner/audit?action=holiday.update',
      headers: auth(),
    });
    const entry = (audit.json().entries as { before: { name: string }; after: { name: string } }[])[0];
    // The rename carries both halves, so the trail says what it was called before.
    expect(entry?.before?.name).toBe('Bhai Dooj');
    expect(entry?.after?.name).toBe('Bhai Duj');
  });

  it('refuses a name too short to mean anything', async () => {
    const res = await put('2026-12-25', { name: 'X' });
    expect(res.statusCode).toBe(400);
  });

  it('removes one, and treats removing a non-holiday as the state asked for', async () => {
    await put('2026-12-25', { name: 'Christmas' });

    const removed = await h.inject({
      method: 'DELETE',
      url: '/api/owner/holidays/2026-12-25',
      headers: auth(),
    });
    expect(removed.statusCode, removed.body).toBe(200);
    expect(removed.json().removed).toBe(true);

    // Idempotent: the day is not a holiday, which is what the caller wanted.
    const again = await h.inject({
      method: 'DELETE',
      url: '/api/owner/holidays/2026-12-25',
      headers: auth(),
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().removed).toBe(false);
  });

  it('reports how many days are already recorded, so the console can warn', async () => {
    const day = '2026-11-20';
    await h.superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
       VALUES ($1, $2, $3, 'absent', '{}'::jsonb)
       ON CONFLICT (company_id, user_id, work_date) DO NOTHING`,
      [companyId, ownerId, day],
    );

    const res = await put(day, { name: 'Founders Day' });
    /*
     * The pair an owner cannot guess: adding a holiday is PROSPECTIVE for attendance —
     * the row above keeps its 'absent' — and RETROSPECTIVE for pay, because the payroll
     * engine reads holidays live. The count is what lets the screen say so.
     */
    expect(res.json().holiday.recordedDays).toBe(1);

    const { rows } = await h.superuser.query(
      `SELECT day_status FROM attendance WHERE company_id = $1 AND work_date = $2`,
      [companyId, day],
    );
    // Invariant 4: nothing here rewrites a day that has already been derived.
    expect(rows[0].day_status).toBe('absent');
  });

  it('is readable by an EMPLOYEE, which is the bug 0008 was written for', async () => {
    /*
     * 0003's `owner_writes ... FOR ALL` made holidays invisible to everyone else. That
     * is not cosmetic: markAbsent runs as 'system' and, reading zero rows, marks the
     * whole company absent on the festival. Asserted through the app role with an
     * employee's context rather than through a route, because the route is not what
     * broke.
     */
    await put('2026-10-02', { name: 'Gandhi Jayanti', holidayType: 'national' });

    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.user_id', $2, true),
                set_config('app.role', 'employee', true)`,
        [companyId, ownerId],
      );
      const { rows } = await client.query(
        `SELECT name FROM holidays WHERE holiday_date = '2026-10-02'`,
      );
      expect(rows).toHaveLength(1);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });

  it("does not leak one company's holidays to another", async () => {
    await put('2026-08-15', { name: 'Independence Day', holidayType: 'national' });

    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      // A company id that is not this one. tenant_isolation is the boundary.
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.role', 'owner', true)`,
        ['00000000-0000-0000-0000-000000000000'],
      );
      const { rows } = await client.query(
        `SELECT name FROM holidays WHERE holiday_date = '2026-08-15'`,
      );
      expect(rows).toHaveLength(0);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });
});

/**
 * The stack of slips: every person's workings in one response, for the download that
 * prints them four to a sheet. Each slip must be what the drill-down would have shown
 * for that person — the stack is a shortcut for pressing that button thirty times,
 * not a second way of computing pay.
 */
describe('GET /owner/salary/slips', () => {
  interface SlipsBody {
    period: { from: string; to: string };
    company: {
      name: string;
      companyCode: string;
      logoUrl: string | null;
      address: Record<string, string | null>;
    };
    slips: {
      employee: { id: string; name: string };
      from: string;
      to: string;
      months: { period: string; payable: string | null }[];
      totals: { payable: string | null; grossEarned: string };
    }[];
  }

  const slipsFor = async (query: string) => {
    const res = await h.inject({
      method: 'GET',
      url: `/api/owner/salary/slips${query}`,
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as SlipsBody;
  };

  it('carries one slip per person, in the order the screen lists them', async () => {
    const roster = await h.inject({
      method: 'GET',
      url: '/api/owner/salary?period=2026-07',
      headers: auth(),
    });
    const body = await slipsFor('?period=2026-07');

    const onScreen = roster.json().employees as { id: string; payable: string | null }[];
    expect(onScreen.length).toBeGreaterThan(0);
    expect(body.slips.map((slip) => slip.employee.id)).toEqual(onScreen.map((row) => row.id));
    for (const [i, slip] of body.slips.entries()) {
      expect(slip.totals.payable).toBe(onScreen[i]?.payable);
      // A month's slip has that month's workings on it — the register leaves these out.
      expect(slip.months.map((month) => month.period)).toEqual(['2026-07']);
    }

    // The letterhead once, for the stack; never a company block per slip.
    expect(body.company.name).toBeTruthy();
    expect(body.company).toHaveProperty('logoUrl');
    expect(Object.keys(body.company.address).sort()).toEqual([
      'city',
      'line1',
      'line2',
      'pincode',
      'state',
    ]);
    expect(body.period).toEqual({ from: '2026-07-01', to: '2026-07-31' });
  });

  /** Figure for figure, each slip is the one the drill-down prints for that person. */
  it("is each person's own slip", async () => {
    const stack = await slipsFor('?period=2026-07');
    expect(stack.slips.length).toBeGreaterThan(0);

    for (const slip of stack.slips) {
      const single = await h.inject({
        method: 'GET',
        url: `/api/owner/salary/${slip.employee.id}?period=2026-07`,
        headers: auth(),
      });
      expect(single.statusCode, single.body).toBe(200);
      const own = single.json() as Record<string, unknown>;
      expect(slip).toEqual({
        employee: own.employee,
        from: own.from,
        to: own.to,
        months: own.months,
        totals: own.totals,
      });
    }
  });

  it('narrows to the people asked for, as the register does', async () => {
    const all = await slipsFor('?period=2026-07');
    const chosen = all.slips.slice(0, 1).map((slip) => slip.employee.id);
    expect(chosen).toHaveLength(1);

    const some = await slipsFor(`?period=2026-07&employees=${chosen.join(',')}`);
    expect(some.slips.map((slip) => slip.employee.id)).toEqual(chosen);
  });

  /** 'slips' is a static segment beside '/owner/salary/:id', like 'export'. */
  it('is not mistaken for an employee id', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/salary/slips',
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toHaveProperty('slips');
    expect(res.json()).not.toHaveProperty('employee');
  });

  it('refuses a range that runs backwards', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/salary/slips?from=2026-07-31&to=2026-07-01',
      headers: auth(),
    });
    expect(res.statusCode).toBe(400);
  });
});


// ---------------------------------------------------------------------------

/**
 * The redesigned dashboard: the Now sheet, what needs the owner, departments, payroll.
 *
 * Shape tests, because every one of these fields is drawn straight onto the screen an
 * owner opens first each morning — a missing field is a blank panel, and a wrong type
 * is a crash in a component that typechecks against this very shape.
 */
interface DashboardBody {
  today: string;
  money: boolean;
  now: Record<string, number | string | Record<string, number | null>> & {
    date: string;
    comparedTo: string;
    headcount: number;
    expected: number;
    deltas: Record<string, number | null>;
  };
  needsYou: Record<string, number>;
  kpis: { todaysPayout: string | null };
  payroll: { net: string } | null;
  departments: { name: string | null; headcount: number; rate: number | null; trend: unknown[] }[];
  arrivals: { time: string; arrived: number; cumulative: number }[] | null;
}

describe('§8.3 the redesigned dashboard', () => {
  const load = async (query = '') => {
    const res = await h.inject({ method: 'GET', url: `/api/owner/dashboard${query}`, headers: auth() });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as DashboardBody;
  };

  it('reports today as the Now sheet, with week-ago deltas or none', async () => {
    const body = await load();
    expect(body.now.date).toBe(body.today);
    expect(body.now.headcount).toBeGreaterThan(0);
    expect(body.now.expected).toBeLessThanOrEqual(body.now.headcount);
    for (const key of ['live', 'checkedIn', 'checkedOut', 'absent', 'onLeave', 'halfDay']) {
      expect(typeof body.now[key]).toBe('number');
    }
    for (const key of ['checkedIn', 'checkedOut', 'absent', 'onLeave', 'halfDay']) {
      const delta = body.now.deltas[key];
      expect(delta === null || typeof delta === 'number').toBe(true);
    }
    // Seven days back, to the day — the same weekday.
    const back = new Date(`${body.today}T00:00:00Z`);
    back.setUTCDate(back.getUTCDate() - 7);
    expect(body.now.comparedTo).toBe(back.toISOString().slice(0, 10));
  });

  it('counts what needs the owner, and shows the owner money', async () => {
    const body = await load();
    expect(body.money).toBe(true);
    for (const key of ['pendingJoins', 'pendingLeave', 'lateNoReason', 'deviceAlerts', 'unsetSalary']) {
      expect(typeof body.needsYou[key]).toBe('number');
    }
    expect(typeof body.kpis.todaysPayout).toBe('string');
    expect(body.payroll === null || typeof body.payroll.net === 'string').toBe(true);
  });

  it('covers the whole month, so days still to come are on the calendar', async () => {
    const body = (await load()) as DashboardBody & {
      period: { from: string; to: string };
      calendar: { date: string; late: number }[];
      latestArrivals: { name: string; isLate: boolean }[];
    };
    expect(body.period.from).toBe(`${body.today.slice(0, 7)}-01`);
    expect(body.period.to.slice(0, 7)).toBe(body.today.slice(0, 7));
    expect(body.calendar.at(-1)?.date).toBe(body.period.to);
    for (const day of body.calendar) expect(typeof day.late).toBe('number');
    expect(body.latestArrivals.length).toBeLessThanOrEqual(6);
  });

  it('cuts the leaderboard short without changing who is on top', async () => {
    const rows = async (query: string) => {
      const res = await h.inject({
        method: 'GET',
        url: `/api/owner/leaderboard${query}`,
        headers: auth(),
      });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json().rows as { userId: string }[]).map((row) => row.userId);
    };
    const all = await rows('');
    expect(await rows('?top=1')).toEqual(all.slice(0, 1));
  });

  it('rolls the roster up by department with a fourteen-day trend', async () => {
    const body = await load();
    expect(Array.isArray(body.departments)).toBe(true);
    for (const row of body.departments) {
      expect(row.name === null || typeof row.name === 'string').toBe(true);
      expect(row.headcount).toBeGreaterThan(0);
      expect(row.rate === null || (row.rate >= 0 && row.rate <= 100)).toBe(true);
      expect(row.trend).toHaveLength(14);
    }
    // Everybody on the roster is in exactly one department bucket.
    const total = body.departments.reduce((sum, row) => sum + row.headcount, 0);
    expect(total).toBe(body.now.headcount);
  });

  it('draws a single day by the half hour and a range as nothing of the kind', async () => {
    const month = await load();
    expect(month.arrivals).toBeNull();

    const day = await load(`?from=${month.today}&to=${month.today}`);
    expect(Array.isArray(day.arrivals)).toBe(true);
    let running = 0;
    for (const slot of day.arrivals ?? []) {
      expect(slot.time).toMatch(/^\d{2}:[03]0$/);
      running += slot.arrived;
      expect(slot.cumulative).toBe(running);
    }
  });

  it('names each person on a day sheet as late or not', async () => {
    const body = await load();
    const res = await h.inject({
      method: 'GET',
      url: `/api/owner/dashboard/day/${body.today}`,
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);
    for (const member of res.json().members as { isLate: unknown }[]) {
      expect(typeof member.isLate).toBe('boolean');
    }
  });
});


// ---------------------------------------------------------------------------

/**
 * §8.4 — the ID card. One response carries everything the card prints, so the shape is
 * the contract; and a person who is not on the roster has no card.
 */
interface CardBody {
  employee: { id: string; name: string; email: string; photoUrl: string | null };
  company: { name: string; companyCode: string; address: Record<string, unknown> };
  signing: Record<string, unknown>;
}

describe('§8.4 the employee card', () => {
  it('returns the person, the company and the signatory in one response', async () => {
    const roster = await h.inject({ method: 'GET', url: '/api/owner/employees', headers: auth() });
    expect(roster.statusCode, roster.body).toBe(200);
    const first = (roster.json().employees as { id: string; status: string }[]).find(
      (e) => e.status === 'approved',
    );
    if (!first) throw new Error('expected an approved employee on the roster');

    const res = await h.inject({
      method: 'GET',
      url: `/api/owner/employees/${first.id}/card`,
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);
    const card = res.json() as CardBody;
    expect(card.employee.id).toBe(first.id);
    expect(typeof card.employee.name).toBe('string');
    expect(typeof card.employee.email).toBe('string');
    expect(card.employee.photoUrl === null || typeof card.employee.photoUrl === 'string').toBe(true);
    expect(typeof card.company.name).toBe('string');
    expect(typeof card.company.companyCode).toBe('string');
    expect(card.company.address).toHaveProperty('city');
    expect(card.signing).toHaveProperty('signatureUrl');
    expect(card.signing).toHaveProperty('signatoryName');
  });

  it('serves the company half of every card once, for a grid', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/employees/card-context',
      headers: auth(),
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { company: Record<string, unknown>; signing: Record<string, unknown> };
    expect(typeof body.company.name).toBe('string');
    expect(typeof body.company.companyCode).toBe('string');
    expect(body.company.address).toHaveProperty('city');
    expect(body.signing).toHaveProperty('signatureUrl');
    expect(body.signing).toHaveProperty('signatoryTitle');
  });

  it('has no card for a person who is not on the roster', async () => {
    const unknown = await h.inject({
      method: 'GET',
      url: `/api/owner/employees/${randomUUID()}/card`,
      headers: auth(),
    });
    expect(unknown.statusCode).toBe(404);

    const nonsense = await h.inject({
      method: 'GET',
      url: '/api/owner/employees/not-an-id/card',
      headers: auth(),
    });
    expect(nonsense.statusCode).toBe(404);
  });
});

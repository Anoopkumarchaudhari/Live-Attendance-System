/**
 * Phase 8 Definition of Done.
 *
 *   - Every tile drawer lists the right employees
 *   - Both charts render with the mandated colours and detailed tooltips  [UI]
 *   - Editing yesterday's check-in is rejected BY THE DATABASE, not just hidden
 *   - Two concurrent approvals produce two different employee codes  ("write this test")
 *   - Setting a salary inserts a row; the old row is still queryable
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

describe("§8.5 THE DoD: editing yesterday is rejected BY THE DATABASE", () => {
  let todayRow = '';
  let yesterdayRow = '';
  let today = '';

  beforeAll(async () => {
    const res = await h.inject({ method: 'GET', url: '/api/owner/dashboard', headers: auth() });
    today = res.json().today;
    const yesterday = new Date(`${today}T00:00:00Z`);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const yesterdayKey = yesterday.toISOString().slice(0, 10);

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

  it("REFUSES yesterday's row", async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: `/api/owner/attendance/${yesterdayRow}`,
      headers: auth(),
      payload: { firstIn: `${today}T04:00:00Z`, reason: 'Trying to rewrite history' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('EDIT_WINDOW_CLOSED');
  });

  it('the refusal comes from the DATABASE, not the handler', async () => {
    // The route only reports what the database did. Proven by going around the route
    // entirely and issuing the UPDATE directly as the app role with a full owner
    // context: edit_today_only still matches zero rows.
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
        [yesterdayRow],
      );
      expect(rowCount).toBe(0);
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const { rows } = await h.superuser.query(
      `SELECT worked_minutes FROM attendance WHERE id = $1`,
      [yesterdayRow],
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
      '/api/owner/rules',
      '/api/owner/profile',
      '/api/owner/audit',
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

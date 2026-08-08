/**
 * Phase 9 Definition of Done.
 *
 *   - A pending employee cannot reach any console route (test the SERVER, not the UI)
 *   - An employee querying attendance history gets only their own rows — verified at
 *     the DB level
 *   - Leave request -> owner approval -> the day flips to `leave` on both calendars
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;
let companyId = '';
let companyCode = '';
let ownerToken = '';

const PASSWORD = 'a-sufficiently-long-password';

/** Two colleagues, so "only their own rows" has something to be wrong about. */
const staff: Record<'priya' | 'arjun' | 'pending', { id: string; token: string }> = {
  priya: { id: '', token: '' },
  arjun: { id: '', token: '' },
  pending: { id: '', token: '' },
};

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Employee Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@emp9.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@emp9.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: { email: 'owner@emp9.test', purpose: 'signup', code: latestOtpFor(h, 'owner@emp9.test') },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });
  ownerToken = complete.json().accessToken;
  companyCode = complete.json().companyCode;

  const { rows } = await h.superuser.query(
    `SELECT id FROM companies WHERE name = 'Employee Works'`,
  );
  companyId = rows[0].id;

  // The owner's own password hash, reused so these accounts can actually sign in.
  const { rows: hash } = await h.superuser.query(
    `SELECT password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
    [companyId],
  );

  const create = async (name: string, email: string, status: string) => {
    const { rows: created } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash)
       VALUES ($1, 'employee', $2, $3, $4, $5) RETURNING id`,
      [companyId, status, name, email, hash[0].password_hash],
    );
    return created[0].id as string;
  };

  staff.priya.id = await create('Priya Menon', 'priya@emp9.test', 'pending');
  staff.arjun.id = await create('Arjun Nair', 'arjun@emp9.test', 'pending');
  staff.pending.id = await create('Never Approved', 'waiting@emp9.test', 'pending');

  // Approve two of the three through the real endpoint, so they get real codes and
  // real compensation rows.
  for (const key of ['priya', 'arjun'] as const) {
    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${staff[key].id}/approve`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { joiningDate: '2026-01-01' },
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  for (const key of ['priya', 'arjun', 'pending'] as const) {
    const email =
      key === 'priya' ? 'priya@emp9.test' : key === 'arjun' ? 'arjun@emp9.test' : 'waiting@emp9.test';
    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email, password: PASSWORD, companyCode },
    });
    expect(login.statusCode, `${key}: ${login.body}`).toBe(200);
    staff[key].token = login.json().accessToken;
  }
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

const as = (token: string) => ({ authorization: `Bearer ${token}` });

// ---------------------------------------------------------------------------

describe('THE DoD: a pending employee cannot reach any console route', () => {
  /** Every employee route except the one that exists to report being pending. */
  const CONSOLE_ROUTES = [
    '/api/me/profile',
    '/api/me/dashboard',
    '/api/me/attendance',
    '/api/me/leave',
    '/api/me/rules',
    '/api/me/payroll',
  ];

  it('refuses every one of them, from the SERVER', async () => {
    // Not "the links are hidden" — the server is asked directly, with a valid token
    // for a real account that simply has not been approved.
    for (const url of CONSOLE_ROUTES) {
      const res = await h.inject({ method: 'GET', url, headers: as(staff.pending.token) });
      expect(res.statusCode, url).toBe(403);
      expect(res.json().error.code, url).toBe('APPROVAL_PENDING');
    }
  });

  it('refuses the punch endpoints too', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/check-in',
      headers: as(staff.pending.token),
      payload: {
        photoKey: null,
        coords: { lat: 15.49, lng: 73.82, accuracy: 10 },
        clientEventId: '11111111-1111-1111-1111-111111111111',
        punchedAt: new Date().toISOString(),
      },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('APPROVAL_PENDING');
  });

  it('refuses the owner console as well', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/dashboard',
      headers: as(staff.pending.token),
    });
    expect(res.statusCode).toBe(403);
  });

  it('DOES let them see their own status — the one screen they can reach', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/status',
      headers: as(staff.pending.token),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'pending', companyName: 'Employee Works' });
    expect(res.json().requestedAt).toBeTruthy();
  });

  it('opens up the moment the owner approves', async () => {
    const before = await h.inject({
      method: 'GET',
      url: '/api/me/profile',
      headers: as(staff.pending.token),
    });
    expect(before.statusCode).toBe(403);

    await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${staff.pending.id}/approve`,
      headers: as(ownerToken),
      payload: {},
    });

    // Status is read live rather than carried in the token, so approval takes effect
    // on the next request instead of after the access token expires.
    const after = await h.inject({
      method: 'GET',
      url: '/api/me/profile',
      headers: as(staff.pending.token),
    });
    expect(after.statusCode, after.body).toBe(200);
  });
});

// ---------------------------------------------------------------------------

describe('THE DoD: an employee sees only their own rows', () => {
  beforeAll(async () => {
    // Attendance for BOTH colleagues on the same dates. If scoping were missing, one
    // would see the other's rows and the counts would be double.
    for (const key of ['priya', 'arjun'] as const) {
      for (const day of ['2026-07-06', '2026-07-07', '2026-07-08']) {
        await h.superuser.query(
          `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
           VALUES ($1, $2, $3, 'present', '{}'::jsonb)
           ON CONFLICT (company_id, user_id, work_date) DO NOTHING`,
          [companyId, staff[key].id, day],
        );
      }
    }
  });

  it('returns only their own attendance over HTTP', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/attendance?from=2026-07-01&to=2026-07-31',
      headers: as(staff.priya.token),
    });
    expect(res.statusCode, res.body).toBe(200);

    const rows = res.json().rows as { id: string }[];
    expect(rows).toHaveLength(3);

    // Every returned row must belong to Priya. Checked against the database rather
    // than trusting the response's own shape.
    const { rows: owners } = await h.superuser.query(
      `SELECT DISTINCT user_id FROM attendance WHERE id = ANY($1)`,
      [rows.map((r) => r.id)],
    );
    expect(owners).toHaveLength(1);
    expect(owners[0].user_id).toBe(staff.priya.id);
  });

  it('IS ENFORCED AT THE DATABASE, not by a WHERE clause', async () => {
    // The DoD's wording. This runs the bare query the route runs — no user_id
    // predicate anywhere — with only Priya's context set, straight through the app
    // role. Six rows exist for the period; RLS returns three.
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.user_id', $2, true),
                set_config('app.role', 'employee', true)`,
        [companyId, staff.priya.id],
      );
      const { rows } = await client.query(
        `SELECT user_id FROM attendance WHERE work_date BETWEEN '2026-07-01' AND '2026-07-31'`,
      );
      await client.query('COMMIT');

      expect(rows).toHaveLength(3);
      expect(new Set(rows.map((r: { user_id: string }) => r.user_id))).toEqual(
        new Set([staff.priya.id]),
      );
    } finally {
      client.release();
    }

    // And the same period really does hold six rows for the company.
    const { rows: all } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM attendance
        WHERE company_id = $1 AND work_date BETWEEN '2026-07-01' AND '2026-07-31'`,
      [companyId],
    );
    expect(all[0].n).toBe(6);
  });

  it('scopes compensation to the caller too', async () => {
    await h.inject({
      method: 'POST',
      url: `/api/owner/employees/${staff.arjun.id}/compensation`,
      headers: as(ownerToken),
      payload: {
        monthlySalary: '99999.00',
        pfPercent: '0',
        allowance: '0',
        effectiveFrom: '2026-06-01',
      },
    });

    const res = await h.inject({
      method: 'GET',
      url: '/api/me/profile',
      headers: as(staff.priya.token),
    });
    // Priya's own row, which has no salary set — never Arjun's 99999.
    expect(res.json().compensation?.monthlySalary ?? null).toBeNull();
  });

  /**
   * THE OWNER IS AN EMPLOYEE TOO, and their own record must still be their own.
   *
   * Every /me/ route ran queries that named no user and leaned entirely on the
   * `self_or_owner` RLS policy — which reads `app_is_owner() OR user_id =
   * app_user_id()`. That is correct for an employee and WRONG for an owner: the first
   * branch short-circuits, RLS stops narrowing, and the owner's own "Your month",
   * "This is your own record only" and payslip quietly fill up with everybody's rows.
   *
   * Asserted from the owner's side because that is the only role that can see the
   * failure. An employee could never have detected it.
   */
  it("shows the owner only their OWN record on the employee console", async () => {
    // Staff rows exist for July from the fixture above; give the owner exactly one, on
    // a date nobody else has, so "only mine" is countable rather than a judgement call.
    const { rows: owner } = await h.superuser.query(
      `SELECT id FROM users WHERE company_id = $1 AND role = 'owner'`,
      [companyId],
    );
    await h.superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, live_status,
                               rules_snapshot, first_in)
       VALUES ($1, $2, '2026-07-02', 'present', 'checked_out', '{}'::jsonb,
               '2026-07-02T03:30:00Z')
       ON CONFLICT (company_id, user_id, work_date) DO UPDATE SET day_status = 'present'`,
      [companyId, owner[0].id],
    );

    const res = await h.inject({
      method: 'GET',
      url: '/api/me/attendance?from=2026-07-01&to=2026-07-31',
      headers: as(ownerToken),
    });
    expect(res.statusCode, res.body).toBe(200);

    const rows = res.json().rows as { workDate: string }[];
    expect(rows.length, 'the owner must see only their own day').toBe(1);
    expect(rows[0]?.workDate).toBe('2026-07-02');

    // The dashboard calendar is the same query in a different shape.
    const dash = await h.inject({
      method: 'GET',
      url: '/api/me/dashboard?period=2026-07',
      headers: as(ownerToken),
    });
    const calendar = dash.json().calendar as { date: string; dayStatus: string | null }[];

    /*
     * EVERY DAY OF THE MONTH HAS A CELL, whether or not anything happened on it — that
     * is what lets the console lay the month out as a calendar, with Sundays and days
     * still to come in their real weekday columns rather than missing.
     *
     * So "only my own rows" is now counted in the days that carry a STATUS. A staff
     * member's attendance leaking through this query would show up as a second
     * classified day, which is exactly what this asserts against.
     */
    expect(calendar.length, 'every day of July must have a cell').toBe(31);

    const recorded = calendar.filter((day) => day.dayStatus !== null);
    expect(
      recorded.map((day) => day.date),
      'the calendar must not include staff days',
    ).toEqual(['2026-07-02']);
  });

  /**
   * The calendar is a CALENDAR, not a list of the days something happened on.
   *
   * It was grouped straight off the attendance table, and the markAbsent job writes no
   * row for a week-off — so an employee's own Sundays were missing from their own month,
   * as was every day still to come in it. A July with attendance on the 1st, 3rd and 6th
   * came back as three cells, which the console then laid out in the first three columns
   * of a seven-wide grid: it looked like a calendar and was three days out of true.
   */
  it('gives the calendar every day of the month, week-offs and all', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/dashboard?period=2026-07',
      headers: as(staff.priya.token),
    });
    expect(res.statusCode, res.body).toBe(200);

    const calendar = res.json().calendar as {
      date: string;
      dayStatus: string | null;
      isWeekOff: boolean;
    }[];

    // Contiguous, ordered, and the whole month — not "the days with rows".
    expect(calendar.map((day) => day.date)).toEqual(
      Array.from({ length: 31 }, (_, i) => `2026-07-${String(i + 1).padStart(2, '0')}`),
    );

    /*
     * The week-off comes from the owner's RULE, not from an attendance row, which is the
     * only way a FUTURE Sunday can be known to be a Sunday off. The default working week
     * is Monday to Friday (DEFAULT_WEEK_OFF_DAYS='0,6').
     */
    for (const sunday of ['2026-07-05', '2026-07-12', '2026-07-19', '2026-07-26']) {
      expect(calendar.find((day) => day.date === sunday)?.isWeekOff, sunday).toBe(true);
    }
    // 2026-07-01 is a Wednesday, and a Wednesday is worked.
    expect(calendar.find((day) => day.date === '2026-07-01')?.isWeekOff).toBe(false);
  });

  /**
   * The logo is the OWNER'S to set, and the refusal lands where the request is made.
   *
   * Claiming a logo is already behind requireOwner, so an employee could never make one
   * appear — but the presigned URL is what would let them write objects into the
   * company's logos/ prefix, which is deliberately exempt from the daily purge.
   */
  it('refuses an employee a logo upload URL', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: as(staff.priya.token),
      payload: { purpose: 'logo', contentLength: 40_000 },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('OWNER_ONLY');

    // A punch photo on the same route is still theirs to take.
    const punch = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: as(staff.priya.token),
      payload: { purpose: 'punch', contentLength: 40_000 },
    });
    expect(punch.statusCode, punch.body).toBe(200);
  });

  it('never lets an employee edit their own salary', async () => {
    // The update route accepts no compensation field at all, so an attempt is simply
    // ignored rather than silently applied.
    const res = await h.inject({
      method: 'PATCH',
      url: '/api/me/profile',
      headers: as(staff.arjun.token),
      payload: { phone: '+91 9000000000', monthlySalary: '500000.00' },
    });
    expect(res.statusCode, res.body).toBe(200);

    const { rows } = await h.superuser.query(
      `SELECT monthly_salary FROM compensation
        WHERE user_id = $1 ORDER BY effective_from DESC LIMIT 1`,
      [staff.arjun.id],
    );
    expect(rows[0].monthly_salary).toBe('99999.00');
  });

  it('cannot UPDATE compensation through the database either', async () => {
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.user_id', $2, true),
                set_config('app.role', 'employee', true)`,
        [companyId, staff.arjun.id],
      );
      /*
       * An employee cannot raise their own pay by touching the table directly.
       *
       * 0010 replaced the blanket REVOKE with a RESTRICTIVE `monthly_salary IS NULL`
       * policy, so that an owner can fill in the placeholder written at approval. The
       * protection that matters is unchanged and is asserted here as an effect rather
       * than an error code: a configured row is not visible to an UPDATE, so this
       * statement touches nothing.
       */
      const res = await client.query(
        `UPDATE compensation SET monthly_salary = 500000 WHERE monthly_salary IS NOT NULL`,
      );
      expect(res.rowCount).toBe(0);

      const { rows } = await h.superuser.query(
        `SELECT count(*)::int AS n FROM compensation WHERE monthly_salary = 500000`,
      );
      expect(rows[0].n).toBe(0);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  });
});

// ---------------------------------------------------------------------------

describe('THE DoD: leave request -> approval -> the day flips on both calendars', () => {
  let leaveId = '';

  it('lets the employee REQUEST leave', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/me/leave',
      headers: as(staff.priya.token),
      payload: {
        fromDate: '2026-07-13',
        toDate: '2026-07-14',
        leaveType: 'paid',
        reason: 'Family wedding',
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().status).toBe('pending');
    leaveId = res.json().id;
  });

  it('does NOT let the employee decide it', async () => {
    // The employee requests; the owner records. Enforced by requireOwner on the
    // decision route, and by owner_decides in the database beneath it.
    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/leave/${leaveId}/decision`,
      headers: as(staff.priya.token),
      payload: { status: 'approved' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('OWNER_ONLY');
  });

  it('shows the pending request on the employee dashboard', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/dashboard?period=2026-07',
      headers: as(staff.priya.token),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().pendingLeave).toHaveLength(1);
  });

  it('FLIPS THE DAY when the owner approves', async () => {
    const decision = await h.inject({
      method: 'POST',
      url: `/api/owner/leave/${leaveId}/decision`,
      headers: as(ownerToken),
      payload: { status: 'approved', note: 'Approved' },
    });
    expect(decision.statusCode, decision.body).toBe(200);
    // 13 and 14 July 2026 are a Monday and a Tuesday — two working days.
    expect(decision.json().daysMarked).toBe(2);

    const { rows } = await h.superuser.query(
      `SELECT work_date::text AS work_date, day_status FROM attendance
        WHERE user_id = $1 AND work_date BETWEEN '2026-07-13' AND '2026-07-14'
        ORDER BY work_date`,
      [staff.priya.id],
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((r: { day_status: string }) => r.day_status === 'leave')).toBe(true);
  });

  it('shows leave on the EMPLOYEE calendar', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/dashboard?period=2026-07',
      headers: as(staff.priya.token),
    });
    const calendar = res.json().calendar as { date: string; dayStatus: string }[];
    const leaveDays = calendar.filter((d) => d.dayStatus === 'leave').map((d) => d.date);
    expect(leaveDays).toEqual(['2026-07-13', '2026-07-14']);
    expect(res.json().totals.leaveDays).toBe(2);
    expect(res.json().pendingLeave).toHaveLength(0);
  });

  it('shows leave on the OWNER calendar', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/dashboard?from=2026-07-01&to=2026-07-31',
      headers: as(ownerToken),
    });
    const calendar = res.json().calendar as { date: string; leave: number }[];
    const leaveDays = calendar.filter((d) => d.leave > 0).map((d) => d.date);
    expect(leaveDays).toEqual(['2026-07-13', '2026-07-14']);
  });

  it('does not consume leave on a week-off inside the range', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/me/leave',
      headers: as(staff.arjun.token),
      // Fri 17 to Mon 20 July 2026 — four calendar days. Saturday the 18th and Sunday
      // the 19th are the default week-offs (DEFAULT_WEEK_OFF_DAYS='0,6', a Monday to
      // Friday week) and must not be marked as leave: they were never working days, so
      // charging them against the paid-leave allowance would take days the employee
      // never owed.
      payload: { fromDate: '2026-07-17', toDate: '2026-07-20', leaveType: 'paid' },
    });
    expect(res.statusCode, res.body).toBe(201);

    const decision = await h.inject({
      method: 'POST',
      url: `/api/owner/leave/${res.json().id}/decision`,
      headers: as(ownerToken),
      payload: { status: 'approved' },
    });
    // Only the Friday and the Monday.
    expect(decision.json().daysMarked).toBe(2);

    const { rows } = await h.superuser.query(
      `SELECT count(*)::int AS n FROM attendance
        WHERE user_id = $1 AND day_status = 'leave'
          AND work_date IN ('2026-07-18', '2026-07-19')`,
      [staff.arjun.id],
    );
    expect(rows[0].n).toBe(0);
  });

  it('records the decision in the append-only audit log', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/audit?action=leave.approved',
      headers: as(ownerToken),
    });
    expect((res.json().entries as unknown[]).length).toBeGreaterThanOrEqual(1);
  });

  it('refuses a second decision on the same request', async () => {
    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/leave/${leaveId}/decision`,
      headers: as(ownerToken),
      payload: { status: 'rejected' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ALREADY_DECIDED');
  });

  it('lets the database refuse overlapping approved leave', async () => {
    // no_overlapping_leave is an exclusion constraint, so it holds under any
    // concurrency — which an application-level check could not.
    const res = await h.inject({
      method: 'POST',
      url: '/api/me/leave',
      headers: as(staff.priya.token),
      payload: { fromDate: '2026-07-14', toDate: '2026-07-15', leaveType: 'unpaid' },
    });
    // Pending requests may overlap; only approved ones cannot. The constraint fires
    // at approval time.
    if (res.statusCode === 201) {
      const decision = await h.inject({
        method: 'POST',
        url: `/api/owner/leave/${res.json().id}/decision`,
        headers: as(ownerToken),
        payload: { status: 'approved' },
      });
      expect(decision.statusCode).toBe(409);
      expect(decision.json().error.code).toBe('OVERLAPPING_LEAVE');
    } else {
      expect(res.statusCode).toBe(409);
    }
  });
});

// ---------------------------------------------------------------------------

describe('§9 the read-only rules screen', () => {
  it('shows an employee what they are judged by', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/rules',
      headers: as(staff.priya.token),
    });
    expect(res.statusCode, res.body).toBe(200);

    const rules = res.json();
    expect(rules.halfDayAfter).toBe('09:15');
    expect(rules.absentAfter).toBe('13:00');
    expect(rules.geofence.radiusM).toBeGreaterThan(0);
    // A deliberate subset: the owner's operational settings are not an employee's
    // business, and showing emp_id_next would only invite questions.
    expect(rules.empIdNext).toBeUndefined();
    expect(rules.empIdPrefix).toBeUndefined();
  });

  it('is read-only — there is no employee route that writes rules', async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: as(staff.priya.token),
      payload: { halfDayAfter: '11:00' },
    });
    expect(res.statusCode).toBe(403);
  });
});

// ---------------------------------------------------------------------------

/**
 * The unfiltered span this screen comes up on.
 *
 * It was today plus five days, which cannot reach the start of a month — so an
 * employee opening their attendance to check what they are being paid for had a screen
 * that could not show the period the pay covers. The default is the current month, and
 * it lives on the SERVER because the month depends on the company's local today, which
 * the browser does not know until a response arrives.
 */
describe('/me/attendance defaults to the current month', () => {
  const lastDayOf = (yyyymm: string) => {
    const [year = '2000', month = '01'] = yyyymm.split('-');
    return new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  };

  it('spans the first to the last of the month containing today', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/attendance',
      headers: as(staff.priya.token),
    });
    expect(res.statusCode, res.body).toBe(200);

    const { today, period } = res.json() as {
      today: string;
      period: { from: string; to: string };
    };

    const month = today.slice(0, 7);
    expect(period.from).toBe(`${month}-01`);
    /*
     * The full month, not today — so the range matches what `monthPeriod` builds on the
     * client and the filter opens showing "Month" rather than "Custom". Nothing extra
     * comes back for the days that have not happened: no rows exist for them.
     */
    expect(period.to).toBe(`${month}-${String(lastDayOf(month)).padStart(2, '0')}`);
  });

  it('knows how long a month is, including February', async () => {
    // Through the route, so the month arithmetic is the route's own and not a copy of
    // it living in the test.
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/attendance?from=2026-02-01',
      headers: as(staff.priya.token),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().period).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });

  it('still honours an explicit range', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/attendance?from=2026-07-01&to=2026-07-31',
      headers: as(staff.priya.token),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().period).toEqual({ from: '2026-07-01', to: '2026-07-31' });
  });

  it('fills in the other end of a half-specified range from the same month', async () => {
    // `?to=` alone means "the month ending here", which is the reading that keeps a
    // partial query meaning something rather than silently spanning a year.
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/attendance?to=2026-07-20',
      headers: as(staff.priya.token),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().period).toEqual({ from: '2026-07-01', to: '2026-07-20' });
  });
});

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
    '/api/me/announcements',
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
   * The dashboard carries the same Today / Month / Year / Custom filter as the salary
   * screen, so it has to answer for any span — not only the single month it used to.
   */
  it('answers the dashboard for any span, and says which span it answered for', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/dashboard?from=2026-06-28&to=2026-07-04',
      headers: as(staff.priya.token),
    });
    expect(res.statusCode, res.body).toBe(200);

    const body = res.json() as { from: string; to: string; calendar: { date: string }[] };
    // Echoed, so the console's filter can come up showing the mode this span is.
    expect(body.from).toBe('2026-06-28');
    expect(body.to).toBe('2026-07-04');
    // Exactly the days asked for, across the month boundary, in order.
    expect(body.calendar.map((day) => day.date)).toEqual([
      '2026-06-28',
      '2026-06-29',
      '2026-06-30',
      '2026-07-01',
      '2026-07-02',
      '2026-07-03',
      '2026-07-04',
    ]);
  });

  it('still takes a bare month, and defaults to the current one', async () => {
    const july = await h.inject({
      method: 'GET',
      url: '/api/me/dashboard?period=2026-07',
      headers: as(staff.priya.token),
    });
    expect(july.json().from).toBe('2026-07-01');
    expect(july.json().to).toBe('2026-07-31');

    const bare = await h.inject({
      method: 'GET',
      url: '/api/me/dashboard',
      headers: as(staff.priya.token),
    });
    const body = bare.json() as { today: string; from: string; to: string };
    // The whole of the month today falls in, in the company's zone.
    expect(body.from).toBe(`${body.today.slice(0, 7)}-01`);
    expect(body.to.slice(0, 7)).toBe(body.today.slice(0, 7));
    expect(body.to >= body.today).toBe(true);
  });

  it('sends what the alerts and an opened day are drawn from', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/dashboard?period=2026-07',
      headers: as(staff.priya.token),
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as {
      decidedLeave: unknown[];
      upcomingHolidays: { daysAway: number }[];
      shift: { start: string; fullDayMinutes: number } | null;
      calendar: { workedMinutes: number; overtimeMinutes: number; isLate: boolean }[];
    };
    expect(Array.isArray(body.decidedLeave)).toBe(true);
    for (const holiday of body.upcomingHolidays) {
      expect(holiday.daysAway).toBeGreaterThanOrEqual(0);
    }
    if (body.shift) expect(body.shift.start).toMatch(/^\d{2}:\d{2}/);
    for (const day of body.calendar) {
      expect(typeof day.workedMinutes).toBe('number');
      expect(typeof day.overtimeMinutes).toBe('number');
      expect(typeof day.isLate).toBe('boolean');
    }
  });

  it('refuses a dashboard span that ends before it starts', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/dashboard?from=2026-07-10&to=2026-07-01',
      headers: as(staff.priya.token),
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.code).toBe('BAD_PERIOD');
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

  /**
   * The same refusal for a letter's signature and stamp, and for the letter screens
   * behind them (0029).
   *
   * These matter more than the logo does: the images are the owner's signature and the
   * company stamp, and an employee able to read them — or to write one of their own into
   * the `letters/` prefix — has the makings of a letter the company never issued.
   */
  it('refuses an employee a letter-image upload URL, and the letter routes', async () => {
    const upload = await h.inject({
      method: 'POST',
      url: '/api/attendance/upload-url',
      headers: as(staff.priya.token),
      payload: { purpose: 'letter', contentLength: 40_000 },
    });
    expect(upload.statusCode).toBe(403);
    expect(upload.json().error.code).toBe('OWNER_ONLY');

    const read = await h.inject({
      method: 'GET',
      url: '/api/owner/letters/offer',
      headers: as(staff.priya.token),
    });
    expect(read.statusCode).toBe(403);

    const sign = await h.inject({
      method: 'PUT',
      url: '/api/owner/letters/signing',
      headers: as(staff.priya.token),
      payload: { signatoryName: 'Priya Menon' },
    });
    expect(sign.statusCode).toBe(403);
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
    expect(rules.nightCutoff).toBe('04:00');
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

// ---------------------------------------------------------------------------
// Holidays, from the staff side
// ---------------------------------------------------------------------------

/**
 * WHAT THIS IS REALLY GUARDING is migration 0008.
 *
 * 0003 wrote `owner_writes ON holidays AS RESTRICTIVE FOR ALL`, and FOR ALL includes
 * SELECT — so holidays were invisible to everybody but the owner. Nothing raised. The
 * symptom was markAbsent reading zero rows and marking the entire company absent on
 * every festival, discovered as wrong salaries a month later.
 *
 * These routes are the first thing an employee reads that table through, so a
 * regression that re-narrows the policy now fails here rather than at payroll.
 */
describe('the holidays an employee can see', () => {
  /**
   * A pending account of this block's own, and it has to be.
   *
   * `staff.pending` stops being pending partway through this file — "opens up the
   * moment the owner approves" approves it, deliberately, to prove that status is read
   * live rather than carried in the token. Anything later in the file that reuses it as
   * a pending account is testing an approved one and passing for the wrong reason.
   */
  const waiting = { id: '', token: '' };

  /** Today in the COMPANY'S zone, which is the only "today" a holiday can be judged by. */
  const localDay = async (offsetDays: number): Promise<string> => {
    const { rows } = await h.superuser.query<{ day: string }>(
      // `$2::int` explicitly: an untyped parameter leaves `date + ?` ambiguous, and
      // PostgreSQL answers "operator is not unique" rather than guessing.
      `SELECT ((now() AT TIME ZONE (SELECT timezone FROM companies WHERE id = $1))::date
               + $2::int)::text AS day`,
      [companyId, offsetDays],
    );
    const day = rows[0]?.day;
    // Checked rather than asserted: no row here means the company or its timezone has
    // gone missing, and a fixture that broke should say so instead of failing three
    // assertions later as an undefined date.
    if (!day) throw new Error('no company timezone — the fixture is broken');
    return day;
  };

  beforeAll(async () => {
    const { rows: hash } = await h.superuser.query(
      `SELECT password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
      [companyId],
    );
    const { rows: created } = await h.superuser.query(
      `INSERT INTO users (company_id, role, status, name, email, password_hash)
       VALUES ($1, 'employee', 'pending', 'Still Waiting', 'stillwaiting@emp9.test', $2)
       RETURNING id`,
      [companyId, hash[0].password_hash],
    );
    waiting.id = created[0].id as string;

    const login = await h.inject({
      method: 'POST',
      url: '/api/auth/login/employee',
      payload: { email: 'stillwaiting@emp9.test', password: PASSWORD, companyCode },
    });
    expect(login.statusCode, login.body).toBe(200);
    waiting.token = login.json().accessToken;

    // Three days, chosen to sit either side of the banner's two-day window: one today,
    // one at the far edge of it, one just past it.
    for (const [offset, name] of [
      [0, 'Founders Day'],
      [2, 'Diwali'],
      [3, 'Too Far Away'],
    ] as const) {
      await h.superuser.query(
        `INSERT INTO holidays (company_id, holiday_date, name, holiday_type)
         VALUES ($1, $2, $3, 'company')
         ON CONFLICT (company_id, holiday_date) DO UPDATE SET name = EXCLUDED.name`,
        [companyId, await localDay(offset), name],
      );
    }
  });

  it('lists the year for an approved employee — the 0008 guarantee', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/holidays',
      headers: { authorization: `Bearer ${staff.priya.token}` },
    });

    expect(res.statusCode, res.body).toBe(200);
    const names = (res.json().holidays as { name: string }[]).map((h) => h.name);
    expect(names).toContain('Diwali');
    // The company's own today, so the screen can mark what is still to come without
    // asking the browser what day it is.
    expect(res.json().today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('answers for a year with nothing in it rather than erroring', async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/holidays?year=2019',
      headers: { authorization: `Bearer ${staff.priya.token}` },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().holidays).toEqual([]);
    expect(res.json().year).toBe('2019');
  });

  it('shows the banner two days ahead, and not three', async () => {
    // Through /me/notices, which is the single strip both consoles read: it ranks an
    // urgent unread announcement above a holiday, and returns the holidays either way.
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/notices',
      headers: { authorization: `Bearer ${staff.arjun.token}` },
    });
    expect(res.statusCode, res.body).toBe(200);

    const found = res.json().holidays as { name: string; daysAway: number }[];
    const names = found.map((h) => h.name);

    // Today's is still in the window: a banner that vanished at midnight on the morning
    // of the festival would be missing on the one day it is describing.
    expect(names).toContain('Founders Day');
    expect(names).toContain('Diwali');
    expect(names).not.toContain('Too Far Away');

    expect(found.find((h) => h.name === 'Founders Day')?.daysAway).toBe(0);
    expect(found.find((h) => h.name === 'Diwali')?.daysAway).toBe(2);
  });

  it('refuses a pending employee, like every other console route', async () => {
    for (const url of ['/api/me/holidays', '/api/me/notices']) {
      const res = await h.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${waiting.token}` },
      });
      expect(res.statusCode, `${url}: ${res.body}`).toBe(403);
      expect(res.json().error.code).toBe('APPROVAL_PENDING');
    }
  });

  it('does NOT let an employee set one', async () => {
    // Reading is for everybody; writing is the owner's, which is exactly the line 0008
    // drew when it split the policy per command.
    const res = await h.inject({
      method: 'PUT',
      url: `/api/owner/holidays/${await localDay(10)}`,
      headers: { authorization: `Bearer ${staff.priya.token}` },
      payload: { name: 'A day I have decided we get off' },
    });
    expect(res.statusCode, res.body).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// The noticeboard
// ---------------------------------------------------------------------------

/**
 * WHAT THESE TESTS ARE ACTUALLY DEFENDING.
 *
 * A read receipt is only worth printing if the person it persuades cannot write it. The
 * owner reads "seen by 2 of 3" and acts on it — schedules around it, quotes it in an
 * argument about whether somebody was told — so every case below is either "the right
 * people can see this" or "the count cannot be manufactured".
 */
describe('announcements', () => {
  const post = (payload: Record<string, unknown>) =>
    h.inject({
      method: 'POST',
      url: '/api/owner/announcements',
      headers: as(ownerToken),
      payload,
    });

  const boardFor = async (token: string) => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/me/announcements',
      headers: as(token),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().announcements as {
      id: string;
      title: string;
      urgent: boolean;
      readAt: string | null;
      expired: boolean;
    }[];
  };

  const ownerBoard = async () => {
    const res = await h.inject({
      method: 'GET',
      url: '/api/owner/announcements',
      headers: as(ownerToken),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().announcements as {
      id: string;
      title: string;
      seenCount: number;
      audienceSize: number;
    }[];
  };

  let toEveryone = '';
  let toPriyaOnly = '';

  it('posts one to the whole company', async () => {
    const res = await post({
      title: 'Power shutdown on Friday',
      body: 'The building is off from 09:00. Work from home and punch as usual.',
    });
    expect(res.statusCode, res.body).toBe(201);
    toEveryone = res.json().id;

    // Both colleagues see it, and neither has read it.
    for (const key of ['priya', 'arjun'] as const) {
      const board = await boardFor(staff[key].token);
      const found = board.find((n) => n.id === toEveryone);
      expect(found?.title, key).toBe('Power shutdown on Friday');
      expect(found?.readAt, key).toBeNull();
    }
  });

  it('counts a receipt only when the reader writes one', async () => {
    const before = (await ownerBoard()).find((n) => n.id === toEveryone);
    expect(before?.seenCount).toBe(0);

    const marked = await h.inject({
      method: 'POST',
      url: `/api/me/announcements/${toEveryone}/read`,
      headers: as(staff.priya.token),
    });
    expect(marked.statusCode, marked.body).toBe(200);
    expect(marked.json().readAt).toBeTruthy();

    const after = (await ownerBoard()).find((n) => n.id === toEveryone);
    expect(after?.seenCount).toBe(1);
    // The denominator is the roster as it stands, not a number frozen at posting time.
    expect(after?.audienceSize).toBeGreaterThan(1);

    // And it is idempotent: pressing it twice is the same fact stated twice.
    const again = await h.inject({
      method: 'POST',
      url: `/api/me/announcements/${toEveryone}/read`,
      headers: as(staff.priya.token),
    });
    expect(again.statusCode, again.body).toBe(200);
    expect((await ownerBoard()).find((n) => n.id === toEveryone)?.seenCount).toBe(1);
  });

  it('shows a targeted notice ONLY to the people named on it', async () => {
    const res = await post({
      title: 'About your shift next week',
      body: 'Come in at 10:00 on Tuesday.',
      audience: 'chosen',
      recipientIds: [staff.priya.id],
    });
    expect(res.statusCode, res.body).toBe(201);
    toPriyaOnly = res.json().id;

    expect((await boardFor(staff.priya.token)).some((n) => n.id === toPriyaOnly)).toBe(true);
    /*
     * The colleague cannot see it at all — enforced by `visible_to_me` on the table
     * rather than by a WHERE clause here, so a route written later cannot forget it.
     */
    expect((await boardFor(staff.arjun.token)).some((n) => n.id === toPriyaOnly)).toBe(false);
  });

  it('will not let somebody acknowledge a notice they cannot see', async () => {
    // Otherwise the endpoint doubles as a way to confirm which ids exist, and the count
    // on the owner's screen could include a person the notice was never for.
    const res = await h.inject({
      method: 'POST',
      url: `/api/me/announcements/${toPriyaOnly}/read`,
      headers: as(staff.arjun.token),
    });
    expect(res.statusCode, res.body).toBe(404);
  });

  it('refuses a targeted notice addressed to nobody', async () => {
    // A notice nobody can read is indistinguishable, on the owner's screen, from one
    // nobody has got round to reading.
    const res = await post({
      title: 'Addressed to no one',
      body: 'This should not be possible.',
      audience: 'chosen',
      recipientIds: [],
    });
    expect(res.statusCode, res.body).toBe(400);
  });

  it('refuses a recipient who is not on this roster', async () => {
    const res = await post({
      title: 'For a stranger',
      body: 'This should not be possible either.',
      audience: 'chosen',
      // A well-formed id belonging to nobody. RLS on `users` filters it out, and the
      // route refuses rather than saving a partial list.
      recipientIds: ['00000000-0000-0000-0000-000000000000'],
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.code).toBe('RECIPIENT_UNKNOWN');
  });

  it('CLEARS THE RECEIPTS when the wording changes', async () => {
    expect((await ownerBoard()).find((n) => n.id === toEveryone)?.seenCount).toBe(1);

    const edited = await h.inject({
      method: 'PATCH',
      url: `/api/owner/announcements/${toEveryone}`,
      headers: as(ownerToken),
      payload: {
        title: 'Power shutdown MOVED to Monday',
        body: 'The building is off from 09:00 on MONDAY, not Friday.',
      },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json().receiptsCleared).toBe(1);

    /*
     * THE POINT. A receipt says "this person saw THESE WORDS". Left attached to a
     * different sentence it would tell the owner that Priya was told about Monday,
     * which she was not — and that is the claim the board would be used to settle.
     */
    expect((await ownerBoard()).find((n) => n.id === toEveryone)?.seenCount).toBe(0);
    expect(
      (await boardFor(staff.priya.token)).find((n) => n.id === toEveryone)?.readAt,
    ).toBeNull();
  });

  it('does NOT clear them for a change that is not a rewording', async () => {
    await h.inject({
      method: 'POST',
      url: `/api/me/announcements/${toEveryone}/read`,
      headers: as(staff.priya.token),
    });
    expect((await ownerBoard()).find((n) => n.id === toEveryone)?.seenCount).toBe(1);

    const extended = await h.inject({
      method: 'PATCH',
      url: `/api/owner/announcements/${toEveryone}`,
      headers: as(ownerToken),
      payload: {
        title: 'Power shutdown MOVED to Monday',
        body: 'The building is off from 09:00 on MONDAY, not Friday.',
        // Same words, later end date — extending a notice is not a new thing to read,
        // and resetting on it would train people to ignore a board that keeps
        // re-flagging what they have already seen.
        endsOn: '2026-12-31',
      },
    });
    expect(extended.statusCode, extended.body).toBe(200);
    expect(extended.json().receiptsCleared).toBe(0);
    expect((await ownerBoard()).find((n) => n.id === toEveryone)?.seenCount).toBe(1);
  });

  it('gives the strip to an urgent unread notice, ahead of a holiday', async () => {
    // The holidays fixture above put one on today and one two days out, so this is the
    // ranking under real competition rather than in isolation.
    const posted = await post({
      title: 'Burst pipe — do not come in',
      body: 'The ground floor is flooded.',
      urgent: true,
    });
    expect(posted.statusCode, posted.body).toBe(201);
    const urgentId = posted.json().id;

    const strip = await h.inject({
      method: 'GET',
      url: '/api/me/notices',
      headers: as(staff.arjun.token),
    });
    expect(strip.statusCode, strip.body).toBe(200);
    expect(strip.json().announcement?.id).toBe(urgentId);
    // The holidays still travel, so the client needs no second request when the notice
    // is dismissed.
    expect((strip.json().holidays as unknown[]).length).toBeGreaterThan(0);

    // Reading it hands the strip back to the holiday: a banner that stayed after being
    // acknowledged is one people stop seeing, taking the next one with it.
    await h.inject({
      method: 'POST',
      url: `/api/me/announcements/${urgentId}/read`,
      headers: as(staff.arjun.token),
    });

    const after = await h.inject({
      method: 'GET',
      url: '/api/me/notices',
      headers: as(staff.arjun.token),
    });
    expect(after.json().announcement).toBeNull();
    expect((after.json().holidays as unknown[]).length).toBeGreaterThan(0);
  });

  it('lists who has read it, and who has not', async () => {
    const res = await h.inject({
      method: 'GET',
      url: `/api/owner/announcements/${toEveryone}/readers`,
      headers: as(ownerToken),
    });
    expect(res.statusCode, res.body).toBe(200);

    const readers = res.json().readers as { name: string; readAt: string | null }[];
    expect(readers.length).toBeGreaterThan(1);
    // Unread first — that is the half an owner acts on.
    expect(readers[0]?.readAt).toBeNull();
    expect(readers.some((r) => r.readAt !== null)).toBe(true);
  });

  it('does not let an employee post one', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/owner/announcements',
      headers: as(staff.arjun.token),
      payload: { title: 'A day off for everyone', body: 'Signed, management.' },
    });
    expect(res.statusCode, res.body).toBe(403);
  });

  /**
   * THE NUMBER ON THE BELL.
   *
   * It rides on /me/notices, which the strip above every console page already fetches —
   * so the badge costs no request of its own. What it must never do is count notices
   * that are not this person's problem, because a bell that is permanently at 3 is one
   * people stop looking at, and it takes the genuinely new notice with it.
   */
  describe('the unread count', () => {
    const countFor = async (token: string) => {
      const res = await h.inject({ method: 'GET', url: '/api/me/notices', headers: as(token) });
      expect(res.statusCode, res.body).toBe(200);
      return res.json().unread as number;
    };

    it('counts a live notice nobody has read, and drops when they read it', async () => {
      const before = await countFor(staff.arjun.token);

      const posted = await post({
        title: 'Fire drill on Thursday',
        body: 'Assemble in the car park.',
      });
      expect(posted.statusCode, posted.body).toBe(201);

      expect(await countFor(staff.arjun.token)).toBe(before + 1);

      await h.inject({
        method: 'POST',
        url: `/api/me/announcements/${posted.json().id}/read`,
        headers: as(staff.arjun.token),
      });

      expect(await countFor(staff.arjun.token)).toBe(before);
    });

    it('does not count one addressed to somebody else', async () => {
      const before = await countFor(staff.arjun.token);

      const posted = await post({
        title: 'A word about your timesheet',
        body: 'Please see me.',
        audience: 'chosen',
        recipientIds: [staff.priya.id],
      });
      expect(posted.statusCode, posted.body).toBe(201);

      expect(await countFor(staff.arjun.token)).toBe(before);
      expect(await countFor(staff.priya.token)).toBeGreaterThan(0);
    });

    it('does not make the OWNER read their own notices', async () => {
      /*
       * The owner sees every notice in the company — `visible_to_me` says so — so
       * without the `written_by` exclusion their bell would count everything they had
       * just written, and would never reach zero. A badge that cannot be cleared is a
       * badge people stop reading.
       */
      const before = await countFor(ownerToken);

      const posted = await post({
        title: 'Something the owner wrote',
        body: 'Addressed to everyone, including themselves.',
      });
      expect(posted.statusCode, posted.body).toBe(201);

      expect(await countFor(ownerToken)).toBe(before);
      // And it still counts for everybody else.
      expect(await countFor(staff.arjun.token)).toBeGreaterThan(0);
    });

    /**
     * THE STRIP AND THE BELL AGREE, INCLUDING FOR THE OWNER.
     *
     * These two were separate queries once, and the strip's leaned on RLS to decide
     * whose notice it was. `visible_to_me` grants an owner EVERY notice in the company,
     * so the banner offered them notices addressed to three named people and notices
     * they had written themselves — while the bell beside it counted neither. Merging
     * them fixed it; these assertions are what stop the two drifting apart again.
     */
    it('does not put somebody else’s targeted notice on the OWNER’S strip', async () => {
      const posted = await post({
        title: 'For Priya alone, and urgent',
        body: 'Please call me.',
        audience: 'chosen',
        recipientIds: [staff.priya.id],
        urgent: true,
      });
      expect(posted.statusCode, posted.body).toBe(201);
      const id = posted.json().id;

      const ownerStrip = await h.inject({
        method: 'GET',
        url: '/api/me/notices',
        headers: as(ownerToken),
      });
      expect(ownerStrip.statusCode, ownerStrip.body).toBe(200);
      expect(ownerStrip.json().announcement?.id).not.toBe(id);

      // The person it is for does get it.
      const hers = await h.inject({
        method: 'GET',
        url: '/api/me/notices',
        headers: as(staff.priya.token),
      });
      expect(hers.json().announcement?.id).toBe(id);

      // And the colleague it is not for sees neither the strip nor a count for it.
      const his = await h.inject({
        method: 'GET',
        url: '/api/me/notices',
        headers: as(staff.arjun.token),
      });
      expect(his.json().announcement?.id).not.toBe(id);

      await h.inject({
        method: 'DELETE',
        url: `/api/owner/announcements/${id}`,
        headers: as(ownerToken),
      });
    });

    it('does not hand an owner their own urgent notice', async () => {
      const posted = await post({
        title: 'Something urgent the owner wrote',
        body: 'To everybody.',
        urgent: true,
      });
      const id = posted.json().id;

      const ownerStrip = await h.inject({
        method: 'GET',
        url: '/api/me/notices',
        headers: as(ownerToken),
      });
      expect(ownerStrip.json().announcement?.id).not.toBe(id);
      // Staff still get it — this is about authorship, not about the notice.
      const theirs = await h.inject({
        method: 'GET',
        url: '/api/me/notices',
        headers: as(staff.arjun.token),
      });
      expect(theirs.json().announcement?.id).toBe(id);

      await h.inject({
        method: 'DELETE',
        url: `/api/owner/announcements/${id}`,
        headers: as(ownerToken),
      });
    });

    it('keeps the count and the strip in step', async () => {
      // One query feeds both, so a notice that shows up in one has to show in the other.
      const posted = await post({
        title: 'Counted and shown',
        body: 'Both surfaces, one query.',
        urgent: true,
      });
      const id = posted.json().id;

      const res = await h.inject({
        method: 'GET',
        url: '/api/me/notices',
        headers: as(staff.arjun.token),
      });
      expect(res.json().announcement?.id).toBe(id);
      expect(res.json().unread).toBeGreaterThan(0);

      await h.inject({
        method: 'POST',
        url: `/api/me/announcements/${id}/read`,
        headers: as(staff.arjun.token),
      });

      const after = await h.inject({
        method: 'GET',
        url: '/api/me/notices',
        headers: as(staff.arjun.token),
      });
      expect(after.json().announcement).toBeNull();

      await h.inject({
        method: 'DELETE',
        url: `/api/owner/announcements/${id}`,
        headers: as(ownerToken),
      });
    });

    it('never promotes an ordinary notice to the strip', async () => {
      /*
       * `ORDER BY urgent DESC` puts the strip's candidate first, and the route only
       * uses that row if it IS urgent.
       *
       * Asserted as the INVARIANT rather than as "the strip is empty", which is what
       * this test said first and why it failed: earlier cases leave urgent notices
       * unread for this fixture, so an empty strip was never the right expectation. The
       * property that must hold whatever else is on the board is that an ordinary
       * notice is counted on the bell and never takes the banner.
       */
      const posted = await post({ title: 'Ordinary news', body: 'Not urgent.' });
      const id = posted.json().id;

      const res = await h.inject({
        method: 'GET',
        url: '/api/me/notices',
        headers: as(staff.priya.token),
      });

      const strip = res.json().announcement as { id: string } | null;
      expect(strip?.id).not.toBe(id);
      // Whatever IS up there, it is urgent — the ordering and the guard agree.
      if (strip) {
        const board = await boardFor(staff.priya.token);
        expect(board.find((n) => n.id === strip.id)?.urgent).toBe(true);
      }
      // And the ordinary one is on the bell, which is where it belongs.
      expect(res.json().unread).toBeGreaterThan(0);

      await h.inject({
        method: 'DELETE',
        url: `/api/owner/announcements/${id}`,
        headers: as(ownerToken),
      });
    });

    it('stops counting one whose window has closed', async () => {
      const before = await countFor(staff.arjun.token);

      const posted = await post({
        title: 'Last month news',
        body: 'Long over.',
        startsOn: '2026-01-05',
        endsOn: '2026-01-06',
      });
      expect(posted.statusCode, posted.body).toBe(201);

      // Off the board, so off the bell: the count is what is waiting, not what exists.
      expect(await countFor(staff.arjun.token)).toBe(before);
    });
  });

  it('takes one down, receipts and all', async () => {
    const res = await h.inject({
      method: 'DELETE',
      url: `/api/owner/announcements/${toPriyaOnly}`,
      headers: as(ownerToken),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().removed).toBe(true);

    expect((await boardFor(staff.priya.token)).some((n) => n.id === toPriyaOnly)).toBe(false);

    // Taking down what is already gone is the state the caller asked for, not an error.
    const again = await h.inject({
      method: 'DELETE',
      url: `/api/owner/announcements/${toPriyaOnly}`,
      headers: as(ownerToken),
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().removed).toBe(false);
  });
});

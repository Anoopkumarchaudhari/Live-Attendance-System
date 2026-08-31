/**
 * §6.9/§8.8 — the night shift, the forgotten check-out, and the one decision that tells
 * them apart. The half that needs a database.
 *
 * WHAT IS ACTUALLY BEING PROVEN HERE. A day with a check-in and no check-out is the same
 * data whether somebody worked until 01:00 or left at 18:00 and forgot the button.
 * Nothing can separate them, so these tests assert that nothing tries:
 *
 *   1. The night shift stops LOOKING like a forgotten check-out at all — a 01:00 punch
 *      attaches to the day the shift started, and one shift produces one row.
 *   2. What is genuinely left open is closed at a NORMAL DAY's length: the person keeps
 *      their full attendance day, and the day earns nothing.
 *   3. The question reaches a human, and the answer is applied and attributed.
 *
 * The drain is exercised DIRECTLY rather than through /attendance/check-out, and that is
 * deliberate: the punch route refuses a `punchedAt` more than 24 hours from now, so an
 * overnight case driven through it would pass or fail depending on what time of day the
 * suite happened to run. `applyPunchRecord` is where the decision lives; this calls it
 * with real dates against a real database, under real RLS.
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { applyPunchRecord, type PunchRecordPayload } from '../src/offline/intents.js';
import { runCloseOpenShifts } from '../src/jobs/closeOpenShifts.job.js';
import { createRulesCache, invalidateRules, loadRules } from '../src/services/rules.service.js';
import { latestOtpFor, startHarness, type Harness } from './helpers/harness.js';

let h: Harness;
const PASSWORD = 'a-sufficiently-long-password';
const IST = 'Asia/Kolkata';

let companyId = '';
let companyCode = '';
let ownerToken = '';
let staffId = '';
let staffToken = '';

const rulesCache = createRulesCache();

const as = (token: string) => ({ authorization: `Bearer ${token}` });

/** An IST wall-clock time on a calendar date, as the instant it actually is. */
const ist = (date: string, hhmm: string): string =>
  new Date(`${date}T${hhmm}:00+05:30`).toISOString();

/** A calendar date shifted by whole days. UTC — a date is not an instant. */
function shift(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/**
 * Runs work under a SYSTEM context, which is what the drain and the nightly jobs carry.
 * Without it every statement is filtered by RLS to nothing and the assertions would pass
 * against an empty result set rather than against a refusal.
 */
async function asSystem<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await h.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.company_id', $1, true), set_config('app.role', 'system', true)`,
      [companyId],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** One punch, drained the way the sync worker drains it. */
async function drainPunch(input: {
  workDate: string;
  punchType: 'in' | 'out';
  punchedAt: string;
  /** Outside the geofence — the 02:00 tap from somebody's bed. */
  flagged?: boolean;
  userId?: string;
  /**
   * The week-off days FROZEN ONTO THIS PUNCH.
   *
   * On the payload rather than read from `attendance_rules`, because that is how the
   * product works: derivation uses the snapshot the punch carried (invariant 4), so a
   * test that changed the live rules and expected the day to follow would be asserting
   * something the system deliberately does not do.
   */
  weekOffDays?: number[];
}): Promise<void> {
  const payload: PunchRecordPayload = {
    userId: input.userId ?? staffId,
    workDate: input.workDate,
    punchType: input.punchType,
    punchedAt: input.punchedAt,
    lat: 15.4909,
    lng: 73.8278,
    accuracyM: 8,
    distanceM: input.flagged ? 8_000 : 4,
    flagged: input.flagged ?? false,
    photoKey: null,
    photoExpiresAt: null,
    deviceHash: null,
    lateReason: null,
    source: 'test',
    clientEventId: randomUUID(),
    rulesSnapshot: {
      weekOffDays: input.weekOffDays ?? [],
      halfDayAfter: '09:15',
      absentAfter: '13:00',
      minFullDayMinutes: 480,
      minHalfDayMinutes: 240,
      timezone: IST,
      nightCutoff: '04:00',
      overtimeAfterMinutes: 510,
      overtimeCapMinutes: 240,
      overtimeNeedsApproval: true,
    },
  };
  await asSystem((client) => applyPunchRecord(client, payload));
}

interface DayRow {
  id: string;
  work_date: string;
  first_in: string | null;
  last_out: string | null;
  worked_minutes: number;
  live_status: string;
  day_status: string;
  overtime_minutes: number;
  overtime_approved: boolean;
  review_reason: string | null;
  resolved_at: string | null;
  auto_closed_at: string | null;
}

const daysFor = async (userId = staffId): Promise<DayRow[]> => {
  const { rows } = await h.superuser.query<DayRow>(
    `SELECT id, work_date::text AS work_date, first_in, last_out, worked_minutes,
            live_status::text AS live_status, day_status::text AS day_status,
            overtime_minutes, overtime_approved, review_reason, resolved_at, auto_closed_at
       FROM attendance WHERE user_id = $1 ORDER BY work_date`,
    [userId],
  );
  return rows;
};

/** Wipes this user's days between cases, so each one states its own whole story. */
const clearDays = async (userId = staffId): Promise<void> => {
  await h.superuser.query(`DELETE FROM attendance WHERE user_id = $1`, [userId]);
};

beforeAll(async () => {
  h = await startHarness();

  const details = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/details',
    payload: {
      companyName: 'Night Works',
      ownerName: 'Ravi Sharma',
      email: 'owner@night.test',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/request',
    payload: { email: 'owner@night.test', purpose: 'signup' },
  });
  await h.inject({
    method: 'POST',
    url: '/api/auth/otp/verify',
    payload: {
      email: 'owner@night.test',
      purpose: 'signup',
      code: latestOtpFor(h, 'owner@night.test'),
    },
  });
  const complete = await h.inject({
    method: 'POST',
    url: '/api/onboarding/owner/complete',
    payload: { onboardingToken: details.json().onboardingToken },
  });
  ownerToken = complete.json().accessToken;
  companyCode = complete.json().companyCode;

  const { rows } = await h.superuser.query(`SELECT id FROM companies WHERE name = 'Night Works'`);
  companyId = rows[0].id;

  /*
   * NO WEEK-OFFS, so a fixture date cannot become a week-off and quietly turn every
   * assertion about a present day into an assertion about a Sunday.
   */
  await h.superuser.query(
    `UPDATE attendance_rules SET week_off_days = '{}', require_face_punch = false
      WHERE company_id = $1`,
    [companyId],
  );
  await h.superuser.query(`UPDATE companies SET timezone = $2 WHERE id = $1`, [companyId, IST]);

  const { rows: hash } = await h.superuser.query(
    `SELECT password_hash FROM users WHERE company_id = $1 AND role = 'owner'`,
    [companyId],
  );
  const { rows: created } = await h.superuser.query(
    `INSERT INTO users (company_id, role, status, name, email, password_hash)
     VALUES ($1, 'employee', 'pending', 'Deepak Rao', 'deepak@night.test', $2) RETURNING id`,
    [companyId, hash[0].password_hash],
  );
  staffId = created[0].id;

  const approved = await h.inject({
    method: 'POST',
    url: `/api/owner/employees/${staffId}/approve`,
    headers: as(ownerToken),
    payload: { joiningDate: '2026-01-01' },
  });
  expect(approved.statusCode, approved.body).toBe(200);

  const login = await h.inject({
    method: 'POST',
    url: '/api/auth/login/employee',
    payload: { email: 'deepak@night.test', password: PASSWORD, companyCode },
  });
  expect(login.statusCode, login.body).toBe(200);
  staffToken = login.json().accessToken;
}, 300_000);

afterAll(async () => {
  await h?.stop();
});

// ---------------------------------------------------------------------------

describe('a shift that runs past midnight', () => {
  /**
   * THE BUG THIS FEATURE EXISTS FOR, stated as a test.
   *
   * Before 0025 a check-out at 01:00 was filed under the NEW calendar date, and it broke
   * both days at once: the shift's own day kept an unclosed check-in and reported 00:00
   * worked, and the following day got a row with a departure and no arrival — which
   * derives to ABSENT. One night's work, two wrong days, and not a single punch out of
   * place.
   */
  it('lands on the day the shift STARTED, as one row', async () => {
    await clearDays();
    const monday = '2026-07-27';
    const tuesday = shift(monday, 1);

    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '21:00') });
    await drainPunch({ workDate: tuesday, punchType: 'out', punchedAt: ist(tuesday, '01:00') });

    const days = await daysFor();
    expect(days).toHaveLength(1);
    expect(days[0]?.work_date).toBe(monday);
    expect(days[0]?.worked_minutes).toBe(240);
    expect(days[0]?.live_status).toBe('checked_out');
    // And crucially, no phantom absence on the morning after.
    expect(days.some((d) => d.work_date === tuesday)).toBe(false);
  });

  it('gives a genuine early start its own day', async () => {
    await clearDays();
    const monday = '2026-07-27';
    const tuesday = shift(monday, 1);

    // Monday's shift is properly closed, so nothing is open to attach to.
    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '09:00') });
    await drainPunch({ workDate: monday, punchType: 'out', punchedAt: ist(monday, '17:00') });
    await drainPunch({ workDate: tuesday, punchType: 'in', punchedAt: ist(tuesday, '05:30') });

    const days = await daysFor();
    expect(days.map((d) => d.work_date)).toEqual([monday, tuesday]);
    expect(days[1]?.live_status).toBe('live');
  });

  /**
   * PAST THE CUT-OFF IT IS A NEW DAY, whatever is still open. Without this the rule would
   * have no end: a shift left open on Monday would keep swallowing punches for the rest
   * of the week.
   */
  it('does not reach back once the cut-off has passed', async () => {
    await clearDays();
    const monday = '2026-07-27';
    const tuesday = shift(monday, 1);

    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '21:00') });
    // 08:00 is well past the 04:00 boundary — this is somebody's next morning, not the
    // end of last night.
    await drainPunch({ workDate: tuesday, punchType: 'out', punchedAt: ist(tuesday, '08:00') });

    const days = await daysFor();
    expect(days.map((d) => d.work_date)).toEqual([monday, tuesday]);
    expect(days[0]?.live_status).toBe('live');
  });

  it('records the overtime the long night earned, up to the cap', async () => {
    await clearDays();
    const monday = '2026-07-27';
    const tuesday = shift(monday, 1);

    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '09:00') });
    await drainPunch({ workDate: tuesday, punchType: 'out', punchedAt: ist(tuesday, '01:00') });

    const days = await daysFor();
    expect(days).toHaveLength(1);
    expect(days[0]?.worked_minutes).toBe(960); // sixteen hours
    /*
     * THE CAP, not 960 − 510. Any shift long enough to cross midnight from a morning
     * start is long enough to hit the ceiling, which is worth seeing stated: the daily
     * cap is not an edge case here, it is the ordinary outcome of a night that ran on.
     * The uncapped arithmetic is covered by the pure tests in overtime.test.ts.
     */
    expect(days[0]?.overtime_minutes).toBe(240);
    expect(days[0]?.review_reason).toBe('overtime');
    // A proposal until the owner agrees — see overtime_approved in 0025.
    expect(days[0]?.overtime_approved).toBe(false);
  });

  /**
   * A KNOWN LIMIT, PINNED RATHER THAN HIDDEN.
   *
   * The day-status rules judge somebody by WHEN THEY ARRIVED — after `absent_after` and
   * the day does not count, however long they then work. That is right for the office
   * this product was built for and wrong for a genuine night shift: a person starting at
   * 21:00 arrives eight hours past a 13:00 cutoff and is recorded ABSENT.
   *
   * Nothing in this feature changes that, and nothing in it should: the attachment, the
   * hours and the sweep all behave correctly here — it is the ARRIVAL cutoffs that assume
   * a day shift, and moving that assumption means per-employee shift windows, which is a
   * different piece of work.
   *
   * A company running real night shifts today has to widen `absent_after` accordingly.
   * This test exists so that stops being a surprise somebody finds in a payslip.
   */
  it('still judges a 21:00 start by the arrival cutoffs — the day-shift assumption', async () => {
    await clearDays();
    const monday = '2026-07-27';
    const tuesday = shift(monday, 1);

    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '21:00') });
    // 03:00, inside the cut-off — so the attachment works and only the STATUS is at issue.
    await drainPunch({ workDate: tuesday, punchType: 'out', punchedAt: ist(tuesday, '03:00') });

    const days = await daysFor();
    // The shift itself is recorded correctly — one row, the right hours.
    expect(days).toHaveLength(1);
    expect(days[0]?.worked_minutes).toBe(360);
    // But the arrival cutoff has already decided what the day is worth.
    expect(days[0]?.day_status).toBe('absent');
    expect(days[0]?.overtime_minutes).toBe(0);
  });

  /**
   * THE 02:00 TAP FROM SOMEBODY'S BED, end to end.
   *
   * They left at 21:00, remembered at 02:00, and pressed CHECK OUT from home. The punch
   * attaches to the right day — it is a real check-out and the record should show it —
   * but it was made away from the workplace on a long day, so it earns nothing and asks
   * for a person.
   */
  it('earns nothing when the check-out was made away from work', async () => {
    await clearDays();
    const monday = '2026-07-27';
    const tuesday = shift(monday, 1);

    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '09:00') });
    await drainPunch({
      workDate: tuesday,
      punchType: 'out',
      punchedAt: ist(tuesday, '02:00'),
      flagged: true,
    });

    const days = await daysFor();
    expect(days).toHaveLength(1);
    expect(days[0]?.worked_minutes).toBe(1020);
    expect(days[0]?.overtime_minutes).toBe(0);
    expect(days[0]?.review_reason).toBe('off_site_checkout');
  });
});

// ---------------------------------------------------------------------------

describe('the night sweep', () => {
  const loadFor = (client: PoolClient, id: string, timezone: string) =>
    loadRules(client, rulesCache, id, timezone);

  const sweep = (now: string) =>
    runCloseOpenShifts(h.pool, new Date(now), loadFor, () => {});

  it('leaves a shift alone before the cut-off', async () => {
    await clearDays();
    const monday = '2026-07-27';
    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '21:00') });

    // 02:00 the next morning: still inside the window in which they may walk out and
    // press the button themselves.
    await sweep(ist(shift(monday, 1), '02:00'));

    const days = await daysFor();
    expect(days[0]?.live_status).toBe('live');
    expect(days[0]?.review_reason).toBeNull();
  });

  /**
   * THE SAFE PARKING SPOT, and every number in it is a decision.
   *
   * A full day's worth of minutes, because forgetting a button must not cost somebody a
   * day's pay. Zero overtime, because the end of this day was invented by a job and a
   * figure derived from an invented time must never become money. And a review reason,
   * because neither of those is an ANSWER — they are what the record says while it waits
   * for one.
   */
  it('closes an abandoned shift at a full day, with no overtime', async () => {
    await clearDays();
    const monday = '2026-07-27';
    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '09:00') });

    await sweep(ist(shift(monday, 1), '05:00'));

    const days = await daysFor();
    expect(days).toHaveLength(1);
    expect(days[0]?.live_status).toBe('checked_out');
    expect(days[0]?.worked_minutes).toBe(480);
    expect(days[0]?.overtime_minutes).toBe(0);
    expect(days[0]?.review_reason).toBe('no_checkout');
    expect(days[0]?.auto_closed_at).not.toBeNull();
    // The full day is intact — this is the half of it the employee cares about.
    expect(days[0]?.day_status).toBe('present');
    // Narrowed rather than asserted: the value is USED here, and `String(undefined)`
    // would quietly become an Invalid Date rather than a failed expectation.
    expect(days[0]?.last_out).toBeTruthy();
    expect(new Date(String(days[0]?.last_out)).toISOString()).toBe(ist(monday, '17:00'));
  });

  /**
   * IT CANNOT REACH TODAY. Somebody who clocked in at 02:00 this morning is at work right
   * now, and a sweep that closed their shift because the cut-off had passed would end a
   * day in the middle of it.
   */
  it('never closes a shift dated today', async () => {
    await clearDays();
    const monday = '2026-07-27';
    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '02:00') });

    // Still Monday locally, hours past the 04:00 boundary.
    await sweep(ist(monday, '11:00'));

    const days = await daysFor();
    expect(days[0]?.live_status).toBe('live');
  });

  /**
   * THE CHEAPEST PART OF THE FEATURE, and the most effective.
   *
   * Every nudge that lands is a question the owner never has to answer: somebody who
   * forgot will check out the moment they are asked, and a check-out at 18:30 has no
   * ambiguity left in it at all. What has to be true is that it fires ONCE — a person
   * pestered every quarter hour until they check out will turn notifications off, and
   * then the one that mattered never arrives either.
   */
  it('nudges a shift that has run past a full day, once', async () => {
    await clearDays();
    const monday = '2026-07-27';
    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '09:00') });

    // A full day (480) plus the 30-minute grace lands the nudge at 17:30.
    const early = await sweep(ist(monday, '17:00'));
    const onTime = await sweep(ist(monday, '17:35'));
    const later = await sweep(ist(monday, '19:00'));

    expect(early.reduce((sum, r) => sum + r.reminded, 0)).toBe(0);
    expect(onTime.reduce((sum, r) => sum + r.reminded, 0)).toBe(1);
    // Past the band: the window is what stops this repeating every fifteen minutes.
    expect(later.reduce((sum, r) => sum + r.reminded, 0)).toBe(0);
  });

  it('does not nudge somebody who has already checked out', async () => {
    await clearDays();
    const monday = '2026-07-27';
    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '09:00') });
    await drainPunch({ workDate: monday, punchType: 'out', punchedAt: ist(monday, '17:00') });

    const result = await sweep(ist(monday, '17:35'));
    expect(result.reduce((sum, r) => sum + r.reminded, 0)).toBe(0);
  });

  it('is safe to run twice', async () => {
    await clearDays();
    const monday = '2026-07-27';
    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '09:00') });

    const first = await sweep(ist(shift(monday, 1), '05:00'));
    const second = await sweep(ist(shift(monday, 1), '06:00'));

    const closedFirst = first.reduce((sum, r) => sum + r.closed, 0);
    const closedSecond = second.reduce((sum, r) => sum + r.closed, 0);
    expect(closedFirst).toBe(1);
    expect(closedSecond).toBe(0);
  });

  /**
   * A WEEK-OFF IS CLOSED AND NOT ASKED ABOUT, and this is the case the first version got
   * wrong in a way that was visible on screen: the queue announced "recorded as a normal
   * full day" next to a table row reading Week off, and the row showed a tidy eight hours
   * nobody had worked.
   *
   * Nothing the owner could answer would change a week-off — it is paid as a full day
   * whatever the hours, and overtime on it is zero by derivation. So the shift is ended,
   * because a row cannot stay `live` for ever, and that is all that happens.
   */
  it('closes a shift on a week-off without inventing hours or asking', async () => {
    await clearDays();
    // Sunday. The fixture clears week_off_days, so it is set for this case only.
    const sunday = '2026-07-26';
    await drainPunch({
      workDate: sunday,
      punchType: 'in',
      punchedAt: ist(sunday, '12:00'),
      weekOffDays: [0],
    });
    expect((await daysFor())[0]?.day_status).toBe('weekend');

    await sweep(ist(shift(sunday, 1), '05:00'));

    const [day] = await daysFor();
    expect(day?.live_status).toBe('checked_out');
    // No invented hours, and no question.
    expect(day?.worked_minutes).toBe(0);
    expect(day?.review_reason).toBeNull();
    expect(day?.auto_closed_at).not.toBeNull();
    expect(new Date(String(day?.last_out)).toISOString()).toBe(ist(sunday, '12:00'));
  });

  /**
   * A DAY LEFT OPEN THROUGH AN OUTAGE IS STILL REPAIRED. The sweep matches on the state of
   * the row rather than on the calendar, so a server that was down at 04:00 mends the day
   * on its next tick instead of leaving a shift open for ever.
   */
  it('catches up on a shift left open for days', async () => {
    await clearDays();
    const monday = '2026-07-27';
    await drainPunch({ workDate: monday, punchType: 'in', punchedAt: ist(monday, '09:00') });

    await sweep(ist(shift(monday, 4), '05:00'));

    const days = await daysFor();
    expect(days[0]?.live_status).toBe('checked_out');
    expect(days[0]?.review_reason).toBe('no_checkout');
  });
});

// ---------------------------------------------------------------------------

describe('the owner settling an unfinished day', () => {
  /** A day nobody closed, parked by the sweep and waiting on a person. */
  async function anUnfinishedDay(): Promise<DayRow> {
    await clearDays();
    const { rows } = await h.superuser.query<{ today: string }>(
      `SELECT (now() AT TIME ZONE $1)::date::text AS today`,
      [IST],
    );
    // Three days back: safely inside the correction window, and never today — the sweep
    // deliberately cannot touch a shift dated today.
    const today = rows[0]?.today;
    if (!today) throw new Error('the database did not return a local date');
    const workDate = shift(today, -3);

    await drainPunch({ workDate, punchType: 'in', punchedAt: ist(workDate, '09:00') });
    await runCloseOpenShifts(
      h.pool,
      new Date(ist(shift(workDate, 1), '05:00')),
      (client, id, timezone) => loadRules(client, rulesCache, id, timezone),
      () => {},
    );

    const [day] = await daysFor();
    /*
     * Thrown rather than asserted, because every test below USES this row. A failed
     * expectation here would carry on and report a confusing `undefined.id` from the
     * assertion after it; naming the missing fixture is the more useful failure.
     */
    if (!day) throw new Error('the fixture needs a parked day');
    expect(day.review_reason, 'the fixture needs a parked day').toBe('no_checkout');
    return day;
  }

  it('accepts the normal-time closure and takes the day out of the queue', async () => {
    const day = await anUnfinishedDay();

    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/attendance/${day.id}/resolve`,
      headers: as(ownerToken),
      payload: { decision: 'normal' },
    });
    expect(res.statusCode, res.body).toBe(200);

    const [after] = await daysFor();
    expect(after?.resolved_at).not.toBeNull();
    expect(after?.overtime_minutes).toBe(0);
    // The reason STAYS. The row can still say why somebody had to look at it; what has
    // changed is that nobody has to any more.
    expect(after?.review_reason).toBe('no_checkout');
  });

  it('records the real leaving time, and the overtime that follows from it', async () => {
    const day = await anUnfinishedDay();

    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/attendance/${day.id}/resolve`,
      headers: as(ownerToken),
      payload: {
        decision: 'worked_until',
        lastOut: ist(shift(day.work_date, 1), '01:00'),
      },
    });
    expect(res.statusCode, res.body).toBe(200);

    const [after] = await daysFor();
    expect(after?.worked_minutes).toBe(960); // 09:00 to 01:00
    expect(after?.overtime_minutes).toBe(240); // capped
    // The owner stated the time themselves; there is nobody left to approve it to.
    expect(after?.overtime_approved).toBe(true);
    expect(after?.resolved_at).not.toBeNull();
  });

  it('refuses a leaving time before the check-in', async () => {
    const day = await anUnfinishedDay();

    const res = await h.inject({
      method: 'POST',
      url: `/api/owner/attendance/${day.id}/resolve`,
      headers: as(ownerToken),
      payload: { decision: 'worked_until', lastOut: ist(day.work_date, '07:00') },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('BAD_CHECKOUT_TIME');
  });

  /**
   * THE ROUND TRIP THE WHOLE DESIGN RESTS ON.
   *
   * The owner does not know when somebody left — they were not there at 01:00 and the
   * employee was. So the question goes to the person who can answer it, comes back as a
   * claim, and only the owner's acceptance turns it into hours.
   */
  it('asks the employee, and applies what they say once accepted', async () => {
    const day = await anUnfinishedDay();

    const asked = await h.inject({
      method: 'POST',
      url: `/api/owner/attendance/${day.id}/resolve`,
      headers: as(ownerToken),
      payload: { decision: 'ask' },
    });
    expect(asked.statusCode, asked.body).toBe(200);

    // Asking is not answering: the day stays in the queue until somebody says something.
    expect((await daysFor())[0]?.resolved_at).toBeNull();

    // The employee sees the question on their own attendance.
    const mine = await h.inject({
      method: 'GET',
      url: `/api/me/attendance?from=${day.work_date}&to=${day.work_date}`,
      headers: as(staffToken),
    });
    expect(mine.statusCode, mine.body).toBe(200);
    const row = mine.json().rows[0];
    expect(row.checkoutClaim.status).toBe('pending');
    expect(row.checkoutClaim.lastOut).toBeNull();

    // They answer it.
    const answered = await h.inject({
      method: 'POST',
      url: `/api/me/attendance/${day.id}/checkout-claim`,
      headers: as(staffToken),
      payload: {
        lastOut: ist(shift(day.work_date, 1), '01:00'),
        note: 'Stayed to finish the stock count',
      },
    });
    expect(answered.statusCode, answered.body).toBe(200);

    // Their word alone changes nothing — that asymmetry is the whole reason this is a
    // claim and not a self-service correction.
    expect((await daysFor())[0]?.worked_minutes).toBe(480);

    const { rows: claims } = await h.superuser.query<{ id: string }>(
      `SELECT id FROM checkout_claims WHERE attendance_id = $1`,
      [day.id],
    );
    const accepted = await h.inject({
      method: 'POST',
      url: `/api/owner/checkout-claims/${claims[0]?.id}/decide`,
      headers: as(ownerToken),
      payload: { decision: 'approve' },
    });
    expect(accepted.statusCode, accepted.body).toBe(200);

    const [after] = await daysFor();
    expect(after?.worked_minutes).toBe(960);
    expect(after?.overtime_minutes).toBe(240);
    expect(after?.resolved_at).not.toBeNull();

    // And it is ATTRIBUTED. A time nobody's phone recorded, agreed to by a named person,
    // is exactly the provenance somebody disputing a payslip is entitled to.
    const { rows: edit } = await h.superuser.query<{ edited_by: string; edit_reason: string }>(
      `SELECT edited_by, edit_reason FROM attendance WHERE id = $1`,
      [day.id],
    );
    expect(edit[0]?.edited_by).toBeTruthy();
    expect(edit[0]?.edit_reason).toMatch(/employee/i);
  });

  /**
   * THE IN-APP HALF OF BOTH NOTIFICATIONS.
   *
   * Each direction already sends a push, and a push reaches a device that granted
   * permission, was installed on iOS, and had signal — none of which is true of
   * everybody, and the person who has to answer is whoever's day it is. So the question
   * also lands on the strip above every page, and the answer lands on the owner's.
   */
  it('puts the question on the employee strip and the answer on the owner strip', async () => {
    const day = await anUnfinishedDay();

    // Nothing waiting on either of them yet.
    const quiet = await h.inject({
      method: 'GET',
      url: '/api/me/notices',
      headers: as(staffToken),
    });
    expect(quiet.json().checkoutAsk).toBeNull();

    await h.inject({
      method: 'POST',
      url: `/api/owner/attendance/${day.id}/resolve`,
      headers: as(ownerToken),
      payload: { decision: 'ask' },
    });

    const asked = await h.inject({
      method: 'GET',
      url: '/api/me/notices',
      headers: as(staffToken),
    });
    expect(asked.json().checkoutAsk).toMatchObject({
      attendanceId: day.id,
      workDate: day.work_date,
    });
    // And nothing on the owner's yet — asking is not answering.
    const ownerQuiet = await h.inject({
      method: 'GET',
      url: '/api/me/notices',
      headers: as(ownerToken),
    });
    expect(ownerQuiet.json().checkoutAnswers).toBe(0);

    await h.inject({
      method: 'POST',
      url: `/api/me/attendance/${day.id}/checkout-claim`,
      headers: as(staffToken),
      payload: { lastOut: ist(shift(day.work_date, 1), '01:00') },
    });

    // The question is off the employee's strip and on the owner's.
    const answered = await h.inject({
      method: 'GET',
      url: '/api/me/notices',
      headers: as(staffToken),
    });
    expect(answered.json().checkoutAsk).toBeNull();

    const ownerWaiting = await h.inject({
      method: 'GET',
      url: '/api/me/notices',
      headers: as(ownerToken),
    });
    expect(ownerWaiting.json().checkoutAnswers).toBe(1);
  });

  /**
   * An employee is told about their OWN day and nobody else's — the count on the owner's
   * strip is an owner's view, and `self_or_owner` is what keeps it that way.
   */
  it('never shows one employee another employee question', async () => {
    const mine = await h.inject({
      method: 'GET',
      url: '/api/me/notices',
      headers: as(staffToken),
    });
    expect(mine.json().checkoutAnswers).toBe(0);
  });

  it('refuses an answer nobody asked for', async () => {
    await clearDays();
    const { rows } = await h.superuser.query<{ today: string }>(
      `SELECT (now() AT TIME ZONE $1)::date::text AS today`,
      [IST],
    );
    const today = rows[0]?.today;
    if (!today) throw new Error('the database did not return a local date');
    const workDate = shift(today, -2);
    await drainPunch({ workDate, punchType: 'in', punchedAt: ist(workDate, '09:00') });
    const [day] = await daysFor();
    if (!day) throw new Error('expected a day to exist');

    const res = await h.inject({
      method: 'POST',
      url: `/api/me/attendance/${day.id}/checkout-claim`,
      headers: as(staffToken),
      payload: { lastOut: ist(workDate, '23:00') },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_ASKED');
  });

  /**
   * A CLAIM IS NOT A SELF-SERVICE CORRECTION, and this is the assertion that says so at
   * the database level rather than in a handler. An employee who could open their own
   * question could write their own leaving time against any day in the window — which is
   * to say, their own overtime.
   */
  it('does not let an employee open a question about their own day', async () => {
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.user_id', $2, true),
                set_config('app.role', 'employee', true)`,
        [companyId, staffId],
      );
      const [day] = await daysFor();
      if (!day) throw new Error('expected a day to exist');
      await expect(
        client.query(
          `INSERT INTO checkout_claims (company_id, attendance_id, user_id, work_date)
           VALUES ($1, $2, $3, $4)`,
          [companyId, day.id, staffId, day.work_date],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });
});

// ---------------------------------------------------------------------------

describe('the settings behind all of it', () => {
  it('lets the owner move the night cut-off and the overtime rules', async () => {
    const res = await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: as(ownerToken),
      payload: {
        nightCutoff: '03:00',
        overtimeAfterMinutes: 540,
        overtimeCapMinutes: 180,
        overtimeNeedsApproval: false,
        checkoutReminderMinutes: 45,
      },
    });
    expect(res.statusCode, res.body).toBe(200);

    const read = await h.inject({ method: 'GET', url: '/api/owner/rules', headers: as(ownerToken) });
    expect(read.json().nightCutoff).toBe('03:00');
    expect(read.json().overtimeAfterMinutes).toBe(540);
    expect(read.json().overtimeCapMinutes).toBe(180);
    expect(read.json().overtimeNeedsApproval).toBe(false);
    expect(read.json().checkoutReminderMinutes).toBe(45);

    // Put it back: the cache is shared with the sweep tests above.
    await h.inject({
      method: 'PATCH',
      url: '/api/owner/rules',
      headers: as(ownerToken),
      payload: { nightCutoff: '04:00', overtimeAfterMinutes: 510, overtimeCapMinutes: 240 },
    });
    invalidateRules(rulesCache, companyId);
  });
});

/**
 * Phase 6 Definition of Done — the pure half.
 *
 *   - Every rule permutation has a deriveDayStatus test
 *   - Haversine matches known coordinate pairs within 1 m
 *   - Punching outside the fence returns the distance
 *   - A punch at 00:30 IST lands on the correct work_date
 *
 * No container: these are pure functions and must stay that way.
 */

import { describe, expect, it } from 'vitest';
import {
  GPS_ACCURACY_TOLERANCE_M,
  geofenceMessage,
  haversineMeters,
  verifyPunch,
} from '../src/services/geo.service.js';
import {
  deriveDayStatus,
  deriveLiveStatus,
  localDate,
  localDayOfWeek,
  localMinutes,
  totalWorkedMinutes,
  type DerivationRules,
  type PunchLike,
} from '../src/services/attendance.service.js';
import {
  assertKeyBelongsToCompany,
  buildPhotoKey,
  buildProfilePhotoKey,
  PhotoKeyError,
} from '../src/services/storage.service.js';

const IST = 'Asia/Kolkata';

const RULES: DerivationRules = {
  weekOffDays: [0], // Sunday
  halfDayAfter: '09:15',
  absentAfter: '13:00',
  minFullDayMinutes: 480,
  minHalfDayMinutes: 240,
  timezone: IST,
};

/** An IST wall-clock time on 2026-07-29 (a Wednesday), as a UTC instant. */
function ist(hhmm: string, date = '2026-07-29'): string {
  const [h = '0', m = '0'] = hhmm.split(':');
  const utcHour = Number(h) - 5;
  const utcMinute = Number(m) - 30;
  const base = new Date(`${date}T00:00:00Z`);
  base.setUTCHours(utcHour, utcMinute, 0, 0);
  return base.toISOString();
}

const punch = (type: 'in' | 'out', hhmm: string, date?: string): PunchLike => ({
  punchType: type,
  punchedAt: ist(hhmm, date),
});

// ---------------------------------------------------------------------------
// §6.3 — haversine
// ---------------------------------------------------------------------------

describe('§6.3 haversine', () => {
  it('is zero for the same point', () => {
    expect(haversineMeters({ lat: 15.5, lng: 73.8 }, { lat: 15.5, lng: 73.8 })).toBe(0);
  });

  it('matches a known north-south pair within 1 m', () => {
    // A degree of latitude is R × (π/180) on a sphere, which is exact for this model:
    // 6371008.8 × 0.001 × π/180 = 111.19493 m.
    const distance = haversineMeters({ lat: 0, lng: 0 }, { lat: 0.001, lng: 0 });
    expect(Math.abs(distance - 111.19493)).toBeLessThan(1);
  });

  it('matches a known east-west pair at the equator within 1 m', () => {
    const distance = haversineMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 0.001 });
    expect(Math.abs(distance - 111.19493)).toBeLessThan(1);
  });

  it('shrinks longitude distance by cos(latitude) within 1 m', () => {
    // At 60° N a degree of longitude is half what it is at the equator.
    const atSixty = haversineMeters({ lat: 60, lng: 0 }, { lat: 60, lng: 0.001 });
    expect(Math.abs(atSixty - 111.19493 * Math.cos((60 * Math.PI) / 180))).toBeLessThan(1);
  });

  it('is symmetric', () => {
    const a = { lat: 15.4909, lng: 73.8278 };
    const b = { lat: 15.4952, lng: 73.8301 };
    expect(haversineMeters(a, b)).toBeCloseTo(haversineMeters(b, a), 9);
  });

  it('measures a geofence-scale offset correctly', () => {
    // 50 m due north of a point in Goa: 50 / 111194.93 degrees of latitude.
    const origin = { lat: 15.4909, lng: 73.8278 };
    const fiftyNorth = { lat: origin.lat + 50 / 111_194.93, lng: origin.lng };
    expect(Math.abs(haversineMeters(origin, fiftyNorth) - 50)).toBeLessThan(1);
  });

  it('handles antipodal points without NaN', () => {
    // asin would overflow its domain here through rounding; atan2 does not.
    const distance = haversineMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 180 });
    expect(Number.isFinite(distance)).toBe(true);
    expect(distance).toBeGreaterThan(20_000_000);
  });
});

// ---------------------------------------------------------------------------
// §6.3 — verifyPunch
// ---------------------------------------------------------------------------

describe('§6.3 verifyPunch', () => {
  const office = { lat: 15.4909, lng: 73.8278 };
  const fence = { lat: office.lat, lng: office.lng, radiusM: 50, strict: false };
  const at = (metresNorth: number, accuracy = 10) => ({
    lat: office.lat + metresNorth / 111_194.93,
    lng: office.lng,
    accuracy,
  });

  it('accepts a punch inside the fence and reports the distance', () => {
    const verdict = verifyPunch(at(20), fence);
    expect(verdict.ok).toBe(true);
    expect(verdict.distance).not.toBeNull();
    expect(Math.round(verdict.distance ?? 0)).toBe(20);
  });

  it('RETURNS THE DISTANCE when outside the fence', () => {
    // The DoD item, and the reason the message is actionable: "you are 84 m away,
    // you need to be within 50 m" tells someone to walk closer. "Location
    // verification failed" produces a support ticket instead of a punch.
    const strictFence = { ...fence, strict: true };
    const verdict = verifyPunch(at(84), strictFence);

    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error('unreachable');
    expect(verdict.code).toBe('OUTSIDE_GEOFENCE');
    expect(Math.round(verdict.distance ?? 0)).toBe(84);
    expect(geofenceMessage(verdict)).toContain('84 m away');
    expect(geofenceMessage(verdict)).toContain('within 50 m');
  });

  it('flags rather than rejects when strict is off, which is the default', () => {
    // Phone GPS lands within 5–20 m, the same order as a 50 m fence. Hard rejection
    // turns ordinary measurement error into somebody unable to start work.
    const verdict = verifyPunch(at(84), fence);
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) throw new Error('unreachable');
    expect(verdict.flagged).toBe(true);
    expect(Math.round(verdict.distance ?? 0)).toBe(84);
  });

  it('rejects a reading too vague to say anything', () => {
    // Accuracy worse than radius + tolerance. Both "inside" and "outside" would be
    // unsupported claims, and flagging on one would be an accusation the data
    // cannot back.
    const verdict = verifyPunch(at(10, 50 + GPS_ACCURACY_TOLERANCE_M + 1), fence);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error('unreachable');
    expect(verdict.code).toBe('LOW_GPS_ACCURACY');
    // Still reports the distance and the accuracy, so the message can explain itself.
    expect(verdict.distance).not.toBeNull();
    expect(geofenceMessage(verdict)).toContain('76 m');
  });

  it('checks accuracy before the fence', () => {
    // A vague reading far outside must read as LOW_GPS_ACCURACY, not as a violation.
    const verdict = verifyPunch(at(500, 200), { ...fence, strict: true });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error('unreachable');
    expect(verdict.code).toBe('LOW_GPS_ACCURACY');
  });

  it('accepts everything when no fence has been drawn yet', () => {
    const verdict = verifyPunch(at(5000), { lat: null, lng: null, radiusM: 50, strict: true });
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) throw new Error('unreachable');
    expect(verdict.flagged).toBe(false);
    expect(verdict.distance).toBeNull();
  });

  it('flips from unflagged to flagged exactly at the radius', () => {
    // Constructing a point at *exactly* 50 m is not possible to the metre — the
    // helper's lat-per-metre constant lands a fraction either side. So the assertion
    // is about where the transition happens, which is the behaviour that matters:
    // inside is not flagged, outside is.
    const justInside = verifyPunch(at(49.5), fence);
    const justOutside = verifyPunch(at(50.5), fence);

    expect(justInside.ok && justInside.flagged).toBe(false);
    expect(justOutside.ok && justOutside.flagged).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// §6.4 — time zones
// ---------------------------------------------------------------------------

describe('§6.4 the local day', () => {
  it('files a punch at 00:30 IST on the IST date, not the previous UTC one', () => {
    // THE DoD item. 00:30 IST on 30 July is 19:00 UTC on 29 July. Filing it under
    // the UTC date shifts a whole month by a day.
    const instant = '2026-07-29T19:00:00Z';
    expect(localDate(instant, IST)).toBe('2026-07-30');
    expect(localDate(instant, 'UTC')).toBe('2026-07-29');
  });

  it('files 23:30 IST on the same IST date', () => {
    // 18:00 UTC on 29 July is 23:30 IST the same day.
    expect(localDate('2026-07-29T18:00:00Z', IST)).toBe('2026-07-29');
  });

  it('reads local minutes in the company zone', () => {
    // 03:35 UTC is 09:05 IST — before the 09:15 cutoff, though the UTC hour is not.
    expect(localMinutes('2026-07-29T03:35:00Z', IST)).toBe(9 * 60 + 5);
    expect(localMinutes('2026-07-29T03:35:00Z', 'UTC')).toBe(3 * 60 + 35);
  });

  it('reads the day of week as a calendar fact, in every zone', () => {
    // 2026-07-29 is a Wednesday; 2026-08-02 a Sunday. Everywhere.
    expect(localDayOfWeek('2026-07-29')).toBe(3);
    expect(localDayOfWeek('2026-08-02')).toBe(0);
  });

  it('is not shifted by extreme zones', () => {
    // REGRESSION. The first implementation read the date as noon UTC and formatted
    // it in the company's zone, which is already the NEXT day at UTC+13 and UTC+14.
    // A company in Kiritimati or Samoa with Sunday off therefore had its week-offs
    // shifted by a day: staff marked absent on Sundays, given Saturdays off. Nothing
    // raised, because a wrong-but-valid day of week looks exactly like a right one.
    //
    // The day of week of a calendar date does not depend on a zone at all, so the
    // fix was to stop passing one.
    expect(localDayOfWeek('2026-07-29')).toBe(3);
  });

  it('gives a different day for the same instant in two zones', () => {
    // The multi-tenant trap: a company outside IST must not be judged on an Indian
    // calendar day.
    const instant = '2026-07-29T19:00:00Z';
    expect(localDate(instant, IST)).toBe('2026-07-30');
    expect(localDate(instant, 'America/New_York')).toBe('2026-07-29');
  });
});

// ---------------------------------------------------------------------------
// §6.1 — every rule permutation
// ---------------------------------------------------------------------------

describe('§6.1 deriveDayStatus, in precedence order', () => {
  it('holiday beats everything, including punches', () => {
    const result = deriveDayStatus({
      workDate: '2026-07-29',
      rules: RULES,
      punches: [punch('in', '09:00'), punch('out', '18:00')],
      holiday: { name: 'Test Holiday' },
    });
    expect(result.dayStatus).toBe('holiday');
  });

  it('holiday beats a week-off', () => {
    // 2026-08-02 is a Sunday AND, here, a holiday. The spec's order puts holiday first.
    const result = deriveDayStatus({
      workDate: '2026-08-02',
      rules: RULES,
      punches: [],
      holiday: { name: 'Test Holiday' },
    });
    expect(result.dayStatus).toBe('holiday');
  });

  it('week-off beats leave and absence', () => {
    const result = deriveDayStatus({
      workDate: '2026-08-02',
      rules: RULES,
      punches: [],
      leave: { status: 'approved', leaveType: 'paid' },
    });
    expect(result.dayStatus).toBe('weekend');
  });

  it('approved leave beats absence and punches', () => {
    const result = deriveDayStatus({
      workDate: '2026-07-29',
      rules: RULES,
      punches: [punch('in', '09:00')],
      leave: { status: 'approved', leaveType: 'paid' },
    });
    expect(result.dayStatus).toBe('leave');
  });

  it('pending leave does not count as leave', () => {
    const result = deriveDayStatus({
      workDate: '2026-07-29',
      rules: RULES,
      punches: [],
      leave: { status: 'pending', leaveType: 'paid' },
    });
    expect(result.dayStatus).toBe('absent');
  });

  it('no punches on a working day is absent', () => {
    const result = deriveDayStatus({ workDate: '2026-07-29', rules: RULES, punches: [] });
    expect(result.dayStatus).toBe('absent');
    expect(result.liveStatus).toBe('not_started');
  });

  it('arriving after the absent cutoff is absent, even having turned up', () => {
    const result = deriveDayStatus({
      workDate: '2026-07-29',
      rules: RULES,
      punches: [punch('in', '13:30'), punch('out', '19:00')],
    });
    expect(result.dayStatus).toBe('absent');
    expect(result.isLate).toBe(true);
  });

  it('arriving after the half-day cutoff is a half day', () => {
    const result = deriveDayStatus({
      workDate: '2026-07-29',
      rules: RULES,
      punches: [punch('in', '09:16'), punch('out', '19:00')],
    });
    expect(result.dayStatus).toBe('half_day');
    expect(result.lateByMinutes).toBe(1);
  });

  it('arriving exactly on the cutoff is on time', () => {
    // Strictly after, not at. 09:15 is not late.
    const result = deriveDayStatus({
      workDate: '2026-07-29',
      rules: RULES,
      punches: [punch('in', '09:15'), punch('out', '18:00')],
    });
    expect(result.dayStatus).toBe('present');
    expect(result.isLate).toBe(false);
  });

  it('working under the full-day minimum is a half day', () => {
    // On time, but left after 5 hours against a 480-minute full day.
    const result = deriveDayStatus({
      workDate: '2026-07-29',
      rules: RULES,
      punches: [punch('in', '09:00'), punch('out', '14:00')],
    });
    expect(result.workedMinutes).toBe(300);
    expect(result.dayStatus).toBe('half_day');
  });

  it('does not mark someone down mid-morning while still on the clock', () => {
    // On time, checked in, not yet out. Worked minutes have not settled, so judging
    // them now would show every punctual employee as a half day until they leave.
    const result = deriveDayStatus({
      workDate: '2026-07-29',
      rules: RULES,
      punches: [punch('in', '09:00')],
    });
    expect(result.liveStatus).toBe('live');
    expect(result.dayStatus).toBe('present');
  });

  it('is present when on time and long enough', () => {
    const result = deriveDayStatus({
      workDate: '2026-07-29',
      rules: RULES,
      punches: [punch('in', '09:00'), punch('out', '18:00')],
    });
    expect(result.dayStatus).toBe('present');
    expect(result.workedMinutes).toBe(540);
  });

  it('honours a Mon–Sat week where Sunday alone is off', () => {
    const monSat = { ...RULES, weekOffDays: [0] };
    // Saturday 2026-08-01 is a working day here.
    expect(
      deriveDayStatus({ workDate: '2026-08-01', rules: monSat, punches: [] }).dayStatus,
    ).toBe('absent');
  });

  it('honours a Mon–Fri week where Saturday is also off', () => {
    const monFri = { ...RULES, weekOffDays: [0, 6] };
    expect(
      deriveDayStatus({ workDate: '2026-08-01', rules: monFri, punches: [] }).dayStatus,
    ).toBe('weekend');
  });

  it('judges each company by its own cutoffs', () => {
    // The §6.7 bug seen from the derivation side: the same punch is present under
    // one company's rules and a half day under another's.
    const lenient = { ...RULES, halfDayAfter: '10:00' };
    const strict = { ...RULES, halfDayAfter: '09:00' };
    const punches = [punch('in', '09:30'), punch('out', '19:00')];

    expect(deriveDayStatus({ workDate: '2026-07-29', rules: lenient, punches }).dayStatus).toBe('present');
    expect(deriveDayStatus({ workDate: '2026-07-29', rules: strict, punches }).dayStatus).toBe('half_day');
  });

  it('compares cutoffs in the company zone, not UTC', () => {
    // 09:00 IST is 03:30 UTC. Judged against UTC it would look wildly early and the
    // half-day cutoff would never fire for anyone.
    const result = deriveDayStatus({
      workDate: '2026-07-29',
      rules: { ...RULES, timezone: IST },
      punches: [punch('in', '09:30'), punch('out', '19:00')],
    });
    expect(result.dayStatus).toBe('half_day');

    const asUtc = deriveDayStatus({
      workDate: '2026-07-29',
      rules: { ...RULES, timezone: 'UTC' },
      punches: [punch('in', '09:30'), punch('out', '19:00')],
    });
    // The same instant is 04:00 UTC — before every cutoff.
    expect(asUtc.dayStatus).toBe('present');
  });

  it('handles an out with no in', () => {
    const result = deriveDayStatus({
      workDate: '2026-07-29',
      rules: RULES,
      punches: [punch('out', '18:00')],
    });
    // No arrival to judge, so the day is absent rather than a crash.
    expect(result.dayStatus).toBe('absent');
    expect(result.workedMinutes).toBe(0);
  });

  /**
   * 0033 — the owner correcting what a day COUNTS as.
   *
   * It is an INPUT to derivation because the day is re-derived on every punch: a
   * correction applied anywhere else is undone by the next check-out. These pin where it
   * sits in the chain — above the clock and the leave request, below the calendar.
   */
  describe('a day whose status the owner corrected', () => {
    it('is present however late the arrival, and still says how late', () => {
      const result = deriveDayStatus({
        workDate: '2026-07-29',
        rules: RULES,
        punches: [punch('in', '13:50')],
        statusOverride: 'present',
      });
      expect(result.dayStatus).toBe('present');
      // The correction changes what the day counts as, not when they walked in.
      expect(result.isLate).toBe(true);
      expect(result.lateByMinutes).toBe(275);
    });

    it('stays present when they then leave short of a full day', () => {
      // THE CASE THE COLUMNS EXIST FOR: corrected at 14:00, checked out at 18:00.
      // Uncorrected, this is an absence (13:50 is past the cutoff) and would be again on
      // check-out.
      const result = deriveDayStatus({
        workDate: '2026-07-29',
        rules: RULES,
        punches: [punch('in', '13:50'), punch('out', '18:00')],
        statusOverride: 'present',
      });
      expect(result.dayStatus).toBe('present');
      expect(result.liveStatus).toBe('checked_out');
      expect(result.workedMinutes).toBe(250);
    });

    it('is present with no punch at all', () => {
      // A whole day at a client's site: nothing to punch, and not an absence.
      const result = deriveDayStatus({
        workDate: '2026-07-29',
        rules: RULES,
        punches: [],
        statusOverride: 'present',
      });
      expect(result.dayStatus).toBe('present');
      expect(result.isLate).toBe(false);
    });

    /**
     * IT CUTS BOTH WAYS. A perfect day on the clock — 09:00 to 18:00 — is whatever the
     * owner has said it is, and it goes on being that when the punches are read again.
     */
    it('can take a day DOWN as well as up', () => {
      const punches = [punch('in', '09:00'), punch('out', '18:00')];
      const day = (statusOverride: 'half_day' | 'absent') =>
        deriveDayStatus({ workDate: '2026-07-29', rules: RULES, punches, statusOverride });

      expect(day('half_day').dayStatus).toBe('half_day');
      expect(day('absent').dayStatus).toBe('absent');
      // The times are left exactly as they were recorded.
      expect(day('absent').workedMinutes).toBe(540);
      expect(day('absent').liveStatus).toBe('checked_out');
    });

    it('makes a day leave though nobody filed a request, and takes the card with it', () => {
      const result = deriveDayStatus({
        workDate: '2026-07-29',
        rules: RULES,
        punches: [punch('in', '09:00')],
        statusOverride: 'leave',
      });
      expect(result.dayStatus).toBe('leave');
      // 'leave' is a live status too — it is what removes the punch buttons.
      expect(result.liveStatus).toBe('leave');
    });

    it('overrules an APPROVED leave request, and gives the card back', () => {
      // The person came in after all. Left reading the request, the day would stay
      // 'leave' and their punch card would stay locked behind a request the owner had
      // just overruled.
      const result = deriveDayStatus({
        workDate: '2026-07-29',
        rules: RULES,
        punches: [punch('in', '09:00')],
        leave: { status: 'approved', leaveType: 'paid' },
        statusOverride: 'present',
      });
      expect(result.dayStatus).toBe('present');
      expect(result.liveStatus).toBe('live');
    });

    it('still yields to a holiday and a week-off', () => {
      // Those are the calendar, not a judgement about one person's day, so a
      // correction does not outrank them — the same reason punches do not.
      const corrected = { rules: RULES, punches: [], statusOverride: 'present' as const };
      expect(
        deriveDayStatus({ ...corrected, workDate: '2026-07-29', holiday: { name: 'Test' } })
          .dayStatus,
      ).toBe('holiday');
      expect(deriveDayStatus({ ...corrected, workDate: '2026-08-02' }).dayStatus).toBe('weekend');
    });

    it('earns overtime on a present or half day, and on nothing else', () => {
      // 13:30 to 23:00 is nine and a half hours. Uncorrected the day is an absence, and
      // an absence earns nothing however long it ran.
      const punches = [punch('in', '13:30'), punch('out', '23:00')];
      const day = (statusOverride: 'present' | 'half_day' | 'absent' | 'leave' | null) =>
        deriveDayStatus({ workDate: '2026-07-29', rules: RULES, punches, statusOverride });

      expect(day(null).dayStatus).toBe('absent');
      expect(day(null).overtimeMinutes).toBe(0);

      expect(day('present').overtimeMinutes).toBe(60);
      expect(day('half_day').overtimeMinutes).toBe(60);
      expect(day('absent').overtimeMinutes).toBe(0);
      expect(day('leave').overtimeMinutes).toBe(0);
    });
  });
});

describe('§6.2 the live-status machine', () => {
  it('walks not_started -> live -> checked_out -> live', () => {
    expect(deriveLiveStatus([])).toBe('not_started');
    expect(deriveLiveStatus([punch('in', '09:00')])).toBe('live');
    expect(deriveLiveStatus([punch('in', '09:00'), punch('out', '13:00')])).toBe('checked_out');
    expect(
      deriveLiveStatus([punch('in', '09:00'), punch('out', '13:00'), punch('in', '14:00')]),
    ).toBe('live');
  });

  it('approved leave short-circuits the machine', () => {
    expect(deriveLiveStatus([punch('in', '09:00')], { status: 'approved', leaveType: 'paid' })).toBe('leave');
  });

  it('is insensitive to the order punches arrive in', () => {
    const forwards = [punch('in', '09:00'), punch('out', '13:00'), punch('in', '14:00')];
    expect(deriveLiveStatus([...forwards].reverse())).toBe(deriveLiveStatus(forwards));
  });
});

describe('worked minutes', () => {
  it('sums multiple in/out pairs', () => {
    expect(
      totalWorkedMinutes([
        punch('in', '09:00'),
        punch('out', '13:00'),
        punch('in', '14:00'),
        punch('out', '18:00'),
      ]),
    ).toBe(480);
  });

  it('ignores a trailing unpaired in', () => {
    expect(totalWorkedMinutes([punch('in', '09:00'), punch('out', '13:00'), punch('in', '14:00')])).toBe(240);
  });

  it('never goes negative on a stray out', () => {
    expect(totalWorkedMinutes([punch('out', '09:00'), punch('in', '10:00'), punch('out', '12:00')])).toBe(120);
  });
});

// ---------------------------------------------------------------------------
// §6.6 — photo keys
// ---------------------------------------------------------------------------

describe('§6.6 photo keys are tenant-prefixed', () => {
  const companyA = '11111111-1111-1111-1111-111111111111';
  const companyB = '22222222-2222-2222-2222-222222222222';
  const punchId = '33333333-3333-3333-3333-333333333333';
  const userId = '44444444-4444-4444-4444-444444444444';

  it('builds the specified format', () => {
    expect(buildPhotoKey(companyA, '2026-07-29', punchId)).toBe(
      `punches/${companyA}/2026-07-29/${punchId}.jpg`,
    );
  });

  it('REJECTS a key from another company', () => {
    // The DoD item. A key issued for company A must not be presentable by company B,
    // and vice versa — a flat namespace is one of the three bugs that only appear
    // with multiple tenants (§12.5).
    const keyForA = buildPhotoKey(companyA, '2026-07-29', punchId);
    expect(() => assertKeyBelongsToCompany(keyForA, companyA, 'punch')).not.toThrow();
    expect(() => assertKeyBelongsToCompany(keyForA, companyB, 'punch')).toThrow(
      PhotoKeyError,
    );
  });

  it('rejects a path that was never issued', () => {
    for (const forged of [
      'punches/../../etc/passwd',
      `punches/${companyA}/2026-07-29/${punchId}.jpg/../../${companyB}/x.jpg`,
      `/punches/${companyA}/2026-07-29/${punchId}.jpg`,
      `punches/${companyA}/2026-07-29/${punchId}.png`,
      `punches/not-a-uuid/2026-07-29/${punchId}.jpg`,
      '',
    ]) {
      expect(() => assertKeyBelongsToCompany(forged, companyA, 'punch')).toThrow(
        PhotoKeyError,
      );
    }
  });

  it('keeps profile photos in their own prefix', () => {
    // Not tidiness — retention. Punch photos are deleted at the end of their day and
    // a profile photo has to outlive that, so the obvious bucket lifecycle rule
    // ("expire everything under punches/") must not be able to reach it.
    const key = buildProfilePhotoKey(companyA, userId, punchId);
    expect(key).toBe(`profiles/${companyA}/${userId}/${punchId}.jpg`);
    expect(key.startsWith('punches/')).toBe(false);
    expect(() => assertKeyBelongsToCompany(key, companyA, 'profile')).not.toThrow();
    expect(() => assertKeyBelongsToCompany(key, companyB, 'profile')).toThrow(
      PhotoKeyError,
    );
  });

  it('WILL NOT let one kind of key stand in for the other', () => {
    /*
     * A profile photo presented as a punch photo would make that punch's evidence a
     * picture taken on some other day — the one thing the punch photo exists to be.
     * And a punch key accepted as a profile photo would put the face attendance
     * matches against inside the prefix the purge job empties every night.
     *
     * Both directions, because a check that only holds one way is half a check.
     */
    const punchKey = buildPhotoKey(companyA, '2026-07-29', punchId);
    const profileKey = buildProfilePhotoKey(companyA, userId, punchId);

    expect(() => assertKeyBelongsToCompany(profileKey, companyA, 'punch')).toThrow(
      PhotoKeyError,
    );
    expect(() => assertKeyBelongsToCompany(punchKey, companyA, 'profile')).toThrow(
      PhotoKeyError,
    );
  });
});

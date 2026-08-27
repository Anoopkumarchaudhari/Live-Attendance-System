/**
 * §6.8/§6.9 — overtime, and the two shapes of "there is no check-out".
 *
 * THE PROBLEM THESE TESTS PIN DOWN. A day with a check-in and no check-out is the same
 * data whether somebody worked until 01:00 or left at 18:00 and forgot the button.
 * Nothing can separate them, so nothing here tries: what is asserted instead is that the
 * safe answer is always the one taken — a full attendance day for the person, and no
 * money for anybody, until a human says otherwise.
 *
 * No container: these are pure functions and must stay that way.
 */

import { describe, expect, it } from 'vitest';
import {
  OVERTIME_DEFAULTS,
  deriveDayStatus,
  isBeforeNightCutoff,
  previousDate,
  shiftIsoDate,
  toRulesSnapshot,
  type DerivationRules,
  type PunchLike,
} from '../src/services/attendance.service.js';

const IST = 'Asia/Kolkata';

const RULES: DerivationRules = {
  weekOffDays: [0], // Sunday
  halfDayAfter: '09:15',
  absentAfter: '13:00',
  minFullDayMinutes: 480,
  minHalfDayMinutes: 240,
  timezone: IST,
  nightCutoff: '04:00',
  overtimeAfterMinutes: 480,
  overtimeCapMinutes: 240,
  overtimeNeedsApproval: true,
};

/** An IST wall-clock time on a given date, as the instant it actually is. */
const ist = (date: string, hhmm: string): string =>
  new Date(`${date}T${hhmm}:00+05:30`).toISOString();

/** A Wednesday. Not a week-off under RULES, and not a holiday anywhere here. */
const DAY = '2026-07-29';

function day(punches: PunchLike[], rules: Partial<DerivationRules> = {}) {
  return deriveDayStatus({
    workDate: DAY,
    rules: { ...RULES, ...rules },
    punches,
  });
}

describe('overtime', () => {
  it('is zero on an ordinary day', () => {
    const result = day([
      { punchType: 'in', punchedAt: ist(DAY, '09:00') },
      { punchType: 'out', punchedAt: ist(DAY, '17:00') },
    ]);
    expect(result.dayStatus).toBe('present');
    expect(result.overtimeMinutes).toBe(0);
    expect(result.reviewReason).toBeNull();
  });

  it('counts the minutes past a full day', () => {
    const result = day([
      { punchType: 'in', punchedAt: ist(DAY, '09:00') },
      { punchType: 'out', punchedAt: ist(DAY, '19:30') },
    ]);
    // 10h30m worked, 8h of it a normal day.
    expect(result.workedMinutes).toBe(630);
    expect(result.overtimeMinutes).toBe(150);
    expect(result.reviewReason).toBe('overtime');
  });

  /**
   * THE GUARD THAT MATTERS MOST. A forgotten check-out that somehow reaches derivation
   * with a real fourteen-hour span must not be able to produce a fourteen-hour bill —
   * the cap is the difference between a bug costing an afternoon of somebody's time and
   * it costing a day's payroll.
   */
  it('never exceeds the daily cap, however long the span', () => {
    const result = day([
      { punchType: 'in', punchedAt: ist(DAY, '06:00') },
      { punchType: 'out', punchedAt: ist(DAY, '23:59') },
    ]);
    expect(result.workedMinutes).toBeGreaterThan(1000);
    expect(result.overtimeMinutes).toBe(240); // the cap, not the arithmetic
  });

  /**
   * A day still running has no end, so any overtime figure derived from it is a figure
   * that will change. Somebody at their desk at 17:59 is not accruing minutes that
   * vanish when they leave at 18:00.
   */
  it('is zero while the shift is still open', () => {
    const result = day([{ punchType: 'in', punchedAt: ist(DAY, '06:00') }]);
    expect(result.liveStatus).toBe('live');
    expect(result.overtimeMinutes).toBe(0);
    expect(result.reviewReason).toBeNull();
  });

  it('is zero on a week-off, whatever was worked', () => {
    const sunday = deriveDayStatus({
      workDate: '2026-07-26', // a Sunday
      rules: RULES,
      punches: [
        { punchType: 'in', punchedAt: ist('2026-07-26', '09:00') },
        { punchType: 'out', punchedAt: ist('2026-07-26', '21:00') },
      ],
    });
    expect(sunday.dayStatus).toBe('weekend');
    expect(sunday.overtimeMinutes).toBe(0);
  });

  it('is zero on a holiday, whatever was worked', () => {
    const result = deriveDayStatus({
      workDate: DAY,
      rules: RULES,
      holiday: { name: 'Rakshabandhan' },
      punches: [
        { punchType: 'in', punchedAt: ist(DAY, '09:00') },
        { punchType: 'out', punchedAt: ist(DAY, '21:00') },
      ],
    });
    expect(result.dayStatus).toBe('holiday');
    expect(result.overtimeMinutes).toBe(0);
  });

  /**
   * A LATE ARRIVAL STILL EARNS IT. Somebody who came in at 11:00 and left at 01:00
   * worked fourteen hours; the lateness is already paid for by the half-day deduction,
   * and charging them twice for it would be the kind of quiet unfairness nobody notices
   * until they add up a payslip.
   */
  it('is earned on a half day too', () => {
    const result = day([
      { punchType: 'in', punchedAt: ist(DAY, '11:00') },
      { punchType: 'out', punchedAt: ist(DAY, '22:00') },
    ]);
    expect(result.dayStatus).toBe('half_day');
    expect(result.overtimeMinutes).toBe(180); // 11h worked, 8h a full day
  });

  it('stands on its own when the owner has turned approval off', () => {
    const result = day(
      [
        { punchType: 'in', punchedAt: ist(DAY, '09:00') },
        { punchType: 'out', punchedAt: ist(DAY, '19:30') },
      ],
      { overtimeNeedsApproval: false },
    );
    expect(result.overtimeMinutes).toBe(150);
    // Nothing to ask, so nothing in the queue.
    expect(result.reviewReason).toBeNull();
  });

  it('respects a grace period before the clock starts', () => {
    const result = day(
      [
        { punchType: 'in', punchedAt: ist(DAY, '09:00') },
        { punchType: 'out', punchedAt: ist(DAY, '17:20') },
      ],
      { overtimeAfterMinutes: 510 }, // a full day plus 30 minutes
    );
    expect(result.workedMinutes).toBe(500);
    expect(result.overtimeMinutes).toBe(0);
  });
});

/**
 * THE 02:00 TAP FROM SOMEBODY'S BED.
 *
 * The hardest case in the feature, and the one a naive implementation pays for. A person
 * leaves at 21:00, remembers at 02:00, and presses CHECK OUT from home. The punch is
 * real and the person is being honest — they are trying to fix their record — but it is
 * not five hours of work, and there is nothing in the timestamp that says so.
 *
 * What says so is WHERE they were standing. A check-out made away from the workplace
 * closes the day and earns nothing until somebody confirms it, which means faking
 * overtime requires standing at the office at 02:00 — and that is not faking overtime.
 */
describe('a check-out made away from the workplace', () => {
  it('earns no overtime and asks for a person', () => {
    const result = day([
      { punchType: 'in', punchedAt: ist(DAY, '09:00'), flagged: false },
      { punchType: 'out', punchedAt: ist(DAY, '23:00'), flagged: true },
    ]);
    expect(result.workedMinutes).toBe(840);
    expect(result.overtimeMinutes).toBe(0);
    expect(result.reviewReason).toBe('off_site_checkout');
  });

  /**
   * AN ORDINARY DAY IS NOT A QUESTION. Somebody tapping out from the car park at the end
   * of a normal day is nobody's problem, and a queue that filled up with those is a queue
   * an owner stops reading — which then costs them the days that genuinely needed it.
   *
   * This is why the off-site test sits BELOW the overtime threshold in deriveOvertime
   * rather than above it: only a day that is both long enough to be worth money AND
   * ended somewhere other than work is worth anybody's attention.
   */
  it('is ignored entirely on a day with no overtime in it', () => {
    const result = day([
      { punchType: 'in', punchedAt: ist(DAY, '09:00'), flagged: false },
      { punchType: 'out', punchedAt: ist(DAY, '17:00'), flagged: true },
    ]);
    expect(result.dayStatus).toBe('present');
    expect(result.reviewReason).toBeNull();
  });

  /**
   * AND THE GRACE ABSORBS THE NEAR MISSES. Four minutes past a full day is not overtime
   * by anybody's reckoning, and with a flat threshold it would be — putting an ordinary
   * evening in front of the owner to approve. This is the case the default grace exists
   * for, so it is asserted against the DEFAULT rather than the fixture's round 480.
   */
  it('leaves a few minutes over a full day alone', () => {
    const result = day(
      [
        { punchType: 'in', punchedAt: ist(DAY, '09:00'), flagged: false },
        { punchType: 'out', punchedAt: ist(DAY, '17:04'), flagged: true },
      ],
      { overtimeAfterMinutes: OVERTIME_DEFAULTS.overtimeAfterMinutes },
    );
    expect(result.workedMinutes).toBe(484);
    expect(result.overtimeMinutes).toBe(0);
    expect(result.reviewReason).toBeNull();
  });

  /**
   * Only the LAST check-out decides it. A flagged arrival is a different question —
   * somebody punching in from outside the fence is a geofence matter, and it is already
   * reported as one; it says nothing about when they finished.
   */
  it('is decided by the departure, not by the arrival', () => {
    const result = day([
      { punchType: 'in', punchedAt: ist(DAY, '09:00'), flagged: true },
      { punchType: 'out', punchedAt: ist(DAY, '19:30'), flagged: false },
    ]);
    expect(result.overtimeMinutes).toBe(150);
    expect(result.reviewReason).toBe('overtime');
  });
});

/**
 * The shift that runs past midnight.
 *
 * Only the BOUNDARY is pure — which day a punch is filed against also depends on whether
 * that person's previous day is still open, which is a database question and lives in
 * the drain (offline/intents.ts). What is asserted here is the comparison both sides use,
 * because a drain and a night sweep that disagreed about where midnight ends would close
 * a shift somebody was still working.
 */
describe('the night cut-off', () => {
  it('treats the small hours as still yesterday', () => {
    expect(isBeforeNightCutoff(ist('2026-07-30', '00:30'), IST, '04:00')).toBe(true);
    expect(isBeforeNightCutoff(ist('2026-07-30', '01:00'), IST, '04:00')).toBe(true);
    expect(isBeforeNightCutoff(ist('2026-07-30', '02:00'), IST, '04:00')).toBe(true);
    expect(isBeforeNightCutoff(ist('2026-07-30', '03:59'), IST, '04:00')).toBe(true);
  });

  it('gives a genuine early start its own day', () => {
    expect(isBeforeNightCutoff(ist('2026-07-30', '04:00'), IST, '04:00')).toBe(false);
    expect(isBeforeNightCutoff(ist('2026-07-30', '05:30'), IST, '04:00')).toBe(false);
    expect(isBeforeNightCutoff(ist('2026-07-30', '18:00'), IST, '04:00')).toBe(false);
  });

  /**
   * IN THE COMPANY'S ZONE, never the server's. 22:00 UTC is already half past three the
   * next morning in Kolkata — read in the wrong zone, an ordinary evening punch would be
   * filed against the previous day and a whole month would slide by one.
   */
  it('is read in the company zone rather than UTC', () => {
    const eveningInIndia = '2026-07-29T22:00:00+05:30'; // 16:30 UTC
    expect(isBeforeNightCutoff(eveningInIndia, IST, '04:00')).toBe(false);
    expect(isBeforeNightCutoff(eveningInIndia, 'UTC', '04:00')).toBe(false);

    const lateUtcEvening = '2026-07-29T22:00:00Z'; // 03:30 IST on the 30th
    expect(isBeforeNightCutoff(lateUtcEvening, IST, '04:00')).toBe(true);
    expect(isBeforeNightCutoff(lateUtcEvening, 'UTC', '04:00')).toBe(false);
  });

  it('follows the owner when they move it', () => {
    expect(isBeforeNightCutoff(ist('2026-07-30', '02:30'), IST, '02:00')).toBe(false);
    expect(isBeforeNightCutoff(ist('2026-07-30', '05:30'), IST, '06:00')).toBe(true);
  });
});

describe('calendar arithmetic', () => {
  it('steps across a month boundary', () => {
    expect(previousDate('2026-08-01')).toBe('2026-07-31');
    expect(shiftIsoDate('2026-07-31', 1)).toBe('2026-08-01');
  });

  it('knows about February', () => {
    expect(previousDate('2028-03-01')).toBe('2028-02-29');
    expect(shiftIsoDate('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('steps across a year boundary', () => {
    expect(previousDate('2027-01-01')).toBe('2026-12-31');
    expect(shiftIsoDate('2026-12-31', 1)).toBe('2027-01-01');
  });
});

/**
 * INVARIANT 4, extended to the new rules.
 *
 * A cap raised in December must not silently rewrite how much overtime July recorded, so
 * the overtime settings travel with the day exactly as the cutoffs always have. The night
 * boundary is snapshotted too even though derivation never reads it: a punch queued
 * offline on Tuesday drains on Thursday, and it has to be filed against Tuesday's
 * boundary rather than one the owner has moved since.
 */
describe('the frozen rules', () => {
  it('carries the overtime settings onto the row', () => {
    const snapshot = toRulesSnapshot(RULES);
    expect(snapshot.nightCutoff).toBe('04:00');
    expect(snapshot.overtimeAfterMinutes).toBe(480);
    expect(snapshot.overtimeCapMinutes).toBe(240);
    expect(snapshot.overtimeNeedsApproval).toBe(true);
  });

  it('fills in defaults for a rules set that predates them', () => {
    const { nightCutoff, overtimeAfterMinutes, overtimeCapMinutes, ...older } = RULES;
    void nightCutoff;
    void overtimeAfterMinutes;
    void overtimeCapMinutes;

    const snapshot = toRulesSnapshot(older);
    expect(snapshot.nightCutoff).toBe('04:00');
    expect(snapshot.overtimeAfterMinutes).toBe(OVERTIME_DEFAULTS.overtimeAfterMinutes);
    expect(snapshot.overtimeCapMinutes).toBe(240);
  });

  /**
   * A row derived under the old defaults keeps deriving. The alternative — throwing on a
   * snapshot with no overtime keys — would strand every queued punch from before 0025 in
   * the outbox for ever, which is the one failure the durability path may not have.
   */
  it('derives a day from a snapshot written before overtime existed', () => {
    const { nightCutoff, overtimeAfterMinutes, overtimeCapMinutes, overtimeNeedsApproval, ...older } =
      RULES;
    void nightCutoff;
    void overtimeAfterMinutes;
    void overtimeCapMinutes;
    void overtimeNeedsApproval;

    const result = deriveDayStatus({
      workDate: DAY,
      rules: older,
      punches: [
        { punchType: 'in', punchedAt: ist(DAY, '09:00') },
        { punchType: 'out', punchedAt: ist(DAY, '19:30') },
      ],
    });
    expect(result.dayStatus).toBe('present');
    // 10h30m worked against the DEFAULT threshold, which carries the grace.
    expect(result.overtimeMinutes).toBe(630 - OVERTIME_DEFAULTS.overtimeAfterMinutes);
  });
});

import { describe, expect, it } from 'vitest';
import {
  buttonFor,
  derivePunchState,
  enabledAction,
  formatCountdown,
  isLateArrival,
  OPPOSITE_PUNCH_COOLDOWN_SECONDS,
  SUCCESS_HOLD_MS,
} from '../components/attendance/punchState';

/**
 * DESIGN_PROMPT.md §9 lists four non-negotiable checks about the punch button. Three
 * of them are decided entirely by this module, and every one of them fails SILENTLY —
 * a wrong state still renders a plausible-looking button. That is why they are tested
 * by name rather than left to a visual pass over /preview.
 */

const NOON = new Date('2026-03-17T12:00:00Z');
const shift = (ms: number) => new Date(NOON.getTime() + ms);

const base = {
  dayStatus: null,
  liveStatus: null,
  firstIn: null,
  lastOut: null,
  workedMinutes: 0,
  now: NOON,
} as const;

describe('derivePunchState', () => {
  it('offers CHECK IN when the day has not started', () => {
    const s = derivePunchState({ ...base });
    expect(s.kind).toBe('not_started');
    expect(buttonFor(s)?.label).toBe('CHECK IN');
    expect(buttonFor(s)?.action).toBe('in');
    expect(buttonFor(s)?.confirm).toBe(false);
  });

  it('offers CHECK OUT while live, and asks for confirmation', () => {
    const s = derivePunchState({
      ...base,
      liveStatus: 'live',
      firstIn: shift(-3 * 3600_000),
      workedMinutes: 180,
    });
    expect(s.kind).toBe('live');
    // §3.5 — the asymmetry is the point. Checking out ends the day and cuts pay.
    expect(buttonFor(s)?.confirm).toBe(true);
    expect(buttonFor(s)?.label).toBe('CHECK OUT');
  });

  it('never ENABLES check in and check out at the same time', () => {
    // Both buttons are drawn, so this is now the invariant that keeps that safe: at
    // most one of the pair is ever tappable. A state that enabled both would let one
    // tap open the day and the next close it a second later.
    const states = [
      derivePunchState({ ...base }),
      derivePunchState({ ...base, liveStatus: 'live', firstIn: shift(-3600_000) }),
      derivePunchState({
        ...base,
        liveStatus: 'checked_out',
        firstIn: shift(-8 * 3600_000),
        lastOut: NOON,
        workedMinutes: 480,
      }),
      derivePunchState({ ...base, liveStatus: 'leave' }),
      derivePunchState({ ...base, dayStatus: 'weekend' }),
      derivePunchState({ ...base, lastPunchAt: shift(-5_000) }),
      derivePunchState({ ...base, justPunched: { direction: 'in', at: shift(-1_000) } }),
    ];
    for (const s of states) {
      const a = enabledAction(s);
      // Either nothing is enabled, or exactly one direction is. `enabledAction`
      // returns a single value, so a pair is unrepresentable — which is the point.
      expect(a === null || a === 'in' || a === 'out').toBe(true);
    }
  });

  it('ends the day at check-out — one check in and one check out per day', () => {
    // The 24-hour rule. "Check in again" used to be offered here, which made a second
    // shift look supported when derivation only ever keeps the first in and the last
    // out. The server refuses a second punch too; this is the half the user sees.
    const s = derivePunchState({
      ...base,
      liveStatus: 'checked_out',
      firstIn: shift(-8 * 3600_000),
      lastOut: NOON,
      workedMinutes: 480,
    });
    expect(s.kind).toBe('checked_out');
    expect(enabledAction(s)).toBeNull();
    expect(buttonFor(s)).toBeNull();
  });

  it('enables exactly the direction the day is waiting for', () => {
    const notStarted = derivePunchState({ ...base });
    expect(enabledAction(notStarted)).toBe('in');

    const working = derivePunchState({
      ...base,
      liveStatus: 'live',
      firstIn: shift(-3 * 3600_000),
      workedMinutes: 180,
    });
    expect(enabledAction(working)).toBe('out');
  });

  it('enables neither button while the cooldown runs', () => {
    // The cooldown still returns a spec — it needs one to hold the slot's size — so
    // this is the case where `buttonFor` and `enabledAction` deliberately disagree.
    const cooling = derivePunchState({ ...base, lastPunchAt: shift(-5_000) });
    expect(cooling.kind).toBe('cooldown');
    expect(buttonFor(cooling)).not.toBeNull();
    expect(enabledAction(cooling)).toBeNull();
  });

  it('holds the success state for five seconds, offering nothing to tap', () => {
    // §3.5 guard 1. The second tap of a double tap has nowhere to land BECAUSE there
    // is no button, not because a disabled one swallows it.
    const justIn = { direction: 'in' as const, at: NOON };
    const during = derivePunchState({
      ...base,
      justPunched: justIn,
      now: shift(SUCCESS_HOLD_MS - 1),
    });
    expect(during.kind).toBe('success');
    expect(buttonFor(during)).toBeNull();

    const after = derivePunchState({
      ...base,
      justPunched: justIn,
      lastPunchAt: NOON,
      now: shift(SUCCESS_HOLD_MS + 1),
    });
    expect(after.kind).not.toBe('success');
  });

  it('blocks an opposite punch for sixty seconds after one lands', () => {
    // §3.5 guard 2. Nobody works a forty-second shift; this is the slow-connection
    // double tap that would otherwise record one.
    const inCooldown = derivePunchState({
      ...base,
      liveStatus: 'live',
      firstIn: NOON,
      lastPunchAt: NOON,
      now: shift(13_000),
    });
    expect(inCooldown.kind).toBe('cooldown');
    if (inCooldown.kind === 'cooldown') {
      expect(inCooldown.next).toBe('out');
      expect(inCooldown.secondsLeft).toBeCloseTo(OPPOSITE_PUNCH_COOLDOWN_SECONDS - 13, 3);
    }

    const released = derivePunchState({
      ...base,
      liveStatus: 'live',
      firstIn: NOON,
      lastPunchAt: NOON,
      now: shift(OPPOSITE_PUNCH_COOLDOWN_SECONDS * 1000 + 1),
    });
    expect(released.kind).toBe('live');
  });

  it('keeps the cooldown button at the same 64px height as the state it replaces', () => {
    // §9 — "the punch button does not move, resize or reposition between states."
    // A shorter cooldown button would make the card jump the moment it expires.
    const cooling = derivePunchState({ ...base, lastPunchAt: shift(-5_000) });
    const ready = derivePunchState({ ...base });
    expect(buttonFor(cooling)?.height).toBe(buttonFor(ready)?.height);
    expect(buttonFor(cooling)?.height).toBe(64);
  });

  it('offers no punch on approved leave', () => {
    const s = derivePunchState({ ...base, liveStatus: 'leave', approvedBy: 'Priya' });
    expect(s.kind).toBe('leave');
    expect(buttonFor(s)).toBeNull();
  });

  it('still offers a punch on a week off or holiday', () => {
    // Someone working a Sunday must be able to record it; the punch is written
    // flagged so the owner sees the context rather than the day being lost.
    for (const dayStatus of ['weekend', 'holiday'] as const) {
      const s = derivePunchState({ ...base, dayStatus });
      expect(s.kind).toBe(dayStatus);
      expect(buttonFor(s)?.action).toBe('in');
    }
  });

  it('shows the day, not the word "Weekend", once someone has punched on a Sunday', () => {
    const s = derivePunchState({
      ...base,
      dayStatus: 'weekend',
      liveStatus: 'live',
      firstIn: shift(-3600_000),
      workedMinutes: 60,
    });
    expect(s.kind).toBe('live');
  });

  it('lets an error be retried immediately — a failed punch starts no cooldown', () => {
    // The component only sets lastPunchAt after onPunch RESOLVES. If a rejected punch
    // started the cooldown, a user outside the geofence would be locked out for a
    // minute for an action that never happened.
    const s = derivePunchState({ ...base, lastPunchAt: null });
    expect(s.kind).toBe('not_started');
  });
});

describe('formatCountdown', () => {
  it('reads as a duration, never a bare number', () => {
    expect(formatCountdown(47)).toBe('0:47');
    expect(formatCountdown(60)).toBe('1:00');
    expect(formatCountdown(9)).toBe('0:09');
  });

  it('never goes negative when the clock drifts past zero', () => {
    expect(formatCountdown(-3)).toBe('0:00');
  });
});

/**
 * The comparison that decides whether somebody is asked to explain their morning.
 *
 * It is the client half of a rule the server also enforces, and the two have to agree:
 * a card that does not ask produces a punch the server refuses, and a card that asks
 * when it should not puts a box in front of somebody who arrived on time. Both failures
 * are silent — the button still looks right — and both depend on a timezone the device
 * this runs on almost never shares.
 */
describe('isLateArrival', () => {
  const IST = 'Asia/Kolkata';
  // 09:40 in Delhi, written as the instant it actually is. Every case below reads the
  // same moment through a different company's zone, which is the whole question.
  const at0940IST = new Date('2026-03-17T04:10:00Z');

  it('is late after the cutoff and not before it', () => {
    expect(isLateArrival(at0940IST, '09:15', IST)).toBe(true);
    expect(isLateArrival(at0940IST, '10:00', IST)).toBe(false);
  });

  it('treats the cutoff minute itself as on time', () => {
    // `deriveDayStatus` uses `arrival > cutoff`, so 09:15:00 is not late. Getting this
    // backwards would ask somebody to explain a day the server records as present.
    expect(isLateArrival(new Date('2026-03-17T03:45:00Z'), '09:15', IST)).toBe(false);
  });

  it('reads the clock in the COMPANY’S zone, not the device’s', () => {
    /*
     * The same instant is 09:40 in Delhi and 04:10 in London. A company on London time
     * with an 09:15 cutoff has a punctual arrival here; one in Delhi has a late one.
     * Reading the browser's own zone is how somebody travelling — or a laptop set to
     * the wrong region — gets interrogated about a morning they were early for.
     */
    expect(isLateArrival(at0940IST, '09:15', 'Europe/London')).toBe(false);
    expect(isLateArrival(at0940IST, '09:15', IST)).toBe(true);
  });

  it('says NOT LATE while the rules are still in flight', () => {
    // Deliberate: the server refuses a late punch that carries no reason and the card
    // opens the sheet on that refusal, so guessing wrong this way is recoverable.
    // Guessing the other way interrogates people who are on time.
    expect(isLateArrival(at0940IST, undefined, IST)).toBe(false);
    expect(isLateArrival(at0940IST, '09:15', undefined)).toBe(false);
    expect(isLateArrival(at0940IST, null, null)).toBe(false);
  });
});

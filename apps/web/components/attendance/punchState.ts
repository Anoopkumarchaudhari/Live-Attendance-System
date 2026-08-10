import type { DayStatus } from "@liveattendance/shared";
import { timeInZone } from "../../lib/dates";

/**
 * DESIGN_PROMPT.md §3.4–3.5 — the punch state machine.
 *
 * Kept out of the component so the transitions can be reasoned about and tested
 * without rendering anything.
 *
 * THE CENTRAL DECISION: at most one action is ever ENABLED.
 *
 * Both buttons are now drawn — an owner asked for the pair, one navy and one red, so
 * that the day's shape is visible at a glance rather than inferred from a button that
 * changes its own label. That is a presentation change only. The invariant underneath
 * is unchanged and is what `enabledAction` encodes: Check In and Check Out are
 * mutually exclusive, so at any instant at most ONE of the two is tappable and the
 * other is inert. Rendering the inert one is what makes the state legible; letting it
 * be pressed would not be.
 *
 * ONE CHECK-IN AND ONE CHECK-OUT PER DAY.
 *
 * Checking out ends the day. There is deliberately no way back in: an attendance day
 * has one arrival and one departure, and the earlier "Check in again" made a second
 * shift look like a supported flow when derivation only ever keeps the first in and
 * the last out anyway. The server enforces the same rule, because a client-side
 * state machine is a convenience, not a control.
 */

export type PunchState =
  | { kind: "not_started" }
  | { kind: "live"; firstIn: Date; workedMinutes: number }
  | {
      kind: "checked_out";
      firstIn: Date;
      lastOut: Date;
      workedMinutes: number;
      dayStatus: DayStatus;
    }
  | { kind: "leave"; approvedBy: string }
  | { kind: "weekend" | "holiday"; label: string }
  | { kind: "cooldown"; next: "in" | "out"; secondsLeft: number }
  | { kind: "success"; just: "in" | "out"; at: Date };

export interface ButtonSpec {
  label: string;
  /** Background token. Never a hex — §1 forbids a literal in a component. */
  bg: "checkin" | "checkout" | "raised";
  /** Text token, paired with the background so contrast is decided here, once. */
  fg: "white" | "ink";
  /** §3.3: the punch button is >= 64px. §3.4: state 3 is deliberately shorter. */
  height: 64 | 48;
  /** §3.5: check-out confirms, check-in does not. Asymmetric on purpose. */
  confirm: boolean;
  action: "in" | "out";
}

export const BUTTON: Record<"not_started" | "live", ButtonSpec> = {
  not_started: {
    label: "CHECK IN",
    bg: "checkin",
    fg: "white",
    height: 64,
    confirm: false,
    action: "in",
  },
  live: {
    label: "CHECK OUT",
    bg: "checkout",
    fg: "white",
    height: 64,
    confirm: true,
    action: "out",
  },
};

/**
 * §3.5 guard 2 — sixty seconds between opposite punches.
 *
 * Nobody legitimately works a forty-second shift. The window exists because a user on
 * a slow connection taps CHECK IN, sees nothing happen, taps again, and the button has
 * become CHECK OUT — their recorded day is three seconds long.
 */
export const OPPOSITE_PUNCH_COOLDOWN_SECONDS = 60;

/** §3.5 guard 1 — the success state holds the button so a second tap has nowhere to land. */
export const SUCCESS_HOLD_MS = 5_000;

/**
 * Which button, if any, a state offers.
 *
 * `leave` returns null: there is nothing to punch. `weekend` and `holiday` DO return a
 * button — someone working a Sunday must be able to record it — and the punch is
 * written flagged so the owner sees the context rather than the day being lost.
 */
export function buttonFor(state: PunchState): ButtonSpec | null {
  switch (state.kind) {
    case "not_started":
    case "weekend":
    case "holiday":
      return BUTTON.not_started;
    case "live":
      return BUTTON.live;
    case "checked_out":
      // The day is done. One check-in, one check-out — see the header note.
      return null;
    case "cooldown":
      // Same footprint as the state it replaces, so the button does not resize when
      // the countdown ends (§9: it must not move, resize or reposition).
      return {
        label: `Check ${state.next === "in" ? "in" : "out"} in ${formatCountdown(state.secondsLeft)}`,
        bg: "raised",
        fg: "ink",
        height: 64,
        confirm: false,
        action: state.next,
      };
    case "success":
      return null;
    case "leave":
      return null;
  }
}

/**
 * Which of the two buttons is tappable right now, if either.
 *
 * The single source of truth for the pair: the component asks once and both buttons
 * derive from the answer, so there is no arrangement of props that can light up both.
 * Everything that is not an offer of an action — the success hold, the cooldown, leave,
 * and a finished day — returns null and leaves BOTH inert.
 */
export function enabledAction(state: PunchState): "in" | "out" | null {
  const spec = buttonFor(state);
  // `cooldown` is the one state that returns a spec without offering the action: its
  // spec exists to keep the slot the same size while the countdown runs.
  if (!spec || state.kind === "cooldown") return null;
  return spec.action;
}

/** 'HH:MM' as minutes since local midnight. Returns null for anything else. */
function minutesOfDay(hhmm: string): number | null {
  const parts = /^(\d{1,2}):(\d{2})/.exec(hhmm);
  if (!parts) return null;
  return Number(parts[1]) * 60 + Number(parts[2]);
}

/**
 * Is checking in RIGHT NOW a late arrival?
 *
 * The same comparison `deriveDayStatus` makes on the server — arrival against
 * `half_day_after` — done here so the app can ask for a reason BEFORE the punch rather
 * than refusing one after it. Both sides read the same cutoff from the same rules, and
 * both judge the same instant, because the punch carries the time the device stamped.
 *
 * IN THE COMPANY'S ZONE, never the browser's. A phone travelling, or one with the wrong
 * region set, must not decide whether somebody's morning was late.
 *
 * FALSE WHEN THE RULES HAVE NOT ARRIVED, which is a deliberate choice about who is the
 * authority here. Guessing "late" would put a box in front of somebody who is on time;
 * guessing "not late" costs a round trip in the rare case — the server refuses the
 * punch with LATE_REASON_REQUIRED and the card opens the box then. Being wrong in the
 * recoverable direction is the whole of it.
 */
export function isLateArrival(
  now: Date,
  halfDayAfter: string | null | undefined,
  timezone: string | null | undefined,
): boolean {
  if (!halfDayAfter || !timezone) return false;

  const cutoff = minutesOfDay(halfDayAfter);
  const arrived = minutesOfDay(timeInZone(now.toISOString(), timezone));
  if (cutoff === null || arrived === null) return false;

  return arrived > cutoff;
}

/** 0:47 — never a bare number, which reads as a count rather than a duration. */
export function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

/**
 * Derives the state from what the server said, plus local timing.
 *
 * `lastPunchAt` and `justPunched` are LOCAL: the cooldown and the success hold protect
 * against a double tap in the seconds before any response arrives, so they cannot wait
 * on the server to tell them about it.
 */
export function derivePunchState(input: {
  dayStatus: DayStatus | null;
  liveStatus: "not_started" | "live" | "checked_out" | "leave" | null;
  firstIn: Date | null;
  lastOut: Date | null;
  workedMinutes: number;
  approvedBy?: string | null;
  holidayName?: string | null;
  /** The last punch this device made, whatever the server has caught up to. */
  lastPunchAt?: Date | null;
  justPunched?: { direction: "in" | "out"; at: Date } | null;
  now: Date;
}): PunchState {
  const {
    dayStatus,
    liveStatus,
    firstIn,
    lastOut,
    workedMinutes,
    holidayName,
    lastPunchAt,
    justPunched,
    now,
  } = input;

  // §3.5 guard 1 — the success state wins over everything for five seconds.
  if (
    justPunched &&
    now.getTime() - justPunched.at.getTime() < SUCCESS_HOLD_MS
  ) {
    return { kind: "success", just: justPunched.direction, at: justPunched.at };
  }

  if (liveStatus === "leave" || dayStatus === "leave") {
    return { kind: "leave", approvedBy: input.approvedBy ?? "your employer" };
  }

  // §3.5 guard 2 — checked after the terminal states, before offering a button.
  if (lastPunchAt) {
    const elapsed = (now.getTime() - lastPunchAt.getTime()) / 1000;
    if (elapsed < OPPOSITE_PUNCH_COOLDOWN_SECONDS) {
      return {
        kind: "cooldown",
        next: liveStatus === "live" ? "out" : "in",
        secondsLeft: OPPOSITE_PUNCH_COOLDOWN_SECONDS - elapsed,
      };
    }
  }

  if (liveStatus === "live" && firstIn) {
    return { kind: "live", firstIn, workedMinutes };
  }

  if (liveStatus === "checked_out" && firstIn && lastOut) {
    return {
      kind: "checked_out",
      firstIn,
      lastOut,
      workedMinutes,
      dayStatus: dayStatus ?? "present",
    };
  }

  // Context states come LAST among the non-punching ones: a person who has already
  // punched on a Sunday should see their day, not the word "Weekend".
  if (dayStatus === "holiday")
    return { kind: "holiday", label: holidayName ?? "Holiday" };
  if (dayStatus === "weekend") return { kind: "weekend", label: "Week off" };

  return { kind: "not_started" };
}

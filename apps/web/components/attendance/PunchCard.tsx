"use client";

import { useEffect, useRef, useState } from "react";
import { StatusChip } from "../ui/primitives";
import {
  derivePunchState,
  enabledAction,
  formatCountdown,
  isLateArrival,
  OPPOSITE_PUNCH_COOLDOWN_SECONDS,
  type PunchState,
} from "./punchState";
import { CheckOutConfirmSheet } from "./CheckOutConfirmSheet";
import { LateReasonSheet } from "./LateReasonSheet";
import { PunchActions } from "./PunchActions";
import { useAlert } from "../ui/AlertDialog";
import { ApiError } from "../../lib/api";

/**
 * DESIGN_PROMPT.md §3.4 — the PunchCard.
 *
 * The pair — Check In and Check Out, always both drawn, with at most one enabled. All
 * seven of §3.4's states render through the same slot, and the slot is a fixed height
 * whichever state is showing, so the target under the user's thumb never moves between
 * renders (§9). Leave and the success hold fill the same box rather than collapsing
 * it, so the card below never jumps.
 *
 * Which button is live comes from `enabledAction`, never from a prop: that is what
 * makes it impossible to render a screen where both can be pressed.
 */

// 12-hour with AM/PM, matching every other clock the product prints. Fixed to en-US
// rather than the device locale: the card sits beside times rendered by formatTime,
// and two formats on one screen is how "18:00" gets read as six in the morning.
//
// IN THE COMPANY'S ZONE when the card knows it. Every other clock on these screens is
// rendered in the company's timezone; this one was rendered in the device's, so a phone
// set to another country showed a check-in time here that disagreed with the attendance
// table one tap away. One formatter per zone, built once.
const CLOCKS = new Map<string, Intl.DateTimeFormat>();

function clockFor(zone: string | null | undefined): Intl.DateTimeFormat {
  const key = zone ?? "";
  let clock = CLOCKS.get(key);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
      ...(zone ? { timeZone: zone } : {}),
    });
    CLOCKS.set(key, clock);
  }
  return clock;
}

function hhmm(d: Date, zone?: string | null): string {
  return clockFor(zone).format(d);
}

function duration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/**
 * §9 — a control is never inert without a visible reason.
 *
 * Returns the sentence to print under the pair when NEITHER button can be pressed.
 * The cooldown is excluded: it prints its own line with a live countdown.
 */
function disabledReason(state: PunchState): string | undefined {
  if (state.kind === "checked_out") {
    return "Your day is recorded. Attendance is one check in and one check out per day, so there is nothing more to press today.";
  }
  return undefined;
}

export interface PunchCardProps {
  dayStatus: Parameters<typeof derivePunchState>[0]["dayStatus"];
  liveStatus: Parameters<typeof derivePunchState>[0]["liveStatus"];
  firstIn: Date | null;
  lastOut: Date | null;
  workedMinutes: number;
  approvedBy?: string | null;
  holidayName?: string | null;
  /**
   * Resolves when the punch is accepted (or queued offline). Rejects to surface an error.
   *
   * `lateReason` is present only on a check-in the card decided was late — it is the
   * sentence the person typed into the sheet, and the server refuses the punch without
   * one.
   */
  onPunch: (direction: "in" | "out", lateReason?: string) => Promise<void>;
  /**
   * The company's half-day cutoff ('HH:MM') and zone, from /me/rules or /owner/rules.
   *
   * Absent while the rules are still in flight, which is why `isLateArrival` treats
   * that as "not late" and lets the server be the backstop — see the note there.
   */
  halfDayAfter?: string | null;
  timezone?: string | null;
  /**
   * What is already recorded for today, so a second attempt after a failed punch opens
   * holding it rather than empty.
   */
  lateReason?: string | null;
  /** Injected by /preview so a state can be pinned without faking a clock. */
  forcedState?: PunchState;
  /** Shown under the button when the device has queued punches it has not drained. */
  pendingCount?: number;
  /**
   * THE DAY THE OPEN SHIFT STARTED ON, when it is not today.
   *
   * Only ever set for a shift that ran past midnight, and its whole job is to answer the
   * question somebody looking at this card at 00:40 would otherwise ask: "Working since
   * 21:00" reads as tonight, and tonight has barely begun. With the day named it reads as
   * what it is — a shift that started yesterday evening and has not been closed.
   *
   * The card does not decide this. The server says which shift is open (`openShift`), and
   * whether that is today is a comparison the page has already made.
   */
  shiftStartedOn?: string | null;
}

export function PunchCard(props: PunchCardProps) {
  const { onPunch, forcedState } = props;

  const [now, setNow] = useState(() => new Date());
  const [lastPunchAt, setLastPunchAt] = useState<Date | null>(null);
  const [justPunched, setJustPunched] = useState<{
    direction: "in" | "out";
    at: Date;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /**
   * Whether the late-reason sheet is up, and what it should open holding.
   *
   * Two ways in, and both matter. The card asks when it can see the arrival is past the
   * cutoff; the SERVER asks when the card could not — a page left open across a rules
   * change, or one whose rules never arrived — by refusing the punch with
   * LATE_REASON_REQUIRED, which reopens this with the punch still to be made.
   */
  const [explaining, setExplaining] = useState<{ text: string } | null>(null);
  /**
   * The last reason typed on this device, kept until a punch actually lands.
   *
   * A late check-in is refused for reasons that have nothing to do with the reason: the
   * geofence rejects a vague fix, the face check fails, the connection drops. The sheet
   * has closed by then — it has to, or it covers the camera — so without this the words
   * go with it, and somebody standing outside a door with a bad GPS signal retypes the
   * same sentence on every attempt until they give up and ask a colleague to punch for
   * them. Held in the card rather than in the sheet because the sheet is unmounted while
   * the punch runs.
   */
  const [draftReason, setDraftReason] = useState("");
  const alert = useAlert();

  /**
   * A ref, not state, because the guard has to hold WITHIN a single tick: two taps
   * dispatched in the same frame both read the old value of a state variable, and the
   * second one goes through. This is the §9 check "two quick taps cannot produce two
   * opposite punches".
   */
  const inFlight = useRef(false);

  const state =
    forcedState ??
    derivePunchState({
      dayStatus: props.dayStatus,
      liveStatus: props.liveStatus,
      firstIn: props.firstIn,
      lastOut: props.lastOut,
      workedMinutes: props.workedMinutes,
      approvedBy: props.approvedBy ?? null,
      holidayName: props.holidayName ?? null,
      lastPunchAt,
      justPunched,
      now,
    });

  /**
   * One second, because the live timer and the cooldown are both counted in seconds.
   * It only ever re-renders text inside a `.tnum` span, so nothing reflows.
   *
   * ONLY IN THE THREE STATES THAT COUNT. It used to run unconditionally, which meant a
   * card sitting on "Not started" — the state it is in every morning before anybody
   * arrives, and the one left on screen all day after check-out — re-rendered itself
   * and both buttons sixty times a minute to recompute a timestamp nothing displayed.
   * On the cheap Android handsets this runs on, that is the page's entire idle cost.
   *
   * Safe to stop, because `now` is read for exactly three things (see punchState): the
   * five-second success hold, the sixty-second cooldown, and the elapsed counter while
   * live. Every other state is entered by a server refresh or a date change, not by the
   * clock ticking — so none of them needs a tick to LEAVE, which is the way a gate like
   * this normally strands somebody. `live` keeps ticking indefinitely, which is correct:
   * it is the one state with a number on screen that has to move.
   */
  const counting =
    state.kind === "live" || state.kind === "cooldown" || state.kind === "success";

  useEffect(() => {
    if (!counting) return;
    // Caught up BEFORE the first interval fires. While the timer was stopped `now` sat
    // wherever it was last written, so a card that becomes live again on a server
    // refresh would otherwise render one frame of "worked" computed against a clock
    // minutes behind. Cheap, and it makes the gate above invisible rather than
    // something that shows for a second.
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, [counting]);

  async function punch(direction: "in" | "out", lateReason?: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await onPunch(direction, lateReason);
      const at = new Date();
      // Both are set together: `justPunched` drives the five-second success hold, and
      // `lastPunchAt` starts the sixty-second opposite-punch cooldown that follows it.
      setJustPunched({ direction, at });
      setLastPunchAt(at);
      setExplaining(null);
      // The day now holds it, and `props.lateReason` will carry it on the next refresh.
      // Keeping the draft past this point would pre-fill tomorrow's sheet with today's
      // excuse, which is the one thing worse than an empty box.
      setDraftReason("");
    } catch (e) {
      /*
       * THE SERVER SAYS THIS ONE NEEDED A REASON AND THE CARD DID NOT KNOW.
       *
       * It happens when this page's copy of the rules is older than the company's — a
       * screen left open while the owner moved the cutoff earlier. Reported as the
       * question it actually is rather than as a failure: the sheet opens, the person
       * answers it, and the punch is retried with the answer. Showing them a red dialog
       * about a "428" for a question the app can simply ask is how a person concludes
       * attendance is broken and stops trying.
       */
      if (e instanceof ApiError && e.code === "LATE_REASON_REQUIRED") {
        setExplaining({ text: lateReason ?? draftReason ?? props.lateReason ?? "" });
        return;
      }

      /*
       * A FAILED PUNCH IS THE FAILURE THAT MATTERS MOST IN THIS PRODUCT, so it
       * interrupts rather than appearing as a line under the button.
       *
       * Somebody who does not notice their punch failed believes they are checked in
       * for the rest of the day, and finds out at payroll. The retry re-runs the same
       * punch — WITH THE REASON THEY ALREADY TYPED, because "try again" that also makes
       * them re-explain their morning is how one missed punch becomes no punch at all.
       */
      alert.showError(e, { onRetry: () => void punch(direction, lateReason) });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function onAction(direction: "in" | "out") {
    // The pair can only ever hand back the enabled direction, but the guard is cheap
    // and keeps this correct if a caller ever drives it directly.
    if (enabledAction(state) !== direction) return;
    // §3.5 — check-out confirms, check-in does not. Asymmetric on purpose: an
    // accidental check-in costs nothing, an accidental check-out ends the day.
    if (direction === "out") {
      setConfirming(true);
      return;
    }

    /*
     * A LATE CHECK-IN ASKS WHY FIRST — the one exception to "check-in does not
     * confirm", and it is not really an exception: the sheet is not asking whether they
     * meant to press it, it is collecting something only they can supply and the server
     * will refuse the punch without.
     *
     * Judged at the moment of the tap against a fresh clock, not against the card's
     * `now`, which only ticks in three states and would be minutes stale on the
     * "Not started" card somebody arrives to at 09:40.
     */
    if (isLateArrival(new Date(), props.halfDayAfter, props.timezone)) {
      // The draft first: after a refused attempt it is what they last wrote, and what
      // the server has on file is by definition older than that.
      setExplaining({ text: draftReason || (props.lateReason ?? "") });
      return;
    }

    void punch("in");
  }

  const active = enabledAction(state);

  return (
    <section className="rounded-card border border-line/60 bg-surface p-5 shadow-card lg:shadow-none">
      <Header state={state} now={now} {...props} />

      {/* The action slot. Both buttons in every punchable state, so nothing moves. */}
      <div className="mt-5">
        {state.kind === "success" ? (
          <div className="flex h-28 items-center">
            <SuccessButton just={state.just} at={state.at} timezone={props.timezone} />
          </div>
        ) : state.kind === "leave" ? (
          // No punch at all — there is nothing to record — and the slot keeps its
          // height so the card does not resize when leave is approved mid-day.
          <p className="flex h-28 items-center justify-center rounded-card border border-line bg-raised px-4 text-center text-body text-ink2">
            No punch needed today
          </p>
        ) : (
          <PunchActions
            enabled={active}
            busy={busy}
            onPunch={onAction}
            disabledReason={disabledReason(state)}
          />
        )}
      </div>

      {/*
       * §4.6 / §9 — a disabled button never renders without a visible reason. The
       * cooldown is the only state that disables the punch mid-day, so it says why and
       * counts down rather than leaving two dead buttons unexplained.
       */}
      {state.kind === "cooldown" && (
        <p className="mt-2 text-label text-ink3">
          Just recorded a punch. You can check {state.next} in{" "}
          <span className="tnum font-medium text-ink2">
            {formatCountdown(state.secondsLeft)}
          </span>{" "}
          — this stops a double tap from ending your day by mistake.
        </p>
      )}

      {props.pendingCount ? (
        <p className="mt-2 flex items-center gap-2 text-label text-ink3">
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 rounded-pill bg-warn animate-[pulse-dot_1.6s_ease-in-out_infinite] motion-reduce:animate-none"
          />
          {props.pendingCount} punch{props.pendingCount === 1 ? "" : "es"} saved
          on this device, syncing when you are back online.
        </p>
      ) : null}

      {/* A failed punch is reported by the alert dialog, not by a line under the
          button that somebody hurrying out of the door will not read. */}

      {/*
       * The check-in that has not happened yet. Cancelling records NOTHING — which is
       * the honest outcome, and why the card behind it still reads "Not started" rather
       * than moving to a success state the punch never reached.
       */}
      <LateReasonSheet
        open={explaining !== null}
        mode="check-in"
        halfDayAfter={props.halfDayAfter}
        initial={explaining?.text ?? ""}
        onCancel={() => setExplaining(null)}
        /*
         * CLOSED BEFORE THE PUNCH RUNS, exactly as the check-out sheet is, and here it
         * is load-bearing rather than tidy: in face mode the next thing to happen is
         * the camera, and the scanner renders in the page while this sheet is portalled
         * to <body>. Same z-index, later in the document — so a sheet left open would
         * sit on top of the camera the person is being asked to look into.
         *
         * Their words are not lost with it. A refusal reopens this holding what they
         * typed, and the error dialog's Retry re-punches with it.
         */
        onSubmit={(reason) => {
          setDraftReason(reason);
          setExplaining(null);
          void punch("in", reason);
        }}
      />

      <CheckOutConfirmSheet
        open={confirming}
        workedMinutes={
          state.kind === "live"
            ? Math.floor((now.getTime() - state.firstIn.getTime()) / 60000)
            : props.workedMinutes
        }
        firstIn={state.kind === "live" ? state.firstIn : props.firstIn}
        timezone={props.timezone}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          void punch("out");
        }}
      />
    </section>
  );
}

/** The upper half of the card: what today is, and where the day has got to. */
function Header({
  state,
  now,
  holidayName,
  shiftStartedOn,
  timezone,
}: { state: PunchState; now: Date } & Pick<
  PunchCardProps,
  "holidayName" | "shiftStartedOn" | "timezone"
>) {
  switch (state.kind) {
    case "not_started":
      return (
        <Block
          eyebrow="Today"
          headline="Not started"
          detail="Your day begins when you check in."
        />
      );

    case "live": {
      const elapsed = Math.floor(
        (now.getTime() - state.firstIn.getTime()) / 60000,
      );
      return (
        <Block
          /*
           * "Working since yesterday, 21:00" — the day is named only when it is not
           * today, so an ordinary shift keeps the two words it has always had and the
           * long one appears exactly when it is load-bearing.
           */
          eyebrow={shiftStartedOn ? `Working since ${shiftStartedOn}` : "Working since"}
          headline={hhmm(state.firstIn, timezone)}
          detail={
            <span className="inline-flex items-center gap-2">
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-pill bg-present-soft animate-[pulse-dot_1.6s_ease-in-out_infinite] motion-reduce:animate-none"
              />
              <span className="tnum">{duration(elapsed)}</span> worked
            </span>
          }
        />
      );
    }

    case "checked_out":
      return (
        <div>
          <div className="flex items-start justify-between gap-4">
            <Block
              eyebrow="Day complete"
              headline={
                <span className="tnum">{duration(state.workedMinutes)}</span>
              }
              detail={
                <span className="tnum">
                  {hhmm(state.firstIn, timezone)} → {hhmm(state.lastOut, timezone)}
                </span>
              }
            />
            <StatusChip status={state.dayStatus} />
          </div>
        </div>
      );

    case "leave":
      return (
        <div className="flex items-start justify-between gap-4">
          <Block
            eyebrow="Today"
            headline="On approved leave"
            detail={`Approved by ${state.approvedBy}.`}
          />
          <StatusChip status="leave" />
        </div>
      );

    case "weekend":
    case "holiday":
      return (
        <div className="flex items-start justify-between gap-4">
          <Block
            eyebrow="Today"
            headline={
              state.kind === "holiday"
                ? (holidayName ?? state.label)
                : state.label
            }
            // The button is still offered — someone working a Sunday must be able to
            // record it — so the copy explains what happens if they do.
            detail="Not a working day. Punching still records, and your employer will see the context."
          />
          <StatusChip
            status={state.kind === "holiday" ? "holiday" : "weekend"}
          />
        </div>
      );

    case "cooldown":
      return (
        <Block eyebrow="Today" headline="Recorded" detail="Give it a moment." />
      );

    case "success":
      return (
        <Block
          eyebrow={state.just === "in" ? "Checked in" : "Checked out"}
          headline={<span className="tnum">{hhmm(state.at, timezone)}</span>}
          detail="Saved."
        />
      );
  }
}

function Block({
  eyebrow,
  headline,
  detail,
}: {
  eyebrow: string;
  headline: React.ReactNode;
  detail: React.ReactNode;
}) {
  return (
    <div>
      <p className="text-label uppercase tracking-[0.04em] text-ink3">
        {eyebrow}
      </p>
      <p className="mt-1 text-display text-ink">{headline}</p>
      <p className="mt-1 text-body text-ink2">{detail}</p>
    </div>
  );
}

/**
 * §3.4 state 7 — the success hold.
 *
 * Not a disabled punch button: the point is that for five seconds there is NOTHING to
 * tap, so a second tap has nowhere to land. Same 64px footprint, so the slot is stable.
 */
function SuccessButton({
  just,
  at,
  timezone,
}: {
  just: "in" | "out";
  at: Date;
  timezone?: string | null | undefined;
}) {
  return (
    <div
      role="status"
      // Same radius as the pair it replaces, so the slot does not change shape when
      // the punch lands.
      className={`relative flex h-full w-full items-center justify-center overflow-hidden rounded-card text-h1 font-semibold text-white ${
        just === "in" ? "bg-checkin" : "bg-checkout"
      }`}
    >
      <span
        aria-hidden="true"
        className="absolute inset-0 bg-surface animate-[punch-wash_600ms_ease-out_forwards] motion-reduce:animate-none motion-reduce:opacity-0"
      />
      <span className="relative">
        ✓ Checked {just} at <span className="tnum">{hhmm(at, timezone)}</span>
      </span>
    </div>
  );
}

export { OPPOSITE_PUNCH_COOLDOWN_SECONDS };

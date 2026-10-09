"use client";

import { useEffect, useState } from "react";
import { RAIL_ICON, RAIL_ROW } from "./railRow";
import { disablePush, enablePush, pushState, type PushState } from "../../lib/push";
import { useOptionalPermission } from "../ui/PermissionDialog";

/**
 * The switch that decides whether this phone buzzes.
 *
 * WHY IT IS A SETTING AND NOT A PROMPT ON LOAD. `Notification.requestPermission()` is, in
 * practice, a once-per-origin question: dismiss it and Chrome will not show it again, and
 * undoing that means finding a page in browser settings that most people have never
 * opened. So the cost of asking at the wrong moment is not a lost prompt — it is the
 * feature being permanently unavailable to that person. Sitting under Settings means the
 * only people who ever see the browser's dialog are the ones who just asked for it.
 *
 * PER DEVICE, NOT PER ACCOUNT, and the wording says so. A subscription belongs to the
 * browser rather than the session — the same person turning this on at home has not
 * turned it on for the tablet by the door, and a label reading "Notifications" alone
 * would promise otherwise.
 *
 * FIVE STATES, ALL OF WHICH SAY WHAT TO DO NEXT. The three that are not a plain on/off
 * are the ones that would otherwise produce a switch that silently does nothing:
 *
 *   unsupported  an iOS tab, or Firefox with push disabled. iOS is the case that matters:
 *                Apple delivers push only to a web app added to the Home Screen, so the
 *                honest answer is "install it first", not a greyed-out switch.
 *   unavailable  this deployment has no VAPID keypair. Nothing the person can do, so the
 *                row is not rendered at all rather than teasing a control that cannot work.
 *   blocked      permission was refused. A switch here would be a lie — the browser will
 *                not ask again — so it becomes a BUTTON that opens the recovery dialog:
 *                the sentence pointing vaguely at the address bar was true and useless,
 *                because the route to that setting is different on every device in the
 *                building. See components/ui/PermissionDialog.
 */
export function NotificationToggle({ sheet = false }: { sheet?: boolean }) {
  /*
   * `null` until the first check resolves, and rendered as nothing.
   *
   * Both facts this depends on — `Notification.permission` and whether a subscription
   * exists — are browser-only and asynchronous, so any state guessed during render would
   * be a hydration mismatch on the server pass. The row appearing a frame late is
   * invisible inside a sheet somebody has just opened.
   */
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  /** Optional: this row is rendered inside both console shells, but not only there. */
  const permission = useOptionalPermission();

  useEffect(() => {
    let cancelled = false;
    void pushState().then((next) => {
      if (!cancelled) setState(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = async () => {
    setBusy(true);
    try {
      setState(state === "on" ? await disablePush() : await enablePush());
    } catch {
      /*
       * Re-read rather than assumed. A failure here can leave the browser and the server
       * disagreeing — permission granted but the registration POST refused, say — and
       * guessing "off" would show a switch that does not match what the device will
       * actually do.
       */
      setState(await pushState().catch(() => null));
    }
    setBusy(false);
  };

  /**
   * The way back from a refusal.
   *
   * `enablePush` cannot do this on its own: `requestPermission()` on a blocked origin
   * resolves 'denied' without showing anything, so the switch would flicker and stay off.
   * The dialog asks again where asking still works, names the setting otherwise, and
   * resolves true once permission is actually granted — at which point this can go
   * straight on and subscribe, with no second tap.
   */
  const unblock = async () => {
    if (!permission) return;
    if (!(await permission.reask("notifications"))) return;
    setBusy(true);
    setState(await enablePush().catch(() => pushState().catch(() => null)));
    setBusy(false);
  };

  // Nothing to offer and nothing to explain: this deployment cannot send at all.
  if (state === null || state === "unavailable") return null;

  const on = state === "on";
  const actionable = state === "on" || state === "off";

  const hint =
    state === "unsupported"
      ? // Named without naming a platform: the same sentence is true for an iPhone in a
        // Safari tab and for a browser that has push switched off, and it points at the
        // one action that fixes the common case.
        "Install the app to your home screen to get notifications here."
      : state === "blocked"
        ? permission
          ? // The steps are in the dialog the button opens, written for this device. Saying
            // them here as well would be two sets of instructions to keep in step.
            "Notifications are blocked for this app. Tap Fix to allow them again."
          : "Notifications are blocked for this site. Allow them in your browser settings, then come back."
        : on
          ? "Requests and decisions arrive on this device, even when the app is closed."
          : "Get told about requests and decisions without opening the app.";

  return (
    <div className={sheet ? "py-2" : `${RAIL_ROW} !mx-2 flex-col !items-stretch gap-2`}>
      <div className="flex items-center gap-3">
        <span className={sheet ? undefined : RAIL_ICON}>
          {/* A bell. Drawn rather than a glyph, for the reason given on the key in
              ChangePasswordButton: a text symbol is at the mercy of whatever font has
              it, and cannot take the icon colour. */}
          <svg
            viewBox="0 0 20 20"
            className="h-5 w-5 shrink-0 text-ink3"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M6 8a4 4 0 0 1 8 0c0 3 .8 4.3 1.5 5h-11C5.2 12.3 6 11 6 8Z" />
            <path d="M8.5 15.5a1.6 1.6 0 0 0 3 0" />
          </svg>
        </span>
        <span className="min-w-0 flex-1 text-body text-ink2">Notifications</span>

        {/*
         * A SWITCH, unlike Appearance's three segments — this genuinely has two states.
         * `role="switch"` rather than a checkbox so a screen reader says "on"/"off"
         * instead of "checked", which is what the control means.
         */}
        {actionable && (
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label="Notifications on this device"
            disabled={busy}
            onClick={() => void toggle()}
            /*
             * The rim stays `border-line` in both states rather than following the fill.
             * `--brand` deliberately keeps its light-theme channels in dark mode (see the
             * note in globals.css), so a border that tracked it would be the one hairline
             * on the sheet that does not match its neighbours after dark.
             */
            /*
             * THE HOVER IS A HALO, not a change of fill. The fill is the switch's STATE
             * — blue is on, pale is off — so lightening or darkening it under the
             * pointer would be the control briefly claiming the other answer. A ring
             * outside it says "this one" and leaves what it says about itself alone.
             * `enabled:` so a switch that is mid-request does not light up as pressable.
             */
            className={`relative h-6 w-11 shrink-0 rounded-pill border border-line transition duration-micro enabled:hover:border-brand-sub enabled:hover:ring-4 enabled:hover:ring-brand-sub/30 disabled:opacity-60 ${
              on ? "bg-brand" : "bg-raised"
            }`}
          >
            <span
              className={`absolute top-0.5 h-4 w-4 rounded-pill bg-surface shadow transition-[left] duration-micro ${
                on ? "left-[22px]" : "left-0.5"
              }`}
              aria-hidden="true"
            />
          </button>
        )}

        {/*
         * A BUTTON WHERE THE SWITCH CANNOT GO.
         *
         * A switch here would be a lie — flipping it does nothing, because the browser will
         * not ask a blocked origin again. This is the one control that CAN change the
         * outcome, so it takes the switch's place rather than sitting beside a dead one.
         */}
        {state === "blocked" && permission && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void unblock()}
            className="btn btn-secondary btn-sm shrink-0"
          >
            Fix
          </button>
        )}
      </div>

      {/*
       * `role="status"` because this line CHANGES as a consequence of the switch beside
       * it — "blocked" after a refusal is the outcome of the tap, and a screen reader
       * that only announced the switch flipping would report success for a refusal.
       */}
      <p role="status" className="text-label text-ink3">
        {busy ? "Just a moment…" : hint}
      </p>
    </div>
  );
}

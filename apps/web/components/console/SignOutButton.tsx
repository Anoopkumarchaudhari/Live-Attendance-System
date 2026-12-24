"use client";

import { useState } from "react";
import type { Route } from "next";
import { apiFetch } from "../../lib/api";
import { forgetSessionHint, setAccessToken } from "../../lib/useApi";
import { forgetPushOnSignOut } from "../../lib/push";
import { forgetAll as forgetLastKnown } from "../../lib/lastKnown";
import { forgetConsoleHome } from "../../lib/consoleHome";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { RAIL_ICON, RAIL_ROW } from "./railRow";

/**
 * Sign out.
 *
 * THREE THINGS HAVE TO HAPPEN, and the order matters:
 *
 *   1. The server revokes the refresh session by jti, so the cookie cannot be replayed
 *      even if a copy of it was taken. A client-only logout leaves a working session
 *      on the server for its full lifetime.
 *   2. The in-memory access token is dropped, so nothing already on screen can keep
 *      calling the API with it.
 *   3. A FULL page load, not a client-side route change. Every console page holds
 *      fetched data in React state — a soft navigation would leave the previous user's
 *      dashboard rendered behind the login screen, and back would show it again.
 *
 * The redirect happens even if the request fails. A person who has decided to leave
 * must always be able to; a network error is not a reason to keep them signed in on a
 * shared device.
 *
 * Which is exactly why the session hint is dropped HERE rather than trusted to the
 * server's Set-Cookie: on the failure path there is no response to carry one, and a hint
 * left behind would have `middleware.ts` bounce this person off the landing page and back
 * into a console they just left.
 */
export function SignOutButton({
  /**
   * WHERE THIS LANDS. The sign-in form for the console being left — never `/`.
   *
   * It defaulted to the landing page, and all four call sites took the default. That put
   * a marketing pitch in front of somebody whose actual next step is handing the handset
   * to the next person on shift, and left staff who are not confident with phones
   * believing the app had lost them: they get a "Create an account" button where they
   * expected a password box, and have to find Sign in → Staff before they can type
   * anything. The role is known at every call site; the default was only ever a way of
   * not deciding.
   *
   * NO `?signin=1` NEEDED. `forgetSessionHint()` runs below before the navigation, so
   * `middleware.ts` has nothing left to bounce this on. (The offline screen DOES need the
   * bypass, because there the hint deliberately survives — see ShellOffline.)
   */
  loginHref,
  /**
   * Overrides the colour only.
   *
   * FILLED RED, WHERE IT STANDS ALONE. This was a ghost pill in red text for a long
   * time, on the argument that a filled chip made the least-used control the loudest
   * thing on screen — which was true while it sat in the header, inches from the
   * person's own name. In the More sheet's footer and the phone band it is not: nothing
   * competes with it there, and being findable at a glance on a shared device is the
   * case that actually matters.
   *
   * The sidebar rail turned out to be the header case all over again — see `row` below,
   * which is where that argument is answered rather than by changing this default.
   *
   * The other half of that old objection — that red implies signing out destroys
   * something — is answered by the confirmation below rather than by muting the button.
   *
   * `--leave` on a filled shape carries its own white label, so unlike the old
   * `text-leave` ghost this needs no separate variant to survive the phone's brand band.
   */
  tone = "btn-danger",
  /**
   * Icon only, for the collapsed sidebar rail. 68px cannot hold the words, so the
   * glyph carries it on screen and the label moves into `title` and an sr-only span —
   * the same trade the nav items make when the rail collapses.
   */
  compact = false,
  /**
   * The expanded rail foot: a row in the rail's list, in red INK on a red hover rather
   * than a filled red pill.
   *
   * THIS NARROWS THE `tone` DECISION ABOVE RATHER THAN REVERSING IT. Filled is still
   * right in the More sheet and the phone band, where this button stands alone in a
   * footer with nothing around it to be consistent with. In the rail it does not stand
   * alone — it is the last of three rows under a nav list of nine more, and a saturated
   * pill among them was the loudest element in the entire sidebar while being its
   * least-used control.
   *
   * "Findable at a glance on a shared device" is what the fill was for, and red ink and
   * a door glyph at the foot of the rail still deliver it: this is the only coloured
   * thing in the block. What it stops doing is shouting.
   */
  row = false,
}: {
  loginHref: Route;
  /** A `.btn` variant class, not free-form colours. */
  tone?: string;
  compact?: boolean;
  row?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  /** True while the confirmation is up. Nothing has been revoked yet at this point. */
  const [asking, setAsking] = useState(false);
  const label = busy ? "Signing out…" : "Sign out";

  return (
    <>
      <button
        type="button"
        disabled={busy}
        title={compact ? label : undefined}
        aria-haspopup="dialog"
        aria-expanded={asking}
        // Opens the question. The three steps below do not run until it is answered.
        onClick={() => setAsking(true)}
        // 44px tap target either way — `btn-icon` is a square of the same minimum, so
        // collapsing to a glyph does not shrink the thing you have to hit.
        className={
          compact
            ? `btn btn-icon shrink-0 ${tone}`
            : row
              ? `${RAIL_ROW} text-absent hover:bg-absent-soft/10`
              : `btn btn-sm shrink-0 font-mono uppercase tracking-[0.08em] ${tone}`
        }
      >
        {/*
         * The door travels with the row and the collapsed rail; the filled pill keeps
         * its bare label, which is what it has always been in the sheet and the band.
         */}
        {compact || row ? (
          <>
            {/* A door with an arrow leaving it — the one logout glyph that is not also
                a power symbol, which on a shared device reads as "turn the tablet
                off". */}
            <span className={row ? RAIL_ICON : undefined}>
              <svg
                viewBox="0 0 20 20"
                className="h-5 w-5"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.6}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 6V4.5A1.5 1.5 0 0 0 10.5 3h-5A1.5 1.5 0 0 0 4 4.5v11A1.5 1.5 0 0 0 5.5 17h5a1.5 1.5 0 0 0 1.5-1.5V14" />
                <path d="M9 10h8m0 0-2.5-2.5M17 10l-2.5 2.5" />
              </svg>
            </span>
            {row ? label : <span className="sr-only">{label}</span>}
          </>
        ) : (
          label
        )}
      </button>

      {/*
       * THE SECOND ASK.
       *
       * Worth the extra tap for two reasons that are specific to this app rather than
       * general caution. The control now sits at the foot of the rail, directly under
       * Profile — a miss by one row on the way to Profile used to end the session. And
       * these are shared shop-floor devices: signing out is the one action here whose
       * cost is paid by the NEXT person, who arrives to a login screen and no idea of
       * the password.
       *
       * It stays open through the request rather than closing on confirm. The button
       * behind it may be a 28px glyph in a collapsed rail, which has nowhere to show
       * "Signing out…" — so the dialog holds the progress instead.
       */}
      <ConfirmDialog
        open={asking}
        busy={busy}
        destructive
        title="Sign out?"
        message="You will need to sign in again on this device before you can punch in or out."
        confirmLabel="Sign out"
        busyLabel="Signing out…"
        cancelLabel="Stay signed in"
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          setBusy(true);
          /*
           * A FOURTH THING, AND IT HAS TO HAPPEN FIRST.
           *
           * A push subscription belongs to the BROWSER, not the session — so without
           * this, the person signing out keeps receiving their own leave decisions on a
           * handset that is now in somebody else's hands. On the shared shop-floor
           * devices this product runs on, that is the same class of leak the full page
           * reload below exists to prevent, delivered to a lock screen instead of a tab.
           *
           * Before the logout because deleting the row needs a live access token, and
           * `/auth/logout` revokes the session it would be sent with. It never throws
           * and never blocks: a person who has decided to leave must always be able to,
           * so a failure here still falls through to the three steps that matter.
           */
          void forgetPushOnSignOut()
            .then(() => apiFetch("/auth/logout", { method: "POST" }))
            .catch(() => {})
            .finally(() => {
              setAccessToken(null);
              forgetSessionHint();
              /*
               * The company's cutoff, zone and office coordinates, kept so the punch card
               * works with no network. Same shared-handset reasoning as the push
               * subscription above: left behind, they would hand the next person's
               * employer the previous company's geofence.
               *
               * The QUEUED PUNCHES are deliberately NOT cleared here. They belong to
               * whoever tapped the button, they are already addressed to that person's
               * session on the server, and deleting them would destroy attendance that
               * has not been delivered yet — see punchOutbox.
               */
              forgetLastKnown();
              /*
               * And the console this device opens into, or the next person to launch
               * the app on a bad network would be redirected past the sign-in form and
               * into the previous user's console shell.
               */
              void forgetConsoleHome();
              window.location.href = loginHref;
            });
        }}
      />
    </>
  );
}

"use client";

import { useState } from "react";
import { apiFetch } from "../../lib/api";
import { forgetSessionHint, setAccessToken } from "../../lib/useApi";
import { ConfirmDialog } from "../ui/ConfirmDialog";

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
  loginHref = "/",
  /**
   * Overrides the colour only.
   *
   * FILLED RED. This was a ghost pill in red text for a long time, on the argument that
   * a filled chip made the least-used control the loudest thing on screen — which was
   * true while it sat in the header, inches from the person's own name. It no longer
   * does: it lives at the foot of the sidebar rail on desktop and in the More sheet on
   * a phone, where nothing competes with it and being findable at a glance on a shared
   * device is the case that actually matters.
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
}: {
  loginHref?: string;
  /** A `.btn` variant class, not free-form colours. */
  tone?: string;
  compact?: boolean;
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
            : `btn btn-sm shrink-0 font-mono uppercase tracking-[0.08em] ${tone}`
        }
      >
        {compact ? (
          <>
            {/* A door with an arrow leaving it — the one logout glyph that is not also
                a power symbol, which on a shared device reads as "turn the tablet
                off". */}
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
            <span className="sr-only">{label}</span>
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
          void apiFetch("/auth/logout", { method: "POST" })
            .catch(() => {})
            .finally(() => {
              setAccessToken(null);
              forgetSessionHint();
              window.location.href = loginHref;
            });
        }}
      />
    </>
  );
}

"use client";

import { useState } from "react";
import { apiFetch } from "../../lib/api";
import { forgetSessionHint, setAccessToken } from "../../lib/useApi";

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
   * The default is a ghost pill in red, which reads correctly on the desktop header's
   * pale surface: findable at a glance on a shared device, which is the case that
   * matters, without being a filled shape competing with the page.
   *
   * ON A COLOURED BAND, PASS `btn-ghost btn-on-fill`. The phone header is a brand
   * field, where `text-leave` on the band has almost no contrast. That variant swaps in
   * a white label on a white scrim, which has plenty.
   *
   * What it should NOT be is `btn-danger`. The phone header used it to solve the same
   * contrast problem, and the cure was worse: a filled red chip made the least-used
   * control the loudest element on the screen — brighter than the person's own name
   * beside it — and implied signing out destroys something. It does not.
   */
  tone = "btn-ghost text-leave",
}: {
  loginHref?: string;
  /** A `.btn` variant class, not free-form colours. */
  tone?: string;
}) {
  const [busy, setBusy] = useState(false);

  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void apiFetch("/auth/logout", { method: "POST" })
          .catch(() => {})
          .finally(() => {
            setAccessToken(null);
            forgetSessionHint();
            window.location.href = loginHref;
          });
      }}
      // 44px tap target even though the label is small text.
      className={`btn btn-sm shrink-0 font-mono uppercase tracking-[0.08em] ${tone}`}
    >
      {busy ? "Signing out…" : "Sign out"}
    </button>
  );
}

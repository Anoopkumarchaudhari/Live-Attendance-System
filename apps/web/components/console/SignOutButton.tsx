"use client";

import { useState } from "react";
import { apiFetch } from "../../lib/api";
import { setAccessToken } from "../../lib/useApi";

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
 */
export function SignOutButton({
  loginHref = "/",
  /**
   * Overrides the colour only.
   *
   * Red, because signing out on a shared device is the one action here somebody wants
   * to find fast and never wants to hit by accident.
   *
   * The default is the ghost pill in red, which works on the desktop header's pale
   * surface. The phone header is brand blue, where a mid-tone red on mid-tone blue is
   * close to unreadable — so that caller passes the filled danger pill instead, keeping
   * the colour while getting the contrast from white text on it.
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

"use client";

import { useEffect } from "react";
import { describeError } from "../lib/errors";

/**
 * The route error boundary.
 *
 * Covers what the alert dialog cannot: an exception thrown while REACT IS RENDERING.
 * At that point the component tree is already being torn down, so there is no
 * provider left to call and no page left to show a modal over — React has replaced
 * the route with this file. The window-level handlers in AlertProvider catch async
 * failures; this catches the synchronous ones.
 *
 * Without it, Next.js shows its own generic error page in development and a blank
 * screen in production, and the user's only signal that anything happened is that
 * their work is gone.
 *
 * NOT a full-page redesign: it deliberately looks like the rest of the console, so a
 * crash reads as a screen with bad news rather than as having been thrown out of the
 * application.
 */
/**
 * Where "go back" should GO.
 *
 * It was `/`, the marketing page — which for a member of staff whose punch screen just
 * crashed reads as having been thrown out of the app. The session-hint cookie says which
 * console this browser belongs to (see middleware.ts; it grants nothing), so the way out
 * leads back into that console. A visitor with no session still goes to the front door.
 */
function homeFor(): { href: string; label: string } {
  if (typeof document !== "undefined") {
    const hint = document.cookie
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("la_session="))
      ?.slice("la_session=".length);
    if (hint === "owner") return { href: "/owner/live", label: "Back to your console" };
    if (hint === "employee") return { href: "/employee/live", label: "Back to your console" };
  }
  return { href: "/", label: "Go to the start" };
}

export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const described = describeError(error);
  const home = homeFor();

  useEffect(() => {
    // The message shown is deliberately short; the stack is what a developer needs and
    // it must not be on screen. This is the only place it is kept.
    console.error("route error boundary caught", error);
  }, [error]);

  return (
    <div className="mx-auto max-w-md px-4 pb-16 pt-[30px]">
      <div className="overflow-hidden rounded-card border border-line bg-surface">
        <div aria-hidden="true" className="h-1 w-full bg-absent" />
        <div className="p-5">
          <h1 className="font-display text-h1 font-bold uppercase tracking-wide text-brand-ink">
            {described.title}
          </h1>
          <p className="mt-2 text-body text-ink2">
            This page stopped working. Nothing you had already saved is affected.
          </p>

          {/*
           * The raw message, boxed and quiet. It is usually a developer's sentence
           * rather than a user's, but hiding it entirely leaves somebody reporting
           * "it broke" with nothing anyone can act on.
           */}
          {described.message && (
            <p className="mt-4 rounded-ctl border border-line bg-raised px-3 py-2 font-mono text-label text-ink2">
              {described.message}
            </p>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button type="button" onClick={reset} className="btn btn-primary">
              Try again
            </button>
            <a href={home.href} className="btn btn-secondary">
              {home.label}
            </a>
            {/* Next's digest is what ties this to the server log entry. */}
            {error.digest && (
              <span className="ml-auto font-mono text-label text-ink3">
                {error.digest}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

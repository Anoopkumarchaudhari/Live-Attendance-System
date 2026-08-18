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
export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const described = describeError(error);

  useEffect(() => {
    // The message shown is deliberately short; the stack is what a developer needs and
    // it must not be on screen. This is the only place it is kept.
    console.error("route error boundary caught", error);
  }, [error]);

  return (
    <div className="mx-auto max-w-md px-4 py-16">
      <div className="overflow-hidden rounded-card border border-line bg-surface">
        <div aria-hidden="true" className="h-1 w-full bg-leave" />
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
            <a href="/" className="btn btn-secondary">
              Go to the start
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

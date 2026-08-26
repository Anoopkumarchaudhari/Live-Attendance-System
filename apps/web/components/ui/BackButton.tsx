"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";

type Href = ComponentProps<typeof Link>["href"];

/**
 * A back control that degrades properly.
 *
 * It renders as a real anchor with a real `href`, so it works with JavaScript
 * disabled, is middle-clickable, and shows a destination in the status bar. When
 * JavaScript is available and there IS somewhere to go back to, the click is
 * intercepted and history.back() is used instead — that returns the user to where
 * they actually came from, and preserves their scroll position, which a plain link to
 * a fixed parent cannot.
 *
 * `history.length > 1` is the guard: on a page opened directly from a bookmark or a
 * shared link there is no history entry to return to, and calling back() would either
 * do nothing or leave the site entirely. The href handles that case.
 *
 * `onBack` overrides both, for wizards where "back" means the previous step rather
 * than the previous page.
 */
export function BackButton({
  href,
  label = "Back",
  onBack,
}: {
  /** Where to go when there is no history — and where the anchor actually points. */
  href: Href;
  label?: string | undefined;
  /**
   * Explicitly `| undefined` rather than just optional: exactOptionalPropertyTypes is
   * on, and callers pass this conditionally — `step > 1 ? handler : undefined`. The
   * prop really can be undefined, so the type says so instead of forcing every call
   * site into a conditional spread.
   */
  onBack?: (() => void) | undefined;
}) {
  const router = useRouter();

  return (
    <Link
      href={href}
      onClick={(event) => {
        if (onBack) {
          event.preventDefault();
          onBack();
          return;
        }
        if (typeof window !== "undefined" && window.history.length > 1) {
          event.preventDefault();
          router.back();
        }
      }}
      // A REAL PILL NOW, not a bare word. As a text link at the page's left edge it was
      // the only control on an auth screen with no shape of its own, which on a phone
      // meant a 12px target floating in the margin — `.btn` brings the 36px `btn-sm`
      // geometry and the focus ring with it.
      //
      // The uppercasing is still CSS, so the accessible name stays the plain word.
      className="btn btn-back btn-sm font-mono uppercase tracking-[0.14em]"
    >
      {/* Decorative: the visible word "Back" is already the accessible name, and an
          icon with its own label would make a screen reader say it twice. */}
      <svg
        viewBox="0 0 24 24"
        className="h-3.5 w-3.5"
        aria-hidden="true"
        fill="none"
      >
        <path
          d="M15 18l-6-6 6-6"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {label}
    </Link>
  );
}

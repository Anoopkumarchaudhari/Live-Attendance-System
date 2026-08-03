"use client";

import { useEffect, useRef } from "react";

/**
 * DESIGN_PROMPT.md §4 — Drawer.
 *
 * A right-hand sheet on desktop, a bottom sheet on mobile (which is where a thumb
 * reaches). Slides on transform only; the scrim is opacity.
 *
 * The dialog semantics are hand-rolled rather than using <dialog>: Safari only shipped
 * showModal() in 15.4 and a good share of the field devices this app targets are older
 * Androids running an older WebView, where a native <dialog> renders inline and the
 * page stays interactive behind it.
 */
export function Drawer({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const restoreTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;

    restoreTo.current = document.activeElement as HTMLElement | null;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panel.current) return;

      // Focus trap. Without it, Tab walks out of the sheet into the page behind and
      // the user is typing into a form they cannot see.
      const focusable = panel.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;

      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    // Move focus in, so a screen reader starts reading the sheet rather than staying
    // behind it. Deferred a frame: the panel is not laid out on the first effect pass.
    const raf = requestAnimationFrame(() => panel.current?.focus());

    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      cancelAnimationFrame(raf);
      restoreTo.current?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50">
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default bg-ink/40 opacity-0 animate-[enter-page_200ms_ease-out_forwards] motion-reduce:animate-none motion-reduce:opacity-100"
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="
          absolute inset-x-0 bottom-0 max-h-[85vh] overflow-y-auto rounded-t-card border-t border-line bg-surface shadow-lift outline-none
          sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:w-[420px] sm:rounded-none sm:rounded-l-card sm:border-l sm:border-t-0
        "
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <header className="sticky top-0 flex items-center justify-between gap-4 border-b border-line bg-surface px-5 py-4">
          <h2 className="text-h1 text-ink">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            // 44px tap target (§9) even though the glyph is 16px.
            className="btn btn-ghost btn-icon -mr-2"
          >
            <span aria-hidden="true" className="text-lg leading-none">
              ✕
            </span>
          </button>
        </header>

        <div className="px-5 py-4">{children}</div>

        {footer && (
          <footer className="sticky bottom-0 border-t border-line bg-surface px-5 py-4">
            {footer}
          </footer>
        )}
      </div>
    </div>
  );
}

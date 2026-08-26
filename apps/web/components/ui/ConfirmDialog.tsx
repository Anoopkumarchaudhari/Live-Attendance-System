"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

/**
 * A yes/no gate in front of an action worth asking about twice.
 *
 * NOT `AlertDialog`. That one REPORTS — something already happened and the person is
 * acknowledging it, which is why every path through it ends in "OK". This one ASKS,
 * and the difference is that it has a wrong answer: the whole point is that closing it
 * by accident must leave the world untouched. So cancel is the default on every exit
 * route — Escape, the scrim, and the button focus lands on.
 *
 * The dialog semantics are hand-rolled rather than using <dialog>, for the same reason
 * as Drawer and AlertDialog: older Android WebViews render a native <dialog> inline and
 * leave the page behind it interactive.
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  /** Paints the confirm button red and the top bar with it. */
  destructive = false,
  /**
   * The action is in flight. Both buttons lock rather than the dialog closing, so a
   * second click cannot fire the action twice and the person is not left looking at
   * the screen they just acted on wondering whether it took.
   */
  busy = false,
  busyLabel,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  busyLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const restoreTo = useRef<HTMLElement | null>(null);

  /*
   * Held in a ref for the same reason as Drawer's — see the long note there. Callers pass
   * an inline `onCancel`, so with it in the deps below any re-render of the parent while
   * this is open ran the cleanup and threw focus back out of the dialog.
   */
  const cancelRef = useRef(onCancel);
  useEffect(() => {
    cancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    if (!open) return;

    restoreTo.current = document.activeElement as HTMLElement | null;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        cancelRef.current();
        return;
      }
      if (e.key !== "Tab" || !panel.current) return;

      // Focus trap. Without it, Tab walks out of the dialog into the page behind and
      // the person is operating a screen they cannot see.
      const focusable = panel.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [tabindex]:not([tabindex="-1"])',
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

    /*
     * FOCUS LANDS ON CANCEL, never on the confirm button.
     *
     * This is the entire value of the dialog. Someone who hit Enter to press the
     * button that opened it still has the key down when the panel mounts; focusing
     * confirm would turn one keystroke into the action AND its confirmation, which is
     * the same as having asked nothing at all.
     *
     * Deferred a frame — the panel is not laid out on the first effect pass.
     */
    const raf = requestAnimationFrame(() => cancelButton.current?.focus());

    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      cancelAnimationFrame(raf);
      restoreTo.current?.focus();
    };
  }, [open]);

  if (!open) return null;

  /*
   * No document to portal into: the server render, and the client's first pass before
   * hydration. Both are unreachable in practice — every caller opens this from a click —
   * but createPortal throws rather than degrading, and a crashed render is a blank page.
   */
  if (typeof document === "undefined") return null;

  /**
   * PORTALLED TO THE BODY, and `z-[70]` is worth nothing without it.
   *
   * z-index only ranks siblings within a stacking context, so a dialog rendered where
   * it is USED inherits whatever trap its ancestors happen to form. Both callers sit in
   * one: on desktop `SignOutButton` lives in the rail's `sticky` column, and `position:
   * sticky` creates a stacking context — so the whole overlay was confined to that
   * column's own layer, which carries no z-index at all. Anything positioned later in
   * the document then painted straight over it.
   *
   * Which is exactly what happened. `.btn` sets `position: relative` (it has to — the
   * bloom is an absolutely positioned ::after), so the punch buttons are positioned
   * elements with `z-index: auto`, and `<main>` comes after `<nav>` in the DOM. Two
   * z-auto layers, later one wins: CHECK IN and CHECK OUT rendered on top of the
   * sign-out dialog and stayed clickable through it, on the one screen where the
   * accidental tap costs somebody their day.
   *
   * Raising the z-index could not have fixed it — inside a trapped context there is no
   * number that escapes. Portalling to the body puts the overlay in the root stacking
   * context, where 70 finally means what it says. `Drawer` already does this, for the
   * same reason.
   */
  return createPortal(
    // print:hidden for the same reason as Drawer: this is portalled to the body, so no
    // page-level print rule reaches it, and a dialog does not belong on paper.
    <div className="fixed inset-0 z-[70] flex items-end justify-center p-0 print:hidden sm:items-center sm:p-4">
      <button
        type="button"
        aria-label={cancelLabel}
        disabled={busy}
        onClick={onCancel}
        className="absolute inset-0 h-full w-full cursor-default bg-ink/50"
      />

      <div
        ref={panel}
        /*
         * alertdialog, not dialog: it tells a screen reader this interrupted the user
         * with something needing an answer, which is the difference between it being
         * read now and being read whenever they get to it.
         */
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-message"
        tabIndex={-1}
        className="relative w-full max-w-md overflow-hidden rounded-t-card border border-line bg-surface shadow-lift outline-none animate-[enter-card_200ms_cubic-bezier(0.16,1,0.3,1)] motion-reduce:animate-none sm:rounded-card"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        {/* A colour bar AND a glyph AND a word — colour is never the only channel. */}
        <div
          aria-hidden="true"
          className={`h-1 w-full ${destructive ? "bg-leave" : "bg-brand"}`}
        />

        <div className="p-5">
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-card text-lg font-bold ${
                destructive
                  ? "bg-leave-soft/18 text-leave"
                  : "bg-brand-wash text-brand-ink"
              }`}
            >
              ?
            </span>
            <div className="min-w-0 flex-1">
              <h2
                id="confirm-title"
                className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink"
              >
                {title}
              </h2>
              {/*
                `whitespace-pre-line` so a message can have paragraphs. Most are one
                sentence and are unaffected; the ones that ask about something with
                several distinct consequences — what is kept, what is lost, what cannot
                be undone — are unreadable as a single block, and collapsing their blank
                lines is how a careful explanation becomes a wall of text nobody reads
                before pressing the red button.
              */}
              <p id="confirm-message" className="mt-1 whitespace-pre-line text-body text-ink2">
                {message}
              </p>
            </div>
          </div>

          {/*
           * CANCEL FIRST IN THE DOM, so it is also first in the tab order and first
           * under a thumb reaching from the left. The confirm sits at the end of the
           * row, which is the furthest point from where the panel opens.
           */}
          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            <button
              ref={cancelButton}
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="btn btn-secondary"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onConfirm}
              className={`btn ${destructive ? "btn-danger" : "btn-primary"}`}
            >
              {busy ? (busyLabel ?? confirmLabel) : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

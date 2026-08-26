"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Download, then which kind.
 *
 * TWO FORMATS BECAUSE THEY ANSWER DIFFERENT QUESTIONS, not because more is better. The
 * spreadsheet is for arithmetic — sort it, total it, paste it into payroll. The PDF is
 * for the conversation where somebody disputes a day, and for the copy that gets filed.
 * A single "Download" that guessed would be wrong half the time, and the person it was
 * wrong for would go back to screenshotting the table.
 *
 * A MENU RATHER THAN TWO BUTTONS. Two buttons put the choice in the header whether or
 * not anybody is exporting, and this sits in a filter row that already carries a period
 * control, an employee picker and a row of chips. One control that opens is the shape
 * that does not compete with the filters for the eye.
 *
 * Hand-rolled rather than a headless menu library: it is a button, a list of two, and
 * three behaviours — Escape, click-outside, and focus back to the trigger. The library
 * that does that costs more to keep than to replace.
 */

export interface DownloadOption {
  key: string;
  label: string;
  /** The one line under the label that says which question this format answers. */
  hint: string;
  onSelect: () => void;
}

export function DownloadMenu({
  label,
  options,
  disabled = false,
}: {
  label: string;
  options: readonly DownloadOption[];
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      // Focus goes back where it came from. Without this it lands on <body>, and the
      // next Tab restarts from the top of the page rather than from the control the
      // person was just using.
      trigger.current?.focus();
    };

    /*
     * `pointerdown`, not `click`. A click listener fires after the button's own handler
     * on some engines, so choosing a format closed and reopened the menu in one press.
     */
    const onPointerDown = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };

    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);

    // Deferred a frame: the panel is not laid out on the first effect pass.
    const raf = requestAnimationFrame(() => first.current?.focus());

    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
      cancelAnimationFrame(raf);
    };
  }, [open]);

  return (
    <div ref={wrap} className="relative shrink-0">
      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        // `btn-accent`, so every download control in the product is the same colour as
        // the other actions around it — see the variant's note in globals.css.
        className="btn btn-accent shrink-0"
      >
        {label}
        <span aria-hidden="true" className="ml-1.5 text-[10px]">
          ▾
        </span>
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Download format"
          /*
           * LEFT-ANCHORED ON A PHONE, RIGHT-ANCHORED FROM `sm` UP, and it has to be both.
           *
           * `right-0` alone was correct for the desktop console, where this sits at the
           * end of a filter row against the right edge. On a phone the row stacks and the
           * button moves to the LEFT edge — and because the wrapper is shrink-to-fit, its
           * right edge is wherever the label happens to end. A 240px panel hung off that
           * point then starts left of the screen: "Download 5 records" is narrower than
           * "Download 91 records", so the shorter label pushed the panel further off, and
           * the first thing a person saw was a menu with its own words cut in half.
           *
           * Anchoring left on a phone opens it into the page instead, from a button that
           * begins at the container's own padding.
           *
           * The width is clamped as well. `w-60` is a fixed 240px, which fits every phone
           * in use — until the browser is zoomed or the text scaled, which is exactly the
           * case somebody who needs a bigger tap target is in. `100vw - 2rem` keeps it on
           * screen at any width; the `min()` means nothing changes above that.
           */
          className="absolute left-0 z-50 mt-1 w-[min(15rem,calc(100vw-2rem))] overflow-hidden rounded-card border border-line bg-surface shadow-lift sm:left-auto sm:right-0"
        >
          {options.map((option, index) => (
            <button
              key={option.key}
              ref={index === 0 ? first : undefined}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                option.onSelect();
              }}
              className="block w-full border-b border-line px-4 py-3 text-left last:border-b-0 hover:bg-raised"
            >
              <span className="block text-body font-medium text-ink">
                {option.label}
              </span>
              <span className="mt-0.5 block text-label text-ink3">{option.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

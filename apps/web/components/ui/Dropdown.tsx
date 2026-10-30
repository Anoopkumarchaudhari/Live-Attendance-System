"use client";

import { useEffect, useId, useRef, useState } from "react";

/**
 * §4.6 — the dropdown: one choice from a short, fixed list.
 *
 * WHAT IT REPLACES. The period and group-by controls were segmented rows, and a row of
 * four segments costs the width of four words plus their padding wherever it sits. On
 * the attendance toolbar that was the single widest thing in the first line, and on a
 * phone it forced the date boxes under it before anything else had wrapped. A closed
 * dropdown is one word wide and the same height as the fields beside it, so the whole
 * toolbar reads as one row of like controls rather than a pill, some boxes and a pill.
 *
 * NOT A NATIVE <select>. The native control is the right answer for a form — the
 * holiday type, the Indian state — where the browser's own picker is what people expect.
 * Here the choice sits beside custom fields and above a table, and the native popup
 * brings its own font, its own colours and, on a phone, a wheel that covers the data it
 * filters. This one opens a panel in the product's own chrome, carries a one-line hint
 * under each option saying what choosing it does, and marks the current choice with a
 * tick rather than relying on the trigger's text alone.
 *
 * A LISTBOX, so it is announced as one: the trigger says it opens a list, the list holds
 * `role="option"` rows with `aria-selected`, focus moves INTO the list while it is open
 * and `aria-activedescendant` names the highlighted row — the WAI-ARIA listbox popup
 * pattern, which is what Headless UI's Listbox renders. Arrow keys move, Home and End
 * jump, typing a letter jumps to the next option starting with it, Enter and Space
 * choose, Escape closes and puts focus back on the trigger.
 *
 * Hand-rolled on the same three behaviours as DownloadMenu and EmployeeFilter — Escape,
 * pointerdown-outside, and focus back to the trigger — because a fourth copy of them
 * is cheaper to keep than a dependency that does them for us.
 */

export interface DropdownOption<T extends string> {
  value: T;
  label: string;
  /** One line under the label saying what this choice does. Optional, and shown only
      in the open list — the closed control shows the label alone. */
  hint?: string;
}

const labelText = "block font-mono text-label uppercase tracking-[0.08em] text-ink3";

export function Dropdown<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled = false,
  className = "",
}: {
  /** The visible mono label above the control, as every field beside it has. */
  label: string;
  options: readonly DropdownOption<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  /** Width, usually: `min-w-[10rem]`, `w-full`. The control itself is always `w-full`. */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  // The highlighted row while the list is open — keyboard and pointer both move it.
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const labelId = useId();
  const listId = useId();

  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const selected = options[selectedIndex];

  const show = () => {
    // The list opens on the current choice, so the first arrow press moves FROM it
    // rather than from the top — the way a native select behaves.
    setActive(selectedIndex);
    setOpen(true);
  };

  const close = (refocus: boolean) => {
    setOpen(false);
    // Back where it came from, or the next Tab restarts from the top of the page.
    // Not on an outside click: focus has already gone wherever the person pressed.
    if (refocus) trigger.current?.focus();
  };

  const choose = (index: number) => {
    const option = options[index];
    if (option && option.value !== value) onChange(option.value);
    close(true);
  };

  useEffect(() => {
    if (!open) return;

    // `pointerdown`, not `click` — see DownloadMenu for the engine that makes it matter.
    const onPointerDown = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);

    // Deferred a frame: the list is not laid out on the first effect pass.
    const raf = requestAnimationFrame(() => list.current?.focus());

    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      cancelAnimationFrame(raf);
    };
  }, [open]);

  // Keep the highlighted row in view when the arrow keys run past the panel's edge.
  useEffect(() => {
    if (!open) return;
    const row = list.current?.children[active];
    if (row instanceof HTMLElement) row.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const onTriggerKeyDown = (event: React.KeyboardEvent) => {
    // Enter and Space already click the button; the arrows are what a closed select
    // answers to as well, and they open it rather than changing the value blind.
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      show();
    }
  };

  const onListKeyDown = (event: React.KeyboardEvent) => {
    const last = options.length - 1;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActive((was) => Math.min(last, was + 1));
        return;
      case "ArrowUp":
        event.preventDefault();
        setActive((was) => Math.max(0, was - 1));
        return;
      case "Home":
        event.preventDefault();
        setActive(0);
        return;
      case "End":
        event.preventDefault();
        setActive(last);
        return;
      case "Enter":
      case " ":
        event.preventDefault();
        choose(active);
        return;
      case "Escape":
        event.preventDefault();
        close(true);
        return;
      case "Tab":
        // Let focus move on; the panel should not be left open behind it.
        setOpen(false);
        return;
      default:
        break;
    }

    // Type-ahead: the next option starting with that letter, wrapping round.
    if (event.key.length === 1 && /\S/.test(event.key)) {
      const letter = event.key.toLowerCase();
      for (let step = 1; step <= options.length; step += 1) {
        const index = (active + step) % options.length;
        if (options[index]?.label.toLowerCase().startsWith(letter)) {
          setActive(index);
          return;
        }
      }
    }
  };

  return (
    <div ref={wrap} className={`relative min-w-0 ${className}`}>
      <span id={labelId} className={labelText}>
        {label}
      </span>

      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-labelledby={labelId}
        onClick={() => (open ? close(true) : show())}
        onKeyDown={onTriggerKeyDown}
        /*
         * The same field as the date boxes and the employee picker, so the row is one
         * kind of thing. The border takes the brand colour while the list is open —
         * the open state has to be legible from the trigger, because the panel below
         * it may be covering whatever the eye was on.
         */
        className={`mt-1 flex h-11 w-full items-center justify-between gap-2 rounded-ctl border bg-surface px-3 text-left text-body text-ink transition-colors duration-micro disabled:text-ink3 ${
          open ? "border-brand" : "border-line hover:border-brand-sub/60"
        }`}
      >
        <span className="min-w-0 truncate">{selected?.label}</span>
        <Chevron open={open} />
      </button>

      {open && (
        <div
          /*
           * At least as wide as the trigger, wider when a hint needs it, and never
           * past the viewport's edge: on a phone this sits at the container's left and
           * a fixed width hung off it would run off a zoomed screen — the same clamp
           * DownloadMenu and EmployeeFilter carry.
           *
           * `menu-enter` is the 160ms settle in globals.css: opacity and a 4px drop,
           * nothing that lays out, and the reduced-motion block keeps only the fade.
           */
          className="menu-enter absolute left-0 z-50 mt-1 w-max min-w-full max-w-[min(20rem,calc(100vw-2rem))] overflow-hidden rounded-card border border-line bg-surface shadow-lift"
        >
          <ul
            ref={list}
            id={listId}
            role="listbox"
            tabIndex={-1}
            aria-labelledby={labelId}
            aria-activedescendant={`${listId}-${active}`}
            onKeyDown={onListKeyDown}
            className="max-h-72 overflow-y-auto p-1 outline-none"
          >
            {options.map((option, index) => {
              const current = option.value === value;
              const highlighted = index === active;
              return (
                <li
                  key={option.value}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={current}
                  // Pointer movement highlights, like the keyboard does; the click chooses.
                  onPointerMove={() => {
                    if (!highlighted) setActive(index);
                  }}
                  onClick={() => choose(index)}
                  /*
                   * Two states, drawn differently so they never get confused for each
                   * other: the CURRENT choice is washed in the brand colour and carries
                   * the tick; the HIGHLIGHTED row — where the keyboard or the pointer
                   * is — is the plain raised surface. Hovering the current one keeps its
                   * wash, so moving the mouse never makes the selection look lost.
                   */
                  className={`flex cursor-pointer items-center justify-between gap-3 rounded-ctl px-3 py-2 transition-colors duration-micro ${
                    current
                      ? "bg-brand-wash text-brand-ink"
                      : highlighted
                        ? "bg-raised text-ink"
                        : "text-ink"
                  }`}
                >
                  <span className="min-w-0">
                    <span className={`block text-body ${current ? "font-medium" : ""}`}>
                      {option.label}
                    </span>
                    {option.hint && (
                      <span className="block text-label text-ink3">{option.hint}</span>
                    )}
                  </span>
                  {/* `invisible` rather than absent, so every row is the same width
                      and the labels do not shift when the choice changes. */}
                  <Tick className={current ? "" : "invisible"} />
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The trigger's arrow, shared with the employee picker so the two fields on the same
    row carry the same mark. It turns over while the list is open — the one thing on the
    closed control that says what state it is in, besides the border. */
export function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      className={`shrink-0 text-ink3 transition-transform duration-base ease-out ${
        open ? "rotate-180" : ""
      }`}
    >
      <path
        d="M4 6l4 4 4-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Tick({ className }: { className: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      className={`shrink-0 ${className}`}
    >
      <path
        d="M3.5 8.5l3 3 6-6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

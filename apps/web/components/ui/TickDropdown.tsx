"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Chevron } from "./Dropdown";

/**
 * §4.6 — the tick-box dropdown: any number of choices from a short, fixed list.
 *
 * THE SISTER OF `Dropdown`, for the filters that are not exclusive. "Present" and
 * "Absent" are not alternatives — somebody checking a month wants both and nothing
 * else — so a listbox that holds one choice would be the wrong control, and the native
 * answer, `<select multiple>`, is a list box that needs Ctrl held down to pick a second
 * row. Nobody discovers that. The employee picker settled this long ago: a field that
 * opens a list of tick boxes. This is that field, made shareable.
 *
 * WHAT IT REPLACES. The day chips were seven boxes across the toolbar, and on a phone
 * they ran to three lines — the single biggest reason the filters had to fold away
 * behind a button there. Closed, this is one field the height of the ones beside it,
 * and the seven choices are inside it.
 *
 * EMPTY MEANS ALL, exactly as every narrowing filter in the product does it. A set that
 * is empty until somebody narrows it has no `{all, present}` case to argue about:
 * `size === 0` is "not filtered", and the All row is just a reset.
 *
 * THE COUNT SURVIVES THE MOVE. The chips carried "Absent 93" beside each name, which is
 * the reason the control is worth having rather than just a way to hide rows — an
 * owner scanning a month learns there were three absences without ticking anything.
 * The rows here carry the same number, right-aligned.
 *
 * Native checkboxes rather than a managed highlight: Tab moves between them and Space
 * toggles, which is what a group of tick boxes already does on its own. What is added
 * is the same three behaviours as DownloadMenu — Escape, pointerdown-outside, focus
 * back to the trigger — plus closing when Tab walks off either end of the list, so a
 * keyboard user is never left with a panel open behind the control they moved on to.
 */

export interface TickOption<T extends string> {
  value: T;
  label: string;
  /** How many rows carry this value right now. Omitted where nothing useful counts. */
  count?: number | undefined;
}

const labelText = "block font-mono text-label uppercase tracking-[0.08em] text-ink3";

export function TickDropdown<T extends string>({
  label,
  options,
  selected,
  onChange,
  allLabel = "All",
  className = "",
  disabled = false,
}: {
  /** The visible mono label above the control. */
  label: string;
  options: readonly TickOption<T>[];
  /** The ticked values. Empty means nothing is narrowed, which is everything. */
  selected: ReadonlySet<T>;
  onChange: (next: Set<T>) => void;
  /** What the first row, and the closed control while nothing is ticked, say. */
  allLabel?: string;
  /** Width, usually: `min-w-[10rem]`. The control itself is always `w-full`. */
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const panelId = useId();

  useEffect(() => {
    if (!open) return;

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      // Back where it came from, or the next Tab restarts from the top of the page.
      trigger.current?.focus();
    };

    // `pointerdown`, not `click` — see DownloadMenu for the engine that makes it matter.
    const onPointerDown = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };

    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);

    // Deferred a frame: the panel is not laid out on the first effect pass.
    const raf = requestAnimationFrame(() => {
      panel.current?.querySelector<HTMLInputElement>("input")?.focus();
    });

    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
      cancelAnimationFrame(raf);
    };
  }, [open]);

  const all = selected.size === 0;

  const toggle = (value: T) => {
    const next = new Set(selected);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    onChange(next);
  };

  /*
   * Tab off either end closes the panel and lets focus go where it was going. Without
   * this a keyboard user who tabbed past the last box would leave the list open over
   * whatever they moved on to, with no way to close it short of Escape — which puts
   * focus back on the trigger they had just left.
   */
  const onPanelKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== "Tab") return;
    const boxes = panel.current?.querySelectorAll<HTMLInputElement>("input") ?? [];
    const first = boxes[0];
    const last = boxes[boxes.length - 1];
    if (
      (event.shiftKey && event.target === first) ||
      (!event.shiftKey && event.target === last)
    ) {
      setOpen(false);
    }
  };

  /*
   * What the closed control says. One choice is NAMED and two are listed, because
   * those are the common cases and "2 selected" would make somebody open the list to
   * find out which; past two the names will not fit a field this wide, so it counts.
   */
  const chosen = options.filter((option) => selected.has(option.value));
  const summary = all
    ? allLabel
    : chosen.length <= 2
      ? chosen.map((option) => option.label).join(", ")
      : `${chosen.length} selected`;

  return (
    <div ref={wrap} className={`relative min-w-0 ${className}`}>
      <span id={labelId} className={labelText}>
        {label}
      </span>

      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-controls={panelId}
        aria-labelledby={labelId}
        onClick={() => setOpen((was) => !was)}
        /*
         * The same field as the dropdowns beside it, with one addition: the text takes
         * the brand ink while something is ticked. A closed field reading "Present" is
         * not obviously a filter in force — the chips said so with their colour, and
         * this is where that colour went.
         */
        className={`mt-1 flex h-11 w-full items-center justify-between gap-2 rounded-ctl border bg-surface px-3 text-left text-body transition-colors duration-micro disabled:text-ink3 ${
          open ? "border-brand" : "border-line hover:border-brand-sub/60"
        } ${all ? "text-ink" : "font-medium text-brand-ink"}`}
      >
        <span className="min-w-0 truncate">{summary}</span>
        <Chevron open={open} />
      </button>

      {open && (
        <div
          ref={panel}
          id={panelId}
          role="group"
          aria-labelledby={labelId}
          onKeyDown={onPanelKeyDown}
          /*
           * At least as wide as the trigger, wider when a label and its count need it,
           * and never past the viewport's edge — the same clamp every panel in the
           * product carries. It scrolls inside itself past 18rem, for the day a list
           * here is longer than a phone is tall.
           */
          className="menu-enter absolute left-0 z-50 mt-1 w-max min-w-full max-w-[min(20rem,calc(100vw-2rem))] overflow-hidden rounded-card border border-line bg-surface shadow-lift"
        >
          <div className="max-h-72 overflow-y-auto p-1">
            {/* `checked` and never unchecked by its own click: All is the state of
                having narrowed nothing, so pressing it clears, and pressing it again
                has already done what it does. */}
            <Row checked={all} onChange={() => onChange(new Set())} emphasised>
              {allLabel}
            </Row>
            <div role="separator" className="my-1 border-t border-line" />
            {options.map((option) => (
              <Row
                key={option.value}
                checked={selected.has(option.value)}
                onChange={() => toggle(option.value)}
                count={option.count}
              >
                {option.label}
              </Row>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * One tick-box row. The whole row is the label, so the tap target is the full width
 * rather than a 16px box; the wash marks a ticked row the way the single-choice
 * dropdown marks its current one, so the two lists read as the same family.
 */
function Row({
  checked,
  onChange,
  count,
  emphasised = false,
  children,
}: {
  checked: boolean;
  onChange: () => void;
  count?: number | undefined;
  emphasised?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label
      className={`flex cursor-pointer items-center gap-2.5 rounded-ctl px-3 py-2 text-body transition-colors duration-micro ${
        checked ? "bg-brand-wash text-brand-ink" : "text-ink hover:bg-raised"
      } ${emphasised || checked ? "font-medium" : ""}`}
    >
      <input type="checkbox" checked={checked} onChange={onChange} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {count !== undefined && (
        <span className="tnum shrink-0 text-label text-ink3">{count}</span>
      )}
    </label>
  );
}

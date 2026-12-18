"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Chevron } from "../ui/Dropdown";
import { CONTROL_BARE } from "../ui/Form";

/**
 * How many names the list draws before it asks to be narrowed.
 *
 * The roster behind this control is the WHOLE company, removed people included, and the
 * product is built for companies of a hundred thousand. A list that long is not a
 * control, and the browser agrees: it is a hundred thousand checkboxes in a panel with
 * its scrollbar hidden. Sixty is more than fits a phone screen three times over; past
 * it the search box is the way in, and the line at the foot says so.
 */
const VISIBLE_LIMIT = 60;

/**
 * Whose rows to show — all of them, or any number of people's.
 *
 * FROM THE ROSTER, not from the rows on screen. Deriving the list from what the table
 * happens to be showing looks tempting and is wrong twice: on a day nobody has punched
 * yet the list would be empty, and it would change every time the period moved — so an
 * owner who picked somebody in March would find them missing from the control in April,
 * with no way to tell whether that is a filter or a fact about the person.
 *
 * TICK BOXES, NOT A <select>. It was a native select while the question was "everyone,
 * or one person", and the native control was the right answer to that. The question is
 * now "these three" — a department head comparing their own people, a payroll run for
 * the two who are paid early — and the native answer to that is `<select multiple>`,
 * which is a scrolling list box on a desktop and needs Ctrl held down to pick a second
 * name. Nobody discovers that, so it is a button that opens a list of tick boxes.
 *
 * EMPTY MEANS ALL, exactly as the day chips do it (see StatusFilter). A set that is
 * empty until somebody narrows it has no `{all, somebody}` case to argue about:
 * `size === 0` is "not filtered", and the All box is just a reset.
 *
 * Hand-rolled on the same three behaviours as DownloadMenu — Escape, click-outside, and
 * focus back to the trigger — and for the same reason.
 */

export interface FilterableEmployee {
  id: string;
  name: string;
  employeeCode: string | null;
}

/* The border colour is applied at the trigger, where it depends on whether the list is
   open — the same two states the period and group-by dropdowns draw. */
const field =
  "mt-1 flex h-11 w-full items-center justify-between gap-2 rounded-ctl border bg-surface px-3 text-left text-body text-ink transition-colors duration-micro disabled:text-ink3";
const labelText =
  "block font-mono text-label uppercase tracking-[0.08em] text-ink3";
const option =
  "flex cursor-pointer items-center gap-2.5 border-b border-line px-4 py-2.5 text-body text-ink last:border-b-0 hover:bg-raised";

/** The code alongside the name, because two people can share a name and the roster is
    the only place that disambiguates them. */
function nameWithCode(employee: FilterableEmployee): string {
  return employee.employeeCode
    ? `${employee.name} · ${employee.employeeCode}`
    : employee.name;
}

export function EmployeeFilter({
  employees,
  selected,
  onChange,
  loading = false,
}: {
  employees: readonly FilterableEmployee[];
  /** The ticked user ids. Empty means nobody was picked, which is everybody. */
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  /** What is typed in the search box. Cleared when the list closes. */
  const [query, setQuery] = useState("");
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const labelId = useId();
  const panelId = useId();

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    // Straight into the search box: on a long roster typing is how the list is used,
    // and a keyboard user otherwise had to Tab through "All" to reach it.
    search.current?.focus();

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
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  const all = selected.size === 0;

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };

  /*
   * What the closed control says. One person is NAMED, because that is the common case
   * and "1 employee" would make somebody open the list to find out who; past one the
   * names will not fit a field this wide, so it counts them and the list holds the rest.
   */
  const chosen = chosenEmployees(employees, selected);
  const matches = filterEmployees(employees, query);
  const visible = matches.slice(0, VISIBLE_LIMIT);
  const hidden = matches.length - visible.length;
  const summary = loading
    ? "Loading…"
    : all
      ? "All employees"
      : chosen.length === 1 && chosen[0]
        ? nameWithCode(chosen[0])
        : `${selected.size} ${selected.size === 1 ? "employee" : "employees"}`;

  return (
    <div ref={wrap} className="relative min-w-[11rem]">
      <span id={labelId} className={labelText}>
        Employee
      </span>
      <button
        ref={trigger}
        type="button"
        /*
         * Disabled only while the roster is still coming, and never left disabled on an
         * empty list: a company with no approved staff has nothing to filter, and a
         * control that is permanently dead with no explanation reads as broken (§9).
         */
        disabled={loading}
        aria-labelledby={labelId}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((was) => !was)}
        className={`${field} ${open ? "border-brand" : "border-line hover:border-brand-sub/60"}`}
      >
        <span className="min-w-0 truncate">{summary}</span>
        <Chevron open={open} />
      </button>

      {open && (
        <div
          id={panelId}
          role="group"
          aria-labelledby={labelId}
          /*
           * Left-anchored and clamped to the viewport, for the reason DownloadMenu's
           * panel is: on a phone this sits at the container's left edge, and a fixed
           * width hung off it would run off a zoomed screen.
           *
           * It SCROLLS INSIDE ITSELF. Thirty names is a panel taller than a phone, and
           * one that ran past the bottom of the page could not be scrolled to without
           * closing it.
           */
          className="absolute left-0 z-50 mt-1 max-h-80 w-[min(18rem,calc(100vw-2rem))] overflow-y-auto rounded-card border border-line bg-surface shadow-lift"
        >
          {/* The search, pinned to the top of the list so it is there however far the
              list has been scrolled. Only once the roster is long enough to need it:
              a box over four names is furniture. */}
          {employees.length > 8 && (
            <div className="sticky top-0 border-b border-line bg-surface p-2">
              <input
                ref={search}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search name or code"
                aria-label="Search employees"
                className={`${CONTROL_BARE} h-10`}
              />
            </div>
          )}

          {/* `checked` and never unchecked by its own click, as on the day chips: All is
              the state of having narrowed nothing, so pressing it clears. */}
          {query === "" && (
            <label className={`${option} font-medium`}>
              <input
                type="checkbox"
                checked={all}
                onChange={() => onChange(new Set())}
              />
              All employees
            </label>
          )}

          {visible.map((employee) => (
            <label key={employee.id} className={option}>
              <input
                type="checkbox"
                checked={selected.has(employee.id)}
                onChange={() => toggle(employee.id)}
              />
              <span className="min-w-0 truncate">{nameWithCode(employee)}</span>
            </label>
          ))}

          {matches.length === 0 && (
            <p className="px-4 py-3 text-body text-ink3">Nobody matches that.</p>
          )}
          {hidden > 0 && (
            <p className="border-t border-line px-4 py-2.5 text-label text-ink3">
              {hidden} more not shown — type to narrow the list.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The people whose name or code contains the query, case-insensitively; everybody when
 * it is blank. Exported so the matching can be tested without a DOM.
 */
export function filterEmployees(
  employees: readonly FilterableEmployee[],
  query: string,
): FilterableEmployee[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...employees];
  return employees.filter(
    (employee) =>
      employee.name.toLowerCase().includes(needle) ||
      (employee.employeeCode ?? "").toLowerCase().includes(needle),
  );
}

/** `selected` is empty when nothing is narrowed, so an empty set matches everybody. */
export function matchesEmployee(
  selected: ReadonlySet<string>,
  userId: string | undefined,
): boolean {
  return selected.size === 0 || (userId !== undefined && selected.has(userId));
}

/** The people a selection names, in ROSTER order so the same ticks always read the same
    way round. Empty when nothing is narrowed. */
export function chosenEmployees(
  employees: readonly FilterableEmployee[],
  selected: ReadonlySet<string>,
): FilterableEmployee[] {
  return employees.filter((employee) => selected.has(employee.id));
}

/**
 * The selection in words, for a filename or the face of a printed sheet — `null` when
 * nothing is narrowed, so callers can leave the line out entirely.
 *
 * Names while they fit and a count once they do not. The rows underneath carry every
 * name anyway; this line only has to say that the sheet is SOME of the roster, so that
 * a register of three people is never read as a company of three.
 */
export function describeEmployees(
  chosen: readonly FilterableEmployee[],
  maxNames = 3,
): string | null {
  if (chosen.length === 0) return null;
  if (chosen.length <= maxNames) return chosen.map((e) => e.name).join(", ");
  return `${chosen.length} employees`;
}

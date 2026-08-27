"use client";

import type { DayStatus } from "@liveattendance/shared";
import { DAY_STATUS_LABEL } from "../ui/primitives";

/**
 * Which kinds of day to show — the second question asked of any attendance table.
 *
 * The period control answers "when"; this answers "what". They are separate controls
 * because they are separate questions, and folding the statuses into the period
 * segmented control would make "March" and "Absent" mutually exclusive choices.
 *
 * EMPTY MEANS ALL, and that is the whole state model. The obvious alternative — an
 * explicit 'all' member that sits in the set alongside the others — has to answer what
 * `{all, absent}` means, and every reader of the filter has to answer it the same way.
 * A set that is empty until somebody narrows it has no such case: `size === 0` is "not
 * filtered", and the All control is just a reset.
 *
 * Filtering happens in the PAGE, over rows already fetched, not by re-querying. The
 * period has already bounded the data, ticking a box should not cost a round trip, and
 * the counts below would be impossible to show if the server only returned matches.
 */

/** The order they are read in: the good days, the bad days, then the non-working ones. */
const ORDER: DayStatus[] = [
  "present",
  "half_day",
  "absent",
  "leave",
  "weekend",
  "holiday",
];

const labelText =
  "block font-mono text-label uppercase tracking-[0.08em] text-ink3";

/**
 * `rounded-ctl` — 10px, the same radius every field, button and select in the product
 * carries (see the `:where()` rule in globals.css that declares it once).
 *
 * These were square, and they were the only square controls left on the row: the period
 * segments beside them are pills, the date and employee fields under them are rounded,
 * and seven hard-edged boxes in the middle of that read as a different component library
 * rather than as a deliberate choice. The token rather than a number, so they follow if
 * the control radius is ever retuned.
 */
const chip = (active: boolean) =>
  `flex cursor-pointer items-center gap-1.5 rounded-ctl border px-3 py-1.5 text-body transition-colors duration-micro ${
    active
      ? "border-brand bg-brand-wash text-brand-ink"
      : "border-line text-ink2 hover:text-ink"
  }`;

export function StatusFilter({
  selected,
  onChange,
  /**
   * How many rows carry each status, BEFORE this filter is applied but after every
   * other one is.
   *
   * The reason the control is worth having rather than just a way to hide rows: an
   * owner scanning a month wants to know there are three absences, and with counts on
   * the chips they know it without ticking anything. Omitted by callers that have
   * nothing useful to count.
   */
  counts,
  label = "Day",
}: {
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
  counts?: Readonly<Record<string, number>>;
  label?: string;
}) {
  const all = selected.size === 0;

  const toggle = (status: DayStatus) => {
    const next = new Set(selected);
    if (next.has(status)) next.delete(status);
    else next.add(status);
    onChange(next);
  };

  return (
    <fieldset className="min-w-0">
      <legend className={labelText}>{label}</legend>
      <div className="mt-1 flex flex-wrap gap-2">
        {/*
          `checked` and never unchecked by its own click: All is the state of having
          narrowed nothing, so pressing it clears, and pressing it again has already
          done what it does. A radio would say the wrong thing — the statuses beside it
          are not alternatives to it, they are what it is the absence of.
        */}
        <label className={chip(all)}>
          <input
            type="checkbox"
            checked={all}
            onChange={() => onChange(new Set())}
          />
          All
        </label>

        {ORDER.map((status) => {
          const count = counts?.[status];
          return (
            <label key={status} className={chip(selected.has(status))}>
              <input
                type="checkbox"
                checked={selected.has(status)}
                onChange={() => toggle(status)}
              />
              {DAY_STATUS_LABEL[status]}
              {count !== undefined && (
                <span className="tnum text-label text-ink3">{count}</span>
              )}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * Rows grouped by status, for the counts above.
 *
 * Every status is present in the result even at zero, so a chip never disappears
 * because nothing matched it — a filter whose options come and go is one you cannot
 * learn, and "Absent 0" is a useful thing to be told.
 */
export function tallyByStatus(
  rows: readonly { dayStatus: string }[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const status of ORDER) counts[status] = 0;
  for (const row of rows) {
    counts[row.dayStatus] = (counts[row.dayStatus] ?? 0) + 1;
  }
  return counts;
}

/** `selected` is empty when nothing is narrowed, so an empty set matches everything. */
export function matchesStatus(
  selected: ReadonlySet<string>,
  dayStatus: string,
): boolean {
  return selected.size === 0 || selected.has(dayStatus);
}

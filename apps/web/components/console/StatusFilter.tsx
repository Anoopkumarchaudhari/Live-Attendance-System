"use client";

import type { DayStatus } from "@liveattendance/shared";
import { DAY_STATUS_LABEL } from "../ui/primitives";
import { TickDropdown } from "../ui/TickDropdown";

/**
 * Which kinds of day to show — the second question asked of any attendance table.
 *
 * The period control answers "when"; this answers "what". They are separate controls
 * because they are separate questions, and folding the statuses into the period
 * dropdown would make "March" and "Absent" mutually exclusive choices.
 *
 * EMPTY MEANS ALL, and that is the whole state model. The obvious alternative — an
 * explicit 'all' member that sits in the set alongside the others — has to answer what
 * `{all, absent}` means, and every reader of the filter has to answer it the same way.
 * A set that is empty until somebody narrows it has no such case: `size === 0` is "not
 * filtered", and the All control is just a reset.
 *
 * A TICK-BOX DROPDOWN, where it used to be seven chips in a row. The chips were honest
 * — every choice and its count visible at once — and they were also the widest thing
 * on the toolbar by a distance: three lines of boxes on a phone, which is most of why
 * the filters there had to fold away behind a button. The dropdown keeps every chip's
 * name and count inside it, closes to one field the height of the period and employee
 * fields beside it, and says on its face which kinds are ticked.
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

export function StatusFilter({
  selected,
  onChange,
  /**
   * How many rows carry each status, BEFORE this filter is applied but after every
   * other one is.
   *
   * The reason the control is worth having rather than just a way to hide rows: an
   * owner scanning a month wants to know there are three absences, and with counts on
   * the rows they know it without ticking anything. Omitted by callers that have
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
  const options = ORDER.map((status) => {
    const count = counts?.[status];
    return count === undefined
      ? { value: status, label: DAY_STATUS_LABEL[status] }
      : { value: status, label: DAY_STATUS_LABEL[status], count };
  });

  return (
    <TickDropdown
      label={label}
      options={options}
      selected={selected as ReadonlySet<DayStatus>}
      onChange={(next) => onChange(new Set<string>(next))}
      allLabel="All days"
      className="min-w-[10rem]"
    />
  );
}

/**
 * Rows grouped by status, for the counts above.
 *
 * Every status is present in the result even at zero, so a row never disappears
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

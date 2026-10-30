"use client";

import { TickDropdown } from "../ui/TickDropdown";

/**
 * "Show me only the days that earned extra hours."
 *
 * A CONTROL OF ITS OWN, beside the day filter rather than inside it, because overtime
 * is not a day STATUS. Every row in StatusFilter answers "what kind of day was this" and
 * the answers are mutually exclusive — a day is present or absent or a week off. Overtime
 * is a property a present day may also have, so folding it in would make "Present" and
 * "Overtime" look like alternatives and would leave no way to ask the question this
 * control exists for: which of the present days ran long.
 *
 * They COMBINE rather than compete. Ticking Present and Overtime means present days that
 * ran long, which is what somebody checking a month's extra hours actually wants.
 *
 * THE COUNT IS THE HALF THAT EARNS IT. Like the day rows, it is computed before this
 * filter is applied and after every other one — so an owner scanning a month is told
 * there are three overtime days without ticking anything, and only ticks it when the
 * answer is interesting.
 *
 * The same tick-box dropdown as the day filter, holding one row for now. It is a list
 * rather than a lone box because the question it asks — "which of these days also…" —
 * is one more properties will join: a late arrival, an early leave. They belong here,
 * not as new kinds of day.
 */

const OVERTIME = "overtime";

export function OvertimeFilter({
  active,
  onChange,
  count,
  label = "Extra",
}: {
  active: boolean;
  onChange: (next: boolean) => void;
  /** Rows with overtime in the current period. Omitted where nothing useful can be counted. */
  count?: number;
  label?: string;
}) {
  const option =
    count === undefined
      ? { value: OVERTIME, label: "Overtime" }
      : { value: OVERTIME, label: "Overtime", count };

  return (
    <TickDropdown
      label={label}
      options={[option]}
      selected={active ? new Set([OVERTIME]) : new Set<typeof OVERTIME>()}
      onChange={(next) => onChange(next.has(OVERTIME))}
      allLabel="All days"
      className="min-w-[8.5rem]"
    />
  );
}

/** Rows that earned extra hours. Zero and undefined are both "no overtime". */
export function hasOvertime(row: { overtimeMinutes?: number }): boolean {
  return (row.overtimeMinutes ?? 0) > 0;
}

/** How many of these rows earned any — the number beside the row. */
export function tallyOvertime(rows: readonly { overtimeMinutes?: number }[]): number {
  return rows.filter(hasOvertime).length;
}

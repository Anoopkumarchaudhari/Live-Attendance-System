"use client";

/**
 * "Show me only the days that earned extra hours."
 *
 * A CONTROL OF ITS OWN, beside the day chips rather than inside them, because overtime
 * is not a day STATUS. Every chip in StatusFilter answers "what kind of day was this" and
 * the answers are mutually exclusive — a day is present or absent or a week off. Overtime
 * is a property a present day may also have, so folding it in would make "Present" and
 * "Overtime" look like alternatives and would leave no way to ask the question this
 * control exists for: which of the present days ran long.
 *
 * They COMBINE rather than compete. Ticking Present and Overtime means present days that
 * ran long, which is what somebody checking a month's extra hours actually wants.
 *
 * THE COUNT IS THE HALF THAT EARNS IT. Like the day chips, it is computed before this
 * filter is applied and after every other one — so an owner scanning a month is told
 * there are three overtime days without ticking anything, and only ticks it when the
 * answer is interesting.
 */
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
  return (
    <fieldset className="min-w-0">
      <legend className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
        {label}
      </legend>
      <div className="mt-1 flex flex-wrap gap-2">
        <label
          className={`flex cursor-pointer items-center gap-1.5 rounded-ctl border px-3 py-1.5 text-body transition-colors duration-micro ${
            active ? "border-brand bg-brand-wash text-brand-ink" : "border-line text-ink2 hover:text-ink"
          }`}
        >
          <input type="checkbox" checked={active} onChange={(event) => onChange(event.target.checked)} />
          OverTime
          {count !== undefined && <span className="tnum text-label text-ink3">{count}</span>}
        </label>
      </div>
    </fieldset>
  );
}

/** Rows that earned extra hours. Zero and undefined are both "no overtime". */
export function hasOvertime(row: { overtimeMinutes?: number }): boolean {
  return (row.overtimeMinutes ?? 0) > 0;
}

/** How many of these rows earned any — the number beside the chip. */
export function tallyOvertime(rows: readonly { overtimeMinutes?: number }[]): number {
  return rows.filter(hasOvertime).length;
}

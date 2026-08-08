"use client";

import { Segmented } from "../ui/Segmented";
import type { GroupBy } from "../../lib/attendanceGroups";

/**
 * How the rows are arranged, as distinct from which rows there are.
 *
 * A segmented control rather than a dropdown: there are four options, they are mutually
 * exclusive, and the current one should be readable without opening anything — the same
 * reasoning as the period control it sits under.
 */

const OPTIONS = [
  { value: "none" as const, label: "None" },
  { value: "date" as const, label: "Date" },
  { value: "employee" as const, label: "Employee" },
  { value: "department" as const, label: "Dept" },
];

export function GroupByFilter({
  value,
  onChange,
}: {
  value: GroupBy;
  onChange: (value: GroupBy) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
        Group by
      </legend>
      <div className="mt-1">
        <Segmented
          label="Group the table by"
          options={OPTIONS}
          value={value}
          onChange={onChange}
        />
      </div>
    </fieldset>
  );
}

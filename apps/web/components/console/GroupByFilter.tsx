"use client";

import { Dropdown } from "../ui/Dropdown";
import type { GroupBy } from "../../lib/attendanceGroups";

/**
 * How the rows are arranged, as distinct from which rows there are.
 *
 * A dropdown rather than the segmented row it was. Four segments cost the width of four
 * words wherever they sit, and this one sat at the end of a line that already held
 * seven day chips and the overtime box — on anything narrower than the desktop console
 * it was first to drop onto a line of its own, where "Group by" read as a separate
 * section rather than the last of the filters. Closed, the dropdown is one word wide,
 * the same height as the fields above it, and still says which arrangement is on.
 *
 * The hints are the part a segment never had room for: what each arrangement is FOR,
 * so somebody who has never grouped a table can pick one without trying all four.
 */

const OPTIONS = [
  { value: "none" as const, label: "None", hint: "A flat list, by date." },
  { value: "date" as const, label: "Date", hint: "One section per day." },
  { value: "employee" as const, label: "Employee", hint: "One section per person." },
  { value: "department" as const, label: "Department", hint: "One section per department." },
];

export function GroupByFilter({
  value,
  onChange,
}: {
  value: GroupBy;
  onChange: (value: GroupBy) => void;
}) {
  return (
    <Dropdown
      label="Group by"
      options={OPTIONS}
      value={value}
      onChange={onChange}
      className="min-w-[9rem]"
    />
  );
}

"use client";

/**
 * Whose rows to show — all of them, or one person's.
 *
 * FROM THE ROSTER, not from the rows on screen. Deriving the list from what the table
 * happens to be showing looks tempting and is wrong twice: on a day nobody has punched
 * yet the dropdown would be empty, and the list would change every time the period
 * moved — so an owner who picked somebody in March would find them missing from the
 * control in April, with no way to tell whether that is a filter or a fact about the
 * person.
 *
 * A <select> rather than a search box or a list of chips. A roster is tens of people,
 * not thousands; the native control is one tap on a phone, comes with type-ahead on a
 * keyboard, and needs no code to be accessible.
 */

export interface FilterableEmployee {
  id: string;
  name: string;
  employeeCode: string | null;
}

/** The value meaning "do not filter". Empty string, so it is also the falsy default. */
export const ALL_EMPLOYEES = "";

const field =
  "mt-1 block h-11 w-full border border-line bg-surface px-3 text-body text-ink";
const labelText =
  "block font-mono text-label uppercase tracking-[0.08em] text-ink3";

export function EmployeeFilter({
  employees,
  value,
  onChange,
  loading = false,
}: {
  employees: readonly FilterableEmployee[];
  /** A user id, or ALL_EMPLOYEES. */
  value: string;
  onChange: (value: string) => void;
  loading?: boolean;
}) {
  return (
    <label className="min-w-[12rem]">
      <span className={labelText}>Employee</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        /*
         * Disabled only while the roster is still coming, and never left disabled on an
         * empty list: a company with no approved staff has nothing to filter, and a
         * control that is permanently dead with no explanation reads as broken (§9).
         */
        disabled={loading}
        className={field}
      >
        <option value={ALL_EMPLOYEES}>
          {loading ? "Loading…" : "All employees"}
        </option>
        {employees.map((employee) => (
          <option key={employee.id} value={employee.id}>
            {/* The code alongside the name, because two people can share a name and
                the roster is the only place that disambiguates them. */}
            {employee.employeeCode
              ? `${employee.name} · ${employee.employeeCode}`
              : employee.name}
          </option>
        ))}
      </select>
    </label>
  );
}

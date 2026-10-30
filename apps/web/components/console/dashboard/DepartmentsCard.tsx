"use client";

import { noDepartments, sortDepartments } from "../../../lib/dashboard";
import { bandOf } from "../../../lib/monthCalendar";
import { compact } from "../../../lib/monthCalendar";

/**
 * The roster by department, worst first.
 *
 * The calendar says WHEN attendance dipped; this says WHERE. Sorted by rate ascending so
 * the department that needs a conversation is the first row, not the one an owner has
 * to scan for. The sparkline is the last fourteen days, so a bad week and a bad quarter
 * read differently without a second chart.
 *
 * RENDERS NOTHING when nobody has a department: a one-row table saying "Unassigned
 * 100%" is a table about nothing. The page checks `noDepartments` and leaves the card
 * out rather than drawing it empty.
 */

export interface DepartmentRow {
  name: string | null;
  headcount: number;
  rate: number | null;
  absent: number;
  trend: (number | null)[];
  trendTo: string;
}

const RATE_INK = {
  good: "bg-present-soft/18 text-present",
  fair: "bg-half-soft/18 text-half",
  low: "bg-absent-soft/18 text-absent",
} as const;

export { noDepartments };

export function DepartmentsCard({
  rows,
  multiDay,
  onOpen,
}: {
  rows: readonly DepartmentRow[];
  /** Over a range "Absent" is person-days; on one day it is people. */
  multiDay: boolean;
  /** Opens the absent drawer narrowed to the department. */
  onOpen: (department: string | null) => void;
}) {
  const sorted = sortDepartments(rows);

  return (
    <table className="w-full border-collapse text-body">
      <thead>
        <tr className="border-b border-line font-mono text-label uppercase tracking-[0.08em] text-ink3">
          <th scope="col" className="py-2 pr-3 text-left font-medium">Department</th>
          <th scope="col" className="hidden py-2 pr-3 text-right font-medium sm:table-cell">Staff</th>
          <th scope="col" className="py-2 pr-3 text-right font-medium">In</th>
          <th scope="col" className="py-2 pr-3 text-right font-medium">
            {multiDay ? "Absent days" : "Absent"}
          </th>
          <th scope="col" className="hidden py-2 text-right font-medium md:table-cell">
            14 days
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {sorted.map((row) => {
          const band = row.rate === null ? null : bandOf(row.rate);
          return (
            <tr
              key={row.name ?? "__none"}
              onClick={() => onOpen(row.name)}
              className="cursor-pointer transition-colors duration-micro hover:bg-raised"
            >
              <td className="py-2.5 pr-3">
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpen(row.name);
                  }}
                  className="text-left font-medium text-ink"
                >
                  {row.name ?? <span className="text-ink3">Unassigned</span>}
                </button>
              </td>
              <td className="tnum hidden py-2.5 pr-3 text-right text-ink2 sm:table-cell">
                {compact(row.headcount)}
              </td>
              <td className="py-2.5 pr-3 text-right">
                {row.rate === null || band === null ? (
                  <span className="text-ink3">—</span>
                ) : (
                  <span
                    className={`tnum inline-block rounded-pill px-2 py-0.5 text-label font-semibold ${RATE_INK[band]}`}
                  >
                    {row.rate}%
                  </span>
                )}
              </td>
              <td className="tnum py-2.5 pr-3 text-right text-ink">{compact(row.absent)}</td>
              <td className="hidden py-2.5 text-right md:table-cell">
                <Sparkline values={row.trend} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * Fourteen rates as one line, 0–100 on the y-axis, with a GAP where a day was not
 * judged rather than a drop to zero. The last point carries a dot in its band's colour
 * so the line's end — the most recent day — is the one thing that reads at a glance.
 */
function Sparkline({ values }: { values: readonly (number | null)[] }) {
  const width = 84;
  const height = 24;
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const y = (rate: number) => height - 2 - (rate / 100) * (height - 4);

  // Runs of consecutive judged days, each drawn as its own polyline.
  const runs: string[][] = [];
  let run: string[] = [];
  values.forEach((value, index) => {
    if (value === null) {
      if (run.length > 0) runs.push(run);
      run = [];
      return;
    }
    run.push(`${(index * step).toFixed(1)},${y(value).toFixed(1)}`);
  });
  if (run.length > 0) runs.push(run);

  const lastIndex = values.map((v) => v !== null).lastIndexOf(true);
  const last = lastIndex >= 0 ? values[lastIndex] : null;
  const dot = { good: "text-present", fair: "text-half", low: "text-absent" } as const;

  if (runs.length === 0) {
    return <span className="text-label text-ink3">—</span>;
  }

  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      className="inline-block align-middle text-ink3"
    >
      {runs.map((points, index) => (
        <polyline
          key={index}
          points={points.join(" ")}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ))}
      {last !== null && last !== undefined && (
        <circle
          cx={(lastIndex * step).toFixed(1)}
          cy={y(last).toFixed(1)}
          r="2.5"
          fill="currentColor"
          className={dot[bandOf(last)]}
        />
      )}
    </svg>
  );
}

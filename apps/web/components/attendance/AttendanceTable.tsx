"use client";

import type { DayStatus } from "@liveattendance/shared";
import { StatusChip } from "../ui/primitives";
import { formatDate, weekdayName } from "../../lib/dates";

/**
 * DESIGN_PROMPT.md §4.4 — the attendance table.
 *
 * Two renderings of ONE row list: a real <table> from 768px up, and stacked cards
 * below it. Not a horizontally-scrolling table — an eight-column table on a 360px
 * screen means the reader scrolls right to see the check-out time and loses the name
 * off the left edge, which is exactly the column they needed to keep.
 *
 * Only one of the two is ever in the layout: `hidden` is display:none, so the hidden
 * copy leaves the accessibility tree entirely and nothing is announced twice.
 */

export interface AttendanceRow {
  id: string;
  employeeCode: string | null;
  name: string;
  department?: string | null;
  workDate: string;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  dayStatus: string;
  liveStatus?: string;
  editable?: boolean;
  /** Whether any punch that day left a photograph. Decides the eye's wording only. */
  hasPhoto?: boolean;
  /**
   * A punch outside the fence, or one the server could not check against a template.
   *
   * Surfaced as a mark on the row so an owner scanning a month can see which days are
   * worth opening. It is NOT an accusation and is never rendered as one — an offline
   * punch during a database outage sets it, and that is the system working.
   */
  needsReview?: boolean;
  edited?: { by: string; at: string; reason: string } | null;
}

function isDayStatus(v: string): v is DayStatus {
  return [
    "present",
    "half_day",
    "absent",
    "leave",
    "weekend",
    "holiday",
  ].includes(v);
}

function hours(minutes: number): string {
  return (minutes / 60).toFixed(1);
}

export function AttendanceTable({
  rows,
  formatTime,
  onCorrect,
  onInspect,
  emptyMessage = "No attendance in this range.",
}: {
  rows: readonly AttendanceRow[];
  /** Injected so the caller's company timezone decides the clock, never the browser. */
  formatTime: (iso: string | null) => string;
  onCorrect?: (row: AttendanceRow) => void;
  /** Opens the EyeDialog — the punch photo and where it was taken. */
  onInspect?: (row: AttendanceRow) => void;
  emptyMessage?: string;
}) {
  if (rows.length === 0) {
    return (
      <div className="border border-line/60 bg-surface p-8 text-center">
        <p className="text-body text-ink2">{emptyMessage}</p>
      </div>
    );
  }

  return (
    <>
      {/* ── Desktop: a real table ── */}
      <div className="hidden overflow-hidden border border-line/60 bg-surface md:block">
        <table className="w-full text-body">
          <thead className="bg-raised text-left text-label uppercase tracking-[0.04em] text-ink3">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Date
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                ID
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Name
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                In
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Out
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Day
              </th>
              {/* Numbers are right-aligned so the decimal points line up down the
                  column — with .tnum that makes 8.0 and 11.5 comparable at a glance. */}
              <th scope="col" className="px-4 py-3 text-right font-medium">
                Hrs
              </th>
              <th scope="col" className="px-4 py-3">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => (
              <tr
                key={row.id}
                // A corrected row is tinted, not badged: the owner is scanning for the
                // ones somebody touched, and a tint reads down a column faster.
                className={`transition-colors duration-micro hover:bg-raised ${
                  row.edited ? "bg-absent-soft/12" : ""
                }`}
              >
                <td className="tnum whitespace-nowrap px-4 py-3 text-ink2">
                  {formatDate(row.workDate)}
                  {/* The weekday under the date. An owner reading a month of rows is
                      usually looking for a pattern — the late Mondays, who works
                      Saturdays — and that is unreadable from the number alone. */}
                  <span className="block font-sans text-label text-ink3">
                    {weekdayName(row.workDate)}
                  </span>
                </td>
                <td className="px-4 py-3 font-mono text-mono text-ink3">
                  {row.employeeCode ?? "—"}
                </td>
                <td className="px-4 py-3">
                  <span className="font-medium text-ink">{row.name}</span>
                  {row.edited && (
                    <span
                      className="block text-label text-ink3"
                      title={row.edited.reason}
                    >
                      corrected by {row.edited.by}
                    </span>
                  )}
                </td>
                <td className="tnum px-4 py-3 text-ink2">
                  {formatTime(row.firstIn)}
                </td>
                <td className="tnum px-4 py-3 text-ink2">
                  {formatTime(row.lastOut)}
                </td>
                <td className="px-4 py-3">
                  {isDayStatus(row.dayStatus) ? (
                    <StatusChip status={row.dayStatus} />
                  ) : (
                    <span className="text-ink3">{row.dayStatus}</span>
                  )}
                </td>
                <td className="tnum px-4 py-3 text-right text-ink">
                  {hours(row.workedMinutes)}
                </td>
                <td className="px-4 py-3 text-right">
                  <RowActions
                    row={row}
                    onCorrect={onCorrect}
                    onInspect={onInspect}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* ── Mobile: the same rows, stacked ── */}
      <ul className="space-y-3 md:hidden">
        {rows.map((row) => (
          <li
            key={row.id}
            className={`border border-line/60 bg-surface p-4 ${
              row.edited ? "bg-absent-soft/12" : ""
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-body font-medium text-ink">
                  {row.name}
                </p>
                <p className="tnum text-label text-ink3">
                  {formatDate(row.workDate)} · {weekdayName(row.workDate).slice(0, 3)}
                  {row.employeeCode ? ` · ${row.employeeCode}` : ""}
                </p>
              </div>
              {isDayStatus(row.dayStatus) && (
                <StatusChip status={row.dayStatus} showLabel={false} />
              )}
            </div>

            <dl className="mt-3 grid grid-cols-3 gap-2">
              <Cell label="In" value={formatTime(row.firstIn)} />
              <Cell label="Out" value={formatTime(row.lastOut)} />
              <Cell label="Hours" value={hours(row.workedMinutes)} />
            </dl>

            {row.edited && (
              <p className="mt-2 text-label text-ink3">
                Corrected by {row.edited.by} — {row.edited.reason}
              </p>
            )}

            <div className="mt-3 flex justify-end gap-2">
              <RowActions
                row={row}
                onCorrect={onCorrect}
                onInspect={onInspect}
              />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-label uppercase tracking-[0.04em] text-ink3">
        {label}
      </dt>
      <dd className="tnum text-body text-ink">{value}</dd>
    </div>
  );
}

function RowActions({
  row,
  onCorrect,
  onInspect,
}: {
  row: AttendanceRow;
  onCorrect?: ((row: AttendanceRow) => void) | undefined;
  onInspect?: ((row: AttendanceRow) => void) | undefined;
}) {
  return (
    <span className="inline-flex gap-1">
      {onInspect && (
        <button
          type="button"
          onClick={() => onInspect(row)}
          // 44px tap target even in a 44px table row — §9 does not exempt tables.
          className="btn btn-ghost btn-icon relative"
          aria-label={`View the punch photo and location for ${row.name} on ${formatDate(row.workDate)}`}
          title={
            row.hasPhoto
              ? "See the check-in photo and where it was taken"
              : "See where this punch was taken"
          }
        >
          <span aria-hidden="true">◉</span>
          {/*
           * A dot, not a badge with a count. It means "there is something here worth
           * a look", which is all the row can honestly claim — what it actually is
           * takes the drawer to say, and a red number would read as a verdict.
           */}
          {row.needsReview && (
            <span
              aria-hidden="true"
              className="absolute right-1 top-1 h-1.5 w-1.5 rounded-pill bg-absent"
            />
          )}
        </button>
      )}
      {/*
       * `editable` only decides whether the control is SHOWN. The edit_today_only RLS
       * policy is what actually refuses an old row — hiding the button is a courtesy,
       * not the control.
       */}
      {onCorrect && row.editable && (
        <button
          type="button"
          onClick={() => onCorrect(row)}
          className="btn btn-secondary btn-sm"
        >
          Correct
        </button>
      )}
    </span>
  );
}

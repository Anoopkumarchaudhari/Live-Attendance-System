"use client";

import { Segmented } from "../ui/Segmented";
import { formatDate, weekdayName } from "../../lib/dates";

/**
 * §8.3 — the period control that governs the whole dashboard.
 *
 * Today / Month / Year / Custom, and it resolves to a plain from/to pair because that is
 * what every query underneath already takes. Keeping one period for the entire page
 * rather than one per panel is deliberate: three independent filters produce a screen
 * whose tiles, charts and calendar describe different spans, and nobody can tell which.
 *
 * TODAY IS A MODE, not a shortcut that sets the custom dates. It is the span an owner
 * wants most mornings — who is in — and expressing it as "custom, from today to today"
 * would show two date inputs to answer a question that has no parameters, then leave the
 * control claiming a custom range the moment the day rolls over.
 *
 * The month and year inputs are `type="month"` and a year <select>, not free text —
 * a period is a fixed set of choices, and typing "2026-13" should not be expressible.
 */

export type PeriodMode = "today" | "month" | "year" | "custom";

export interface Period {
  mode: PeriodMode;
  from: string;
  to: string;
}

/** One day, both ends. `today` is the COMPANY's local date, never the browser's. */
export function todayPeriod(today: string): Period {
  return { mode: "today", from: today, to: today };
}

/** Last calendar day of a 'YYYY-MM', in UTC — a calendar fact, not an instant. */
function endOfMonth(month: string): string {
  const [year = "2000", m = "01"] = month.split("-");
  const last = new Date(Date.UTC(Number(year), Number(m), 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, "0")}`;
}

export function monthPeriod(month: string): Period {
  return { mode: "month", from: `${month}-01`, to: endOfMonth(month) };
}

export function yearPeriod(year: string): Period {
  return { mode: "year", from: `${year}-01-01`, to: `${year}-12-31` };
}

/**
 * Which mode a from/to pair IS — the inverse of the four constructors above.
 *
 * The server decides the default span (today for the owner's table, the current month
 * for an employee's own), and the control has to come up showing the mode that span
 * actually is. Hard-coding the client's guess instead means the two drift the moment
 * either default changes: an employee handed a whole month would see "Custom" and two
 * date boxes, which reads as somebody having fiddled with the filter.
 *
 * Reconstruct-and-compare rather than parsing: whatever `monthPeriod` says August is,
 * is what gets recognised as August, so the two can never disagree about February.
 */
export function periodOf(from: string, to: string, today: string): Period {
  // A single day is only "Today" when it IS today; any other one is a custom range
  // that happens to be one day long, and the Today segment would misname it.
  if (from === to) {
    return from === today ? todayPeriod(today) : { mode: "custom", from, to };
  }

  const month = monthPeriod(from.slice(0, 7));
  if (month.from === from && month.to === to) return month;

  const year = yearPeriod(from.slice(0, 4));
  if (year.from === from && year.to === to) return year;

  return { mode: "custom", from, to };
}

const MODES = [
  { value: "today" as const, label: "Today" },
  { value: "month" as const, label: "Month" },
  { value: "year" as const, label: "Year" },
  { value: "custom" as const, label: "Custom" },
];

const field =
  "mt-1 block h-11 w-full border border-line bg-surface px-3 text-body text-ink";
const labelText = "block font-mono text-label uppercase tracking-[0.08em] text-ink3";

export function PeriodFilter({
  period,
  onChange,
  /** Drives the year list, so it never offers a year the company did not exist in. */
  today,
  actions,
}: {
  period: Period;
  onChange: (period: Period) => void;
  today: string;
  /**
   * Buttons that belong beside the filter — a download, usually.
   *
   * Taken as a slot rather than rendered as a sibling of this component: two nested
   * flex-wrap rows wrap independently, so a button placed next to <PeriodFilter />
   * dropped onto its own line as soon as the header narrowed. Inside the same row it
   * wraps with the fields and aligns to their baseline.
   */
  actions?: React.ReactNode;
}) {
  const currentYear = Number(today.slice(0, 4));
  // A short, bounded list: five years back covers every payroll anyone reviews, and
  // next year exists because leave and holidays are filed ahead.
  const years = Array.from({ length: 7 }, (_, i) => String(currentYear + 1 - i));

  return (
    <div className="flex flex-wrap items-end gap-3">
      <Segmented
        label="Period"
        options={MODES}
        value={period.mode}
        onChange={(mode) => {
          if (mode === "today") {
            onChange(todayPeriod(today));
          } else if (mode === "month") {
            onChange(monthPeriod(period.from.slice(0, 7)));
          } else if (mode === "year") {
            onChange(yearPeriod(period.from.slice(0, 4)));
          } else {
            // Custom inherits whatever range is on screen, so switching to it never
            // moves the data — it only unlocks the two ends.
            onChange({ mode: "custom", from: period.from, to: period.to });
          }
        }}
      />

      {/*
       * Today has no input to offer, so it states the date instead of leaving a gap
       * where the other modes put a field. The date is the company's, which is the
       * whole reason it is worth printing — a device in another zone would otherwise
       * leave somebody wondering which "today" the table means.
       */}
      {period.mode === "today" && (
        <p className="min-w-[9rem]">
          <span className={labelText}>Date</span>
          {/* The two date INPUTS below stay on the browser's own ISO value — that is the
              format <input type="date"> requires, and it is never what the user sees:
              the control renders it in their locale. Only this printed one is ours to
              format. */}
          <span className="tnum mt-1 block h-11 rounded-ctl border border-line bg-raised px-3 py-2.5 text-body text-ink2">
            {formatDate(today)}
            <span className="ml-2 text-label text-ink3">
              {weekdayName(today).slice(0, 3)}
            </span>
          </span>
        </p>
      )}

      {period.mode === "month" && (
        <label className="min-w-[10rem]">
          <span className={labelText}>Month</span>
          <input
            type="month"
            value={period.from.slice(0, 7)}
            max={today.slice(0, 7)}
            onChange={(event) => {
              if (event.target.value) onChange(monthPeriod(event.target.value));
            }}
            className={field}
          />
        </label>
      )}

      {period.mode === "year" && (
        <label className="min-w-[8rem]">
          <span className={labelText}>Year</span>
          <select
            value={period.from.slice(0, 4)}
            onChange={(event) => onChange(yearPeriod(event.target.value))}
            className={field}
          >
            {years.map((year) => (
              <option key={year} value={year}>
                {year}
              </option>
            ))}
          </select>
        </label>
      )}

      {period.mode === "custom" && (
        <>
          <label className="min-w-[9rem]">
            <span className={labelText}>From</span>
            <input
              type="date"
              value={period.from}
              max={period.to}
              onChange={(event) => {
                if (event.target.value) {
                  onChange({ ...period, from: event.target.value });
                }
              }}
              className={field}
            />
          </label>
          <label className="min-w-[9rem]">
            <span className={labelText}>To</span>
            <input
              type="date"
              value={period.to}
              min={period.from}
              onChange={(event) => {
                if (event.target.value) {
                  onChange({ ...period, to: event.target.value });
                }
              }}
              className={field}
            />
          </label>
        </>
      )}

      {actions}
    </div>
  );
}

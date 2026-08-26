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
 * Is this range one the server can be asked about?
 *
 * BACKWARDS RANGES ARE A NORMAL KEYSTROKE, not a mistake worth reporting.
 *
 * `<input type="date">` does not wait for you to finish. Each digit that completes a
 * valid date fires a change, so typing "21" into the day box passes through the 2nd on
 * the way to the 21st — and if the other end of the range is already the 21st, that
 * intermediate value is a range that ends before it starts. The page then asked the
 * server about it, the server correctly refused with "the start date must not be after
 * the end date", and the person was told off for typing the first half of a number.
 *
 * There is no fix in the input. Swallowing the intermediate change snaps the box back
 * to its old value, so the second digit can never be typed at all; clamping the other
 * end drags it to the 2nd and silently changes the range they were building.
 *
 * So the value is accepted — the box shows exactly what was typed — and only the QUERY
 * waits. See `periodQuery`.
 */
export function isQueryablePeriod(period: Period | null): boolean {
  return period !== null && period.from <= period.to;
}

/**
 * The `?from=&to=` a page should append — with THREE distinct answers, because the two
 * ways of having no range mean opposite things.
 *
 *   ''    No period chosen yet. Ask with no range at all and let the server pick the
 *         default span; that is how every one of these screens starts, and it is also
 *         where the filter learns which mode to come up in.
 *   null  A range that reads backwards. Ask nothing — `useApi` treats a null path as
 *         "do not fetch", which HOLDS the data already on screen instead of clearing
 *         it, so a half-typed date looks like nothing happening rather than a table
 *         that empties and refills between digits.
 *   ?…    A real range.
 *
 * Collapsing the first two would either suppress the initial load or fire a request for
 * a range the server is obliged to refuse.
 */
export function periodQuery(period: Period | null): string | null {
  if (!period) return '';
  return isQueryablePeriod(period) ? `?from=${period.from}&to=${period.to}` : null;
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
        /*
         * THE TWO ENDS ARE ONE CONTROL, and on a phone they have to look like it.
         *
         * `min-w-[9rem]` on each is enough for a date, and in a wrapping row that meant
         * two full-width lines stacked on top of each other — From above To, reading as
         * two unrelated fields rather than as a range with two ends. Half and half puts
         * them side by side at any phone width, which is both the shape of the thing and
         * one line of vertical space back on a screen that had none to spare.
         *
         * `basis-full` on the pair keeps them together: without it the wrap could break
         * BETWEEN them and put To on the next line beside something else entirely.
         */
        <div className="flex basis-full items-end gap-3 sm:basis-auto">
          <label className="min-w-0 flex-1 sm:min-w-[9rem] sm:flex-none">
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
          <label className="min-w-0 flex-1 sm:min-w-[9rem] sm:flex-none">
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
        </div>
      )}

      {actions}

      {/*
        THE NOTE GOES LAST, AND THAT POSITION IS THE WHOLE OF IT.
        
        While the range reads backwards nothing is fetched, so the table below simply
        does not move — and a screen that ignores you is worse than one that argues. So
        it says why. But `basis-full` forces a line break wherever it sits in a
        flex-wrap row, and sitting next to the date boxes it broke the row THERE:
        Employee and the download button were shoved onto a second line, so a half-typed
        date rearranged the toolbar around it. The controls jumping is a bigger problem
        than the silence it was explaining.
        
        Rendered after everything else, the break falls past the last control instead of
        through the middle of them. Every control keeps its place and a line appears
        underneath, which is the one thing that can be added to a wrapping row without
        moving what is already in it.
        
        A note, not an error: being mid-way through typing a date is not a mistake, and
        it goes on the next keystroke with nothing having gone wrong.
      */}
      {period.mode === "custom" && period.from > period.to && (
        <p className="basis-full text-label text-ink3">
          Showing the previous range until the end date is on or after the start date.
        </p>
      )}
    </div>
  );
}

"use client";

import { monthsOf, squareBand } from "../../../lib/dashboard";
import { viewOf, type CalendarDay } from "../../../lib/monthCalendar";
import { formatDate, weekdayName } from "../../../lib/dates";

/**
 * A year as twelve small months.
 *
 * A 365-cell grid stops being a calendar: it is a ribbon nobody can find a date in.
 * Twelve mini-months keep the shape every wall calendar has, and at this size a day is
 * one coloured square — no number, no bar — because the question a year answers is
 * "which months were bad", not "what happened on the 14th". Opening a month answers
 * the second question with the full calendar.
 *
 * Colour alone would break the §4.3 rule, so every month carries its rate as a
 * number and every square its full sentence on hover and for a screen reader.
 */

/* The dot colours of the month grid, at full strength: a square is a dot that fills. */
const SQUARE: Record<string, string> = {
  good: "bg-present",
  fair: "bg-half",
  low: "bg-absent",
};

/* A good month is simply a month; only the ones that need a look are coloured. */
const MONTH_RATE: Record<string, string> = {
  good: "text-ink2",
  fair: "text-half",
  low: "text-absent",
};

export function YearCalendar({
  days,
  today,
  onPickMonth,
}: {
  days: readonly CalendarDay[];
  today: string;
  /** 'YYYY-MM' — the page switches the period to that month. */
  onPickMonth: (month: string) => void;
}) {
  const months = monthsOf(days, today);

  if (months.length === 0) {
    return <p className="mt-4 text-body text-ink3">No days in this period.</p>;
  }

  return (
    <ul className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
      {months.map((month) => (
        <li key={month.key}>
          <button
            type="button"
            onClick={() => onPickMonth(month.key)}
            aria-label={`${month.title} ${month.key.slice(0, 4)}${
              month.rate === null ? "" : `, ${month.rate}% attendance`
            }. Open the month.`}
            className="block w-full rounded-card border border-line bg-surface p-3 text-left transition-colors duration-micro hover:border-brand-sub/60 hover:bg-raised"
          >
            <span className="flex items-baseline justify-between">
              <span className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
                {month.title}
              </span>
              <span
                className={`tnum text-label font-semibold ${
                  month.band ? MONTH_RATE[month.band] : "text-ink3"
                }`}
              >
                {month.rate === null ? "—" : `${month.rate}%`}
              </span>
            </span>

            <span aria-hidden="true" className="mt-2 grid grid-cols-7 gap-[3px]">
              {Array.from({ length: month.leadingBlanks }, (_, i) => (
                <span key={`blank-${i}`} className="h-2.5 w-2.5" />
              ))}
              {month.days.map((day) => (
                <Square key={day.date} day={day} today={today} />
              ))}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Square({ day, today }: { day: CalendarDay; today: string }) {
  const view = viewOf(day, today);
  const band = squareBand(day, today);
  const fill =
    band
      ? SQUARE[band]
      : view.kind === "holiday"
        ? "bg-holiday/40"
        : view.kind === "weekoff"
          ? "bg-line/40"
          : view.kind === "today"
            ? "ring-1 ring-inset ring-brand bg-surface"
            : "bg-line/40";

  const words =
    view.kind === "holiday"
      ? day.holidayName ?? "Holiday"
      : view.kind === "weekoff"
        ? "week off"
        : view.kind === "upcoming"
          ? "still to come"
          : view.rate === null
            ? "nobody expected"
            : `${view.rate}% in`;

  return (
    <span
      title={`${formatDate(day.date)}, ${weekdayName(day.date)}: ${words}`}
      className={`block h-2.5 w-2.5 rounded-[2px] ${fill}`}
    />
  );
}

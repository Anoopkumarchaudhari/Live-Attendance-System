"use client";

import Link from "next/link";
import type { Route } from "next";
import { formatDate, weekdayName, WEEKDAY_NAMES } from "../../lib/dates";
import {
  bandOf,
  compact,
  shiftMonth,
  viewOf,
  weakestWeekday,
  weekdayRates,
  type CalendarDay,
  type UpcomingItem,
  type UpcomingKind,
} from "../../lib/monthCalendar";
import { AbsentIn, BAR, SplitBar, type Renewal } from "./calendarMarks";

/**
 * What stands beside the calendar grid: the day that was picked, what is coming up, and
 * the one pattern a month of cells holds without saying. Plus the arrows that page it,
 * which both consoles' calendars use.
 */

export function Panel({
  title,
  children,
  className = "",
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-card border border-line/60 bg-raised p-4 ${className}`}>
      <h3 className="text-label font-semibold text-ink2">{title}</h3>
      {children}
    </section>
  );
}

/** "‹ This month ›". */
export function MonthPager({
  month,
  current,
  onMonth,
}: {
  /** 'YYYY-MM' — the month on screen. */
  month: string;
  /** The company's present month: where the middle button goes. */
  current: string;
  onMonth: (month: string) => void;
}) {
  return (
    <div className="flex items-center gap-2 print:hidden">
      <Arrow
        label="Previous month"
        path="M10 3 5 8l5 5"
        onClick={() => onMonth(shiftMonth(month, -1))}
      />
      <button
        type="button"
        className="btn btn-secondary"
        onClick={() => onMonth(current)}
        disabled={month === current}
      >
        This month
      </button>
      <Arrow label="Next month" path="m6 3 5 5-5 5" onClick={() => onMonth(shiftMonth(month, 1))} />
    </div>
  );
}

function Arrow({ label, path, onClick }: { label: string; path: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="flex h-11 w-11 items-center justify-center rounded-ctl border border-line bg-surface text-ink2 transition-colors duration-micro hover:border-brand-sub hover:text-brand-ink"
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
        <path
          d={path}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

/**
 * The picked day, from figures the page already has — no request, so moving from date to
 * date is instant. Who they were is a press further, in the drawer.
 *
 * Wide screens only: below that a press opens the drawer, and this would repeat it.
 */
export function DayPanel({
  day,
  today,
  departments,
  renewals,
  onOpen,
}: {
  day: CalendarDay;
  today: string;
  departments: readonly { name: string; absent: number }[];
  renewals: readonly Renewal[];
  onOpen: () => void;
}) {
  const view = viewOf(day, today);
  const isToday = view.kind === "today";
  const counted = view.kind === "working" || isToday;

  const quiet =
    view.kind === "holiday"
      ? `${day.holidayName ?? "Holiday"}. A company holiday.`
      : view.kind === "weekoff"
        ? "Week off."
        : view.kind === "empty"
          ? "Nobody was on the roster yet."
          : day.leave > 0
            ? `Still to come. ${compact(day.leave)} on approved leave.`
            : "Still to come. Nobody is on leave yet.";

  return (
    <Panel
      title={`${weekdayName(day.date)}, ${formatDate(day.date)}`}
      className="hidden xl:block"
    >
      {counted ? (
        <>
          <p className="mt-2 flex items-baseline gap-2">
            <span className="tnum text-display text-ink">
              {view.rate === null ? "—" : `${view.rate}%`}
            </span>
            <span className="tnum text-label text-ink3">
              {compact(view.attended)} of {compact(view.expected)}{" "}
              {isToday ? "in so far" : "came in"}
            </span>
          </p>
          {!isToday && (
            <div className="mt-2">
              <SplitBar day={day} tall />
            </div>
          )}
          <dl className="mt-3 space-y-1.5 text-label">
            <Line mark="bg-present-soft" label="Present" value={day.present} />
            <Line mark="bg-half-soft" label="Half day" value={day.halfDay} />
            {/* Before the day ends, somebody who has not arrived is not yet absent. */}
            <Line
              mark="bg-absent-soft"
              label={isToday ? "Not in yet" : "Absent"}
              value={isToday ? Math.max(0, view.expected - view.attended) : day.absent}
            />
            <Line mark="bg-leave-soft" label="On leave" value={day.leave} />
            <Line label="Arrived late" value={day.late ?? 0} />
          </dl>
          {!isToday && departments.length > 0 && <AbsentIn departments={departments} />}
        </>
      ) : (
        <p className="mt-2 text-body text-ink2">{quiet}</p>
      )}

      {renewals.map((renewal) => (
        <p
          key={renewal.name}
          className="mt-2 flex items-start gap-2 text-label font-normal text-warn"
        >
          <span aria-hidden="true" className="mt-1 h-2 w-2 shrink-0 rounded-[2px] bg-warn" />
          {renewal.name} {day.date < today ? "expired" : "expires"}
          {renewal.autoRenew ? " (renews by itself)" : ""}
        </p>
      ))}

      {view.kind !== "upcoming" && view.kind !== "empty" && (
        <button type="button" onClick={onOpen} className="btn btn-secondary btn-sm mt-4 w-full">
          See everyone that day
        </button>
      )}
    </Panel>
  );
}

function Line({ mark, label, value }: { mark?: string; label: string; value: number }) {
  return (
    <div className="flex items-center gap-2">
      <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-[2px] ${mark ?? ""}`} />
      <dt className="flex-1 font-normal text-ink2">{label}</dt>
      <dd className="tnum font-semibold text-ink">{compact(value)}</dd>
    </div>
  );
}

const UPCOMING: Record<UpcomingKind, { mark: string; href: string }> = {
  holiday: { mark: "bg-holiday", href: "/owner/holidays" },
  renewal: { mark: "bg-warn", href: "/owner/subscriptions" },
  leave: { mark: "bg-leave", href: "/owner/requests" },
};

/** What is already known about the days ahead, each a way into the screen it belongs to. */
export function ComingUp({
  items,
  linkFor,
}: {
  items: readonly UpcomingItem[];
  /** Null for a screen this account may not open; the line is then plain text. */
  linkFor: (href: string) => string | null;
}) {
  return (
    <Panel title="Coming up">
      {items.length === 0 ? (
        <p className="mt-2 text-label font-normal text-ink3">
          No holidays, leave or renewals ahead.
        </p>
      ) : (
        <ul className="-mx-2 mt-1">
          {items.map((item) => {
            const { mark, href } = UPCOMING[item.kind];
            const to = linkFor(href);
            const row = "flex min-h-[40px] items-center gap-2 rounded-ctl px-2";
            const body = (
              <>
                <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-[2px] ${mark}`} />
                <span className="tnum w-[68px] shrink-0 text-label font-normal text-ink3">
                  {weekdayName(item.date).slice(0, 3)} {formatDate(item.date).slice(0, 5)}
                </span>
                <span className="min-w-0 flex-1 truncate text-label text-ink">{item.text}</span>
              </>
            );
            return (
              <li key={`${item.date}-${item.kind}-${item.text}`}>
                {to ? (
                  <Link
                    href={to as Route}
                    className={`${row} transition-colors duration-micro hover:bg-surface`}
                  >
                    {body}
                  </Link>
                ) : (
                  <span className={row}>{body}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

/** "Are Mondays the problem?" */
export function WeekdayPanel({ days, today }: { days: readonly CalendarDay[]; today: string }) {
  const rates = weekdayRates(days, today);
  if (rates.length < 2) return null;
  const weakest = weakestWeekday(rates);

  return (
    <Panel title="By day of the week">
      <p className="mt-1 text-label font-normal text-ink3">
        {weakest
          ? `${WEEKDAY_NAMES[weakest.weekday] ?? ""}s are lowest, at ${weakest.rate}%.`
          : "No day of the week stands out."}
      </p>
      <dl className="mt-3 space-y-1.5">
        {rates.map((row) => (
          <div key={row.weekday} className="flex items-center gap-2 text-label">
            <dt className="w-8 shrink-0 font-normal text-ink2">
              {WEEKDAY_NAMES[row.weekday]?.slice(0, 3)}
            </dt>
            <dd className="flex flex-1 items-center gap-2">
              <span
                aria-hidden="true"
                className="h-2 flex-1 overflow-hidden rounded-pill bg-line/40"
              >
                <span
                  className={`block h-full rounded-pill ${BAR[bandOf(row.rate)]}`}
                  style={{ width: `${row.rate}%` }}
                />
              </span>
              <span className="tnum w-10 shrink-0 text-right font-semibold text-ink">
                {row.rate}%
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

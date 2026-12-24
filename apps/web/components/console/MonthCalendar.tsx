"use client";

import { useEffect, useRef, useState } from "react";
import { Drawer } from "../ui/Drawer";
import { Skeleton } from "../ui/primitives";
import { authedFetch, formatMoney, formatTime } from "../../lib/useApi";
import { formatDate, weekdayName, weekdayOf, WEEKDAY_NAMES } from "../../lib/dates";
import {
  FAIR_FROM,
  GOOD_FROM,
  bandOf,
  compact,
  summarise,
  upcomingItems,
  viewOf,
  type Band,
  type CalendarDay,
  type DayView,
} from "../../lib/monthCalendar";
import { ComingUp, DayPanel, MonthPager, WeekdayPanel } from "./CalendarPanels";
import { AbsentIn, DOT, RATE_INK, SplitBar, TILE, type Renewal } from "./calendarMarks";

/**
 * DESIGN_PROMPT.md §4.5 / §8.3 — the month calendar, as a wall calendar.
 *
 * A printed wall calendar is the format every Indian office already reads: the month
 * named across the top, Sunday first, the date large enough to find at a glance, and
 * the festival written inside its own cell. The grid follows that.
 *
 * WHAT A DAY LOOKS LIKE. A day is its ATTENDANCE RATE: the share of expected people who
 * came in, as a number on a tile tinted by band, over a bar showing how the day split.
 * The month is read by colour from across the room and by number up close. The rule
 * itself lives in lib/monthCalendar.ts, where it is tested; this file only draws it.
 *
 * THE DAYS AHEAD ARE NOT EMPTY. This used to be a record of the past and a run of blank
 * cells. Approved leave, holidays and the day a subscription runs out are already known,
 * so they are on their dates: a calendar is also the thing an office plans from.
 *
 * THREE LEVELS, COARSEST FIRST — the order an owner actually reads in:
 *
 *   the strip above the grid   how the month went, in four numbers
 *   the grid                   which days were unusual
 *   the panels beside it       the day that was picked, what is coming up, and the weekday
 *                              that is weakest; the drawer behind them names everybody
 *
 * THE ACCESSIBILITY RULE (§4.3) still holds: colour is never the only signal. The rate
 * is printed as a number in every working cell, week offs and festivals carry a word and
 * a hatch or a name, and the full sentence is on each cell's label.
 *
 * Week-offs come from the owner's RULES, not from attendance rows: the markAbsent job
 * deliberately skips week-offs rather than writing rows for them, so a Sunday with
 * nobody punching would otherwise look like an ordinary blank day.
 */

export type { CalendarDay } from "../../lib/monthCalendar";
export { SplitBar } from "./calendarMarks";

export interface DayMember {
  id: string;
  name: string;
  employeeCode: string | null;
  department: string | null;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  dayStatus: string | null;
  /** Arrived after the shift start. The day sheet lists these on their own. */
  isLate?: boolean;
  /** What having no record means for this person on this day — see the API. */
  unrecorded?: "absent" | "leave" | "before_joining" | "upcoming" | null;
  earned: string | null;
}

export interface DayDetail {
  date: string;
  isWeekOff?: boolean;
  holidayName: string | null;
  holidayType: string | null;
  summary: {
    present: number;
    halfDay: number;
    absent: number;
    leave: number;
    noRecord: number;
    payable: string;
  };
  members: DayMember[];
}

const WEEKDAYS = WEEKDAY_NAMES.map((full) => ({ short: full.slice(0, 3), full }));

const BAND_LABEL: Record<Band, string> = {
  good: `${GOOD_FROM}% or more in`,
  fair: `${FAIR_FROM}–${GOOD_FROM - 1}% in`,
  low: `Under ${FAIR_FROM}% in`,
};

const WEEK_OFF_TILE = "hatch border-line/60 bg-raised";
const HOLIDAY_TILE = "border-holiday/45 bg-holiday/18";

function monthTitle(date: string): string {
  return new Date(`${date}T00:00:00Z`)
    .toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
    .toUpperCase();
}

const OFF_DAY = `${WEEK_OFF_TILE} hover:bg-line/20`;

function tileOf(view: DayView): string {
  if (view.band) return TILE[view.band];
  switch (view.kind) {
    case "today":
      // Not judged until it is over: found by its outline, never by a verdict.
      return "border-brand bg-surface ring-1 ring-inset ring-brand hover:bg-raised";
    case "holiday":
      return `${HOLIDAY_TILE} hover:bg-holiday/25`;
    case "weekoff":
      return OFF_DAY;
    default:
      return "border-dashed border-line bg-surface hover:bg-raised";
  }
}

/** The whole cell as one sentence, for a screen reader. */
function sentence(day: CalendarDay, view: DayView, renewals: readonly Renewal[]): string {
  const when = `${formatDate(day.date)}, ${weekdayName(day.date)}`;
  const expiring =
    renewals.length > 0 ? `. ${renewals.map((r) => `${r.name} expires`).join(", ")}` : "";
  if (view.kind === "holiday") return `${when}: ${day.holidayName ?? "Holiday"}${expiring}`;
  if (view.kind === "weekoff") return `${when}: week off${expiring}`;
  if (view.kind === "upcoming") {
    return `${when}: ${day.isWeekOff ? "week off" : "still to come"}${day.leave > 0 ? `, ${day.leave} on leave` : ""}${expiring}`;
  }
  if (view.kind === "empty") return `${when}: nobody on the roster${expiring}`;

  const split = [
    day.present > 0 ? `${day.present} present` : "",
    day.halfDay > 0 ? `${day.halfDay} half day` : "",
    // Today's rows read "absent" until somebody arrives, which is not what a reader hears.
    day.absent > 0 && view.kind !== "today" ? `${day.absent} absent` : "",
    day.leave > 0 ? `${day.leave} on leave` : "",
    day.late ? `${day.late} late` : "",
  ].filter(Boolean);

  const head =
    view.kind === "today"
      ? `${view.attended} of ${view.expected} in so far`
      : `${view.attended} of ${view.expected} in${view.rate === null ? "" : `, ${view.rate}%`}`;

  return `${when}: ${head}${split.length > 0 ? `. ${split.join(", ")}` : ""}${expiring}`;
}

/** The two or three departments with the most absences on a day. */
export type TopDepartments = ReadonlyMap<string, readonly { name: string; absent: number }[]>;

export function MonthCalendar({
  days,
  timezone,
  today,
  topDepartments,
  renewals = [],
  holidays = [],
  onMonth,
  linkFor = (href) => href,
}: {
  days: CalendarDay[];
  topDepartments?: TopDepartments | undefined;
  /** Subscriptions running out on these dates. Empty for a delegate without that screen. */
  renewals?: readonly Renewal[];
  /** The next few holidays, which may be past the end of the month on screen. */
  holidays?: readonly { date: string; name: string }[];
  /** 'YYYY-MM' — draws the arrows beside the month's name. Left out, there are none. */
  onMonth?: (month: string) => void;
  /** Null for a screen this account may not open; the line is then plain text. */
  linkFor?: (href: string) => string | null;
  /**
   * The company's zone. Required, not defaulted: a punch shown in UTC is off by five
   * and a half hours for every Indian company, and a silent default is exactly how
   * that ships unnoticed.
   */
  timezone: string;
  /**
   * The company's LOCAL date, from the server. It decides which cell is today and which
   * are still to come — and a browser abroad must not be the one to say, or an owner
   * travelling would see tomorrow's cell judged as a day nobody turned up to.
   */
  today: string;
}) {
  /** The day whose record is open in the drawer. */
  const [opened, setOpened] = useState<string | null>(null);
  /** The day the panel beside the grid is about. Null until one is picked. */
  const [picked, setPicked] = useState<string | null>(null);

  if (days.length === 0) {
    return <p className="mt-4 text-body text-ink3">No days in this period.</p>;
  }

  /*
   * THE PANEL IS NEVER EMPTY: today when the month has one, and otherwise the last day
   * of it that has happened. A pick from another month is ignored rather than cleared,
   * so paging back to it finds it again.
   */
  const pickedDay =
    days.find((day) => day.date === picked) ??
    days.find((day) => day.date === today) ??
    [...days].reverse().find((day) => day.date < today) ??
    days[0];

  /*
   * ON A WIDE SCREEN A PRESS FILLS THE PANEL; on a narrow one there is no panel beside
   * the grid to fill, so the same press opens the day's record over the calendar.
   */
  const pick = (date: string) => {
    setPicked(date);
    if (!window.matchMedia("(min-width: 1280px)").matches) setOpened(date);
  };

  /*
   * Split into calendar months so a year-long or cross-month filter still renders as
   * months rather than one 365-cell ribbon that no longer reads as a calendar.
   */
  const months = new Map<string, CalendarDay[]>();
  for (const day of days) {
    const key = day.date.slice(0, 7);
    const list = months.get(key) ?? [];
    list.push(day);
    months.set(key, list);
  }

  const byDate = new Map<string, Renewal[]>();
  for (const renewal of renewals) {
    byDate.set(renewal.date, [...(byDate.get(renewal.date) ?? []), renewal]);
  }

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_288px]">
      <div className="min-w-0">
        <div className="space-y-10">
          {[...months.entries()].map(([key, monthDays]) => (
            <MonthGrid
              key={key}
              days={monthDays}
              today={today}
              picked={pickedDay?.date ?? null}
              onSelect={pick}
              topDepartments={topDepartments}
              renewals={byDate}
              // Several months on screen have no single "next" to go to.
              onMonth={months.size === 1 ? onMonth : undefined}
            />
          ))}
        </div>
        <Legend renewals={renewals.length > 0} />
      </div>

      <aside className="grid grid-cols-1 content-start gap-4 print:hidden md:grid-cols-2 xl:grid-cols-1">
        {pickedDay && (
          <DayPanel
            day={pickedDay}
            today={today}
            departments={topDepartments?.get(pickedDay.date) ?? []}
            renewals={byDate.get(pickedDay.date) ?? []}
            onOpen={() => setOpened(pickedDay.date)}
          />
        )}
        <ComingUp items={upcomingItems({ days, holidays, renewals }, today)} linkFor={linkFor} />
        <WeekdayPanel days={days} today={today} />
      </aside>

      <DayDrawer date={opened} timezone={timezone} onClose={() => setOpened(null)} />
    </div>
  );
}

function MonthGrid({
  days,
  today,
  picked,
  onSelect,
  topDepartments,
  renewals,
  onMonth,
}: {
  days: CalendarDay[];
  today: string;
  picked: string | null;
  onSelect: (date: string) => void;
  topDepartments?: TopDepartments | undefined;
  renewals: ReadonlyMap<string, readonly Renewal[]>;
  onMonth?: ((month: string) => void) | undefined;
}) {
  /*
   * ONE TAB STOP, ARROW KEYS BETWEEN DAYS. Thirty-one buttons in the tab order is
   * thirty-one presses to get past the calendar; a roving tabindex makes the grid one
   * stop, and the arrows move the way the eye does — left and right along the week,
   * up and down between weeks, Home and End to the week's ends. Today is where the
   * stop lands first when the month has one.
   */
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [stop, setStop] = useState(() => {
    const index = days.findIndex((day) => day.date === today);
    return index >= 0 ? index : 0;
  });
  const focused = Math.min(stop, days.length - 1);
  // The hover card: which day, and where its cell is on screen.
  const [hover, setHover] = useState<{ date: string; rect: DOMRect } | null>(null);
  /*
   * EIGHTY MILLISECONDS BEFORE IT SHOWS. Sweeping the pointer across a week used to
   * open and close seven cards on the way; a card that waits for the pointer to settle
   * appears only where it stops. Leaving a cell clears at once.
   */
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Paging the month unmounts the grid under the pointer; the card must not outlive it.
  useEffect(
    () => () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    },
    [],
  );
  const hoverAt = (date: string, rect: DOMRect | null) => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    if (!rect) {
      setHover(null);
      return;
    }
    hoverTimer.current = setTimeout(() => setHover({ date, rect }), 80);
  };

  const first = days[0];
  if (!first) return null;

  // Blank cells so the first day lands under its real weekday column.
  const leadingBlanks = weekdayOf(first.date);
  const summary = summarise(days, today);

  const move = (event: React.KeyboardEvent) => {
    const last = days.length - 1;
    const column = (leadingBlanks + focused) % 7;
    let next: number | null = null;
    switch (event.key) {
      case "ArrowRight": next = Math.min(last, focused + 1); break;
      case "ArrowLeft": next = Math.max(0, focused - 1); break;
      case "ArrowDown": next = Math.min(last, focused + 7); break;
      case "ArrowUp": next = Math.max(0, focused - 7); break;
      case "Home": next = Math.max(0, focused - column); break;
      case "End": next = Math.min(last, focused + (6 - column)); break;
      default: return;
    }
    event.preventDefault();
    setStop(next);
    buttons.current[next]?.focus();
  };

  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-display text-display font-bold uppercase tracking-tight text-brand-ink">
          {monthTitle(first.date)}
        </h3>
        {onMonth && (
          <MonthPager
            month={first.date.slice(0, 7)}
            current={today.slice(0, 7)}
            onMonth={onMonth}
          />
        )}
      </div>

      {/*
       * THE MONTH BEFORE THE DAYS. An owner opening this wants to know how it went
       * before they want to know about the 14th, and the grid alone made them add it up
       * by eye. The same joined-cell sheet as every other summary in the console.
       */}
      <dl className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line/60 sm:grid-cols-4">
        <Stat
          label="Attendance"
          value={summary.rate === null ? "—" : `${summary.rate}%`}
          dot={summary.rate === null ? null : bandOf(summary.rate)}
          note={`Over ${summary.workingDays} working ${summary.workingDays === 1 ? "day" : "days"}`}
        />
        <Stat
          label="Absences"
          value={compact(summary.absences)}
          // Person-days, said in a way that does not need the word.
          note={
            summary.leave > 0
              ? `Days missed · ${compact(summary.leave)} on leave`
              : "Days missed, all staff"
          }
        />
        <Stat label="Late arrivals" value={compact(summary.late)} note="After the shift start" />
        {summary.lowest ? (
          <div className="bg-surface p-3">
            <dt className="text-label text-ink3">Lowest day</dt>
            <dd className="tnum mt-1 flex items-center gap-2 text-h1 font-semibold text-ink">
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-pill ${DOT[bandOf(summary.lowest.rate)]}`}
              />
              {summary.lowest.rate}%
            </dd>
            <dd className="mt-0.5 text-label">
              {/*
               * A BUTTON, because this is the answer to "where do I look first" and the
               * next thing anybody does with that answer is open the day.
               */}
              <button
                type="button"
                onClick={() => summary.lowest && onSelect(summary.lowest.date)}
                className="tnum text-brand-ink underline underline-offset-2 hover:no-underline"
              >
                {weekdayName(summary.lowest.date).slice(0, 3)} {formatDate(summary.lowest.date)}
              </button>
            </dd>
          </div>
        ) : (
          <Stat label="Lowest day" value="—" note="Needs two working days" />
        )}
      </dl>

      <div
        role="group"
        aria-label={`${monthTitle(first.date)}, one cell per day`}
        onKeyDown={move}
        className="mt-4 grid grid-cols-7 gap-1 sm:gap-1.5"
      >
        {WEEKDAYS.map((weekday, index) => (
          <div
            key={weekday.full}
            className={`pb-1 text-center font-display text-label font-semibold uppercase tracking-wide ${
              // Sunday and Saturday named in their own colours, the way a wall
              // calendar prints them. This is the weekday HEADING, not the day's
              // state — a Saturday the company works is still headed Saturday.
              index === 0 ? "text-absent" : index === 6 ? "text-brand-ink" : "text-ink2"
            }`}
          >
            <span aria-hidden="true">{weekday.short}</span>
            <span className="sr-only">{weekday.full}</span>
          </div>
        ))}

        {Array.from({ length: leadingBlanks }, (_, i) => (
          <div key={`blank-${i}`} aria-hidden="true" />
        ))}

        {days.map((day, index) => (
          <DayCell
            key={day.date}
            day={day}
            today={today}
            renewals={renewals.get(day.date) ?? []}
            picked={day.date === picked}
            onSelect={onSelect}
            tabIndex={index === focused ? 0 : -1}
            buttonRef={(element) => {
              buttons.current[index] = element;
            }}
            onFocus={() => setStop(index)}
            onHover={(rect) => hoverAt(day.date, rect)}
          />
        ))}
      </div>

      {hover && (
        <HoverCard
          day={days.find((day) => day.date === hover.date)}
          today={today}
          rect={hover.rect}
          departments={topDepartments?.get(hover.date) ?? []}
        />
      )}
    </section>
  );
}

/**
 * The day's counts and the departments it hit hardest, beside the cell the pointer is
 * on. Desktop only — a phone opens the drawer with a tap and has no pointer to rest.
 *
 * FIXED, NOT ABSOLUTE: positioned against the viewport so nothing the grid sits in can
 * clip it. It flips to the cell's right edge near the window's edge so it never leaves
 * the screen, carries a caret pointing at its cell, and takes no pointer events, so
 * moving onto it ends the hover cleanly.
 */
function HoverCard({
  day,
  today,
  rect,
  departments,
}: {
  day: CalendarDay | undefined;
  today: string;
  rect: DOMRect;
  departments: readonly { name: string; absent: number }[];
}) {
  if (!day) return null;
  const view = viewOf(day, today);
  if (view.kind !== "working") return null;

  const flip = typeof window !== "undefined" && rect.left + 232 > window.innerWidth - 16;
  const style: React.CSSProperties = {
    top: rect.bottom + 8,
    ...(flip ? { right: window.innerWidth - rect.right } : { left: rect.left }),
  };

  return (
    <div
      aria-hidden="true"
      style={style}
      className="menu-enter pointer-events-none fixed z-40 hidden w-56 rounded-card border border-line bg-surface p-3 shadow-lift lg:block"
    >
      {/* The caret: a rotated square tucked under the card's top edge. */}
      <span
        className={`absolute -top-[6px] h-3 w-3 rotate-45 border-l border-t border-line bg-surface ${
          flip ? "right-4" : "left-4"
        }`}
      />
      <p className="tnum text-label font-semibold text-ink">
        {formatDate(day.date)} · {weekdayName(day.date).slice(0, 3)}
        <span className="ml-2 font-normal text-ink3">
          {compact(view.attended)} of {compact(view.expected)} in
        </span>
      </p>
      {/* One line, the letters in their own inks: the same P/H/A/L every chip uses. */}
      <p className="tnum mt-1.5 text-label text-ink3">
        <Letter ink="text-present" letter="P" value={day.present} />
        {" · "}
        <Letter ink="text-half" letter="H" value={day.halfDay} />
        {" · "}
        <Letter ink="text-absent" letter="A" value={day.absent} />
        {" · "}
        <Letter ink="text-leave" letter="L" value={day.leave} />
      </p>
      {departments.length > 0 && <AbsentIn departments={departments} />}
    </div>
  );
}

function Letter({ ink, letter, value }: { ink: string; letter: string; value: number }) {
  return (
    <>
      <span className={`font-mono font-semibold ${ink}`}>{letter}</span>{" "}
      <span className="font-semibold text-ink">{value}</span>
    </>
  );
}

function Stat({
  label,
  value,
  note,
  dot = null,
}: {
  label: string;
  value: string;
  note: string;
  /** A band dot before the value, so the strip and the grid share one vocabulary. */
  dot?: Band | null;
}) {
  return (
    <div className="bg-surface p-3">
      <dt className="text-label text-ink3">{label}</dt>
      <dd className="tnum mt-1 flex items-center gap-2 text-h1 font-semibold text-ink">
        {dot && (
          <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-pill ${DOT[dot]}`} />
        )}
        {value}
      </dd>
      <dd className="tnum mt-0.5 text-label font-normal text-ink3">{note}</dd>
    </div>
  );
}

function DayCell({
  day,
  today,
  renewals,
  picked,
  onSelect,
  tabIndex,
  buttonRef,
  onFocus,
  onHover,
}: {
  day: CalendarDay;
  today: string;
  renewals: readonly Renewal[];
  /** The day the panel is showing. */
  picked: boolean;
  onSelect: (date: string) => void;
  tabIndex: number;
  buttonRef: (element: HTMLButtonElement | null) => void;
  onFocus: () => void;
  /** The cell's box while the pointer is on it; null when it leaves. */
  onHover: (rect: DOMRect | null) => void;
}) {
  const view = viewOf(day, today);
  const isToday = view.kind === "today";
  const counted = view.kind === "working" || isToday;
  const quiet = view.kind === "upcoming" || view.kind === "empty" || view.kind === "weekoff";
  const planned = view.kind === "upcoming" && day.leave > 0;
  // Next Sunday is a week off already: it says so, and is hatched, before it arrives.
  const off = view.kind === "weekoff" || (view.kind === "upcoming" && day.isWeekOff);
  const date = Number(day.date.slice(-2));

  return (
    <button
      ref={buttonRef}
      type="button"
      tabIndex={tabIndex}
      onClick={() => onSelect(day.date)}
      onFocus={onFocus}
      onMouseEnter={(event) => onHover(event.currentTarget.getBoundingClientRect())}
      onMouseLeave={() => onHover(null)}
      // aria-label carries the whole cell, because the visible content is a few
      // numbers and reads as gibberish out of context.
      aria-label={sentence(day, view, renewals)}
      aria-current={isToday ? "date" : undefined}
      className={`flex min-h-[68px] w-full min-w-0 flex-col overflow-hidden rounded-ctl border p-1 text-left transition-colors duration-micro sm:min-h-[104px] sm:p-2 ${off ? OFF_DAY : tileOf(view)} ${
        // The pick is an outline OUTSIDE the tile, so it never hides the tile's own edge —
        // and only where there is a panel beside the grid for it to be about.
        picked ? "xl:outline xl:outline-2 xl:outline-offset-1 xl:outline-brand" : ""
      }`}
    >
      <span className="flex w-full items-start justify-between gap-1">
        {isToday ? (
          <span className="tnum flex h-6 min-w-[24px] items-center justify-center rounded-pill bg-brand px-1 font-display text-body font-bold leading-none text-on-brand sm:h-8 sm:min-w-[32px] sm:text-[20px]">
            {date}
          </span>
        ) : (
          <span
            className={`tnum font-display text-body font-bold leading-none sm:text-[22px] ${
              quiet ? "text-ink3" : "text-ink"
            }`}
          >
            {date}
          </span>
        )}
        {isToday && (
          <span className="hidden text-[11px] font-semibold leading-none text-brand-ink sm:inline">
            Today
          </span>
        )}
        {off && (
          // No room beside the date on a phone, where the hatching and the key say it.
          <span className="hidden text-[11px] leading-none text-ink3 sm:inline">Off</span>
        )}
        {view.kind === "working" && (day.late ?? 0) > 0 && (
          <span className="tnum hidden text-[11px] leading-none text-ink3 sm:inline">
            {compact(day.late ?? 0)} late
          </span>
        )}
      </span>

      {view.kind === "holiday" && (
        <span className="mt-1 line-clamp-2 w-full break-words text-[9px] font-semibold leading-tight text-holiday sm:mt-1.5 sm:line-clamp-3 sm:text-label">
          {day.holidayName}
        </span>
      )}

      {/* Already agreed to: who will not be here. The one thing a future day can say. */}
      {planned && (
        <span className="tnum mt-auto text-[10px] font-medium leading-tight text-leave sm:text-label">
          <span className="sm:hidden">L {compact(day.leave)}</span>
          <span className="hidden sm:inline">{compact(day.leave)} on leave</span>
        </span>
      )}

      {counted && (
        <span className="mt-auto block w-full">
          {/* The one thing the cell is for. A number, so it survives without colour. */}
          <span
            className={`tnum block text-label font-semibold leading-tight sm:text-[17px] ${
              view.band ? RATE_INK[view.band] : "text-ink"
            }`}
          >
            {view.rate === null ? "—" : `${view.rate}%`}
          </span>
          {/*
           * TODAY GETS A PROGRESS RAIL, NOT A SPLIT. Until the day ends, what is true is
           * how many are in; the rest is simply not known yet.
           */}
          <span className="mt-1 block sm:mt-1.5">
            {isToday ? (
              <span
                aria-hidden="true"
                className="block h-1.5 w-full overflow-hidden rounded-pill bg-line/60"
              >
                <span
                  className="block h-full bg-present-soft"
                  style={{ width: `${view.rate ?? 0}%` }}
                />
              </span>
            ) : (
              <SplitBar day={day} />
            )}
          </span>
        </span>
      )}

      {renewals.length > 0 && (
        <span
          className={`flex w-full items-center gap-1 ${counted || planned ? "mt-1" : "mt-auto"}`}
        >
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-[2px] bg-warn" />
          <span className="hidden min-w-0 truncate text-[11px] font-medium leading-tight text-warn sm:block">
            {renewals.length === 1 ? renewals[0]?.name : `${renewals.length} expire`}
          </span>
        </span>
      )}
    </button>
  );
}

function Legend({ renewals }: { renewals: boolean }) {
  /* Each key is a tile in miniature, from the same table the tiles use. */
  const tile = "block h-4 w-5 rounded-[4px] border";
  /*
   * The explanation is behind an "i" rather than printed under the key on every load:
   * it is read once, and after that it was two lines of space between the calendar and
   * whatever came next.
   */
  const [explained, setExplained] = useState(false);
  return (
    <div className="mt-4 space-y-2 print:hidden">
      <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 text-label font-normal text-ink2">
        {(["good", "fair", "low"] as const).map((band) => (
          <li key={band} className="flex items-center gap-2">
            <span aria-hidden="true" className={`${tile} ${TILE[band]}`} />
            {BAND_LABEL[band]}
          </li>
        ))}
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className={`${tile} ${WEEK_OFF_TILE}`} />
          Week off
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className={`${tile} ${HOLIDAY_TILE}`} />
          Holiday
        </li>
        {renewals && (
          <li className="flex items-center gap-2">
            <span aria-hidden="true" className="h-2 w-2 rounded-[2px] bg-warn" />
            Subscription expires
          </li>
        )}
        <li>
          <button
            type="button"
            onClick={() => setExplained((was) => !was)}
            aria-expanded={explained}
            aria-controls="calendar-legend-note"
            aria-label="What the colours mean"
            className={`flex h-6 w-6 items-center justify-center rounded-pill border text-[11px] font-semibold transition-colors duration-micro ${
              explained
                ? "border-brand bg-brand-wash text-brand-ink"
                : "border-line text-ink3 hover:text-ink"
            }`}
          >
            i
          </button>
        </li>
      </ul>
      {explained && (
        <p
          id="calendar-legend-note"
          className="menu-enter max-w-3xl text-label font-normal text-ink3"
        >
          A day&rsquo;s number is the share of expected staff who came in; people on approved
          leave are not counted against it. The bar under it is the same day split into
          present, half day, leave and absent. Today is not coloured until it is over. Select
          any date for that day&rsquo;s record, or move between days with the arrow keys.
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The drawer
// ---------------------------------------------------------------------------

/** How one person's day reads in the list: a letter, a word and its two colours. */
export interface Chip {
  letter: string;
  label: string;
  /** Tint and ink, both written out for Tailwind. Empty for the muted, uncoloured ones. */
  tone: string;
}

const CHIP: Record<string, Chip> = {
  present: { letter: "P", label: "Present", tone: "bg-present-soft/18 text-present" },
  half_day: { letter: "H", label: "Half day", tone: "bg-half-soft/18 text-half" },
  absent: { letter: "A", label: "Absent", tone: "bg-absent-soft/18 text-absent" },
  leave: { letter: "L", label: "Leave", tone: "bg-leave-soft/18 text-leave" },
  weekend: { letter: "W", label: "Week off", tone: "bg-weekoff/18 text-ink2" },
  holiday: { letter: "F", label: "Holiday", tone: "bg-holiday/18 text-holiday" },
};

const MUTED = "bg-raised text-ink3";

/**
 * What to call somebody's day.
 *
 * THE ROW WHERE THERE IS ONE; WHAT ITS ABSENCE MEANS WHERE THERE IS NOT. The list used
 * to read "Nothing recorded" beside anybody without a row, and left the owner to work
 * out which of three things that was. The server now says (`unrecorded`), and this
 * says it back: an expected person with no punch is ABSENT, and is drawn exactly like
 * one the nightly job has already written down — because by tonight they will be.
 */
export function chipFor(member: DayMember, day: DayDetail): Chip {
  if (member.dayStatus) {
    return CHIP[member.dayStatus] ?? { letter: "·", label: member.dayStatus, tone: MUTED };
  }
  if (member.unrecorded === "absent" && CHIP.absent) return CHIP.absent;
  if (member.unrecorded === "leave" && CHIP.leave) return CHIP.leave;
  if (member.unrecorded === "before_joining") {
    return { letter: "–", label: "Not joined yet", tone: MUTED };
  }
  if (member.unrecorded === "upcoming") return { letter: "·", label: "Still to come", tone: MUTED };
  if (day.holidayName && CHIP.holiday) return CHIP.holiday;
  if (day.isWeekOff && CHIP.weekend) return CHIP.weekend;
  return { letter: "·", label: "No record", tone: MUTED };
}

/**
 * One day's record, fetched when a cell is opened rather than shipped with the whole
 * month: a year-wide filter would otherwise carry every employee's row for 365 days
 * into the first paint.
 */
function DayDrawer({
  date,
  timezone,
  onClose,
}: {
  date: string | null;
  timezone: string;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<DayDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!date) return;
    // Cleared on every open, so the previous day's people are never shown under the
    // new day's heading while the fetch is in flight.
    setDetail(null);
    setError(null);
    let cancelled = false;

    void authedFetch<DayDetail>(`/owner/dashboard/day/${date}`)
      .then((result) => {
        if (!cancelled) setDetail(result);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load that day.");
      });

    return () => {
      cancelled = true;
    };
  }, [date]);

  return (
    <Drawer
      open={date !== null}
      onClose={onClose}
      // The heading names the weekday as well as the date. Half of what an owner opens a
      // cell to check — an absence, a late start — only means something once they know
      // whether it was a Monday or a Saturday.
      title={date ? `${formatDate(date)} · ${weekdayName(date)}` : ""}
    >
      {error && (
        <p role="alert" className="text-body text-absent">
          {error}
        </p>
      )}

      {!detail && !error && (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-10" />
          ))}
          <span role="status" className="sr-only">
            Loading…
          </span>
        </div>
      )}

      {detail && <DayRecord detail={detail} timezone={timezone} />}
    </Drawer>
  );
}

function DayRecord({ detail, timezone }: { detail: DayDetail; timezone: string }) {
  const { summary } = detail;
  const attended = summary.present + summary.halfDay;
  const expected = attended + summary.absent;
  const rate = expected > 0 ? Math.round((attended / expected) * 100) : null;

  return (
    <>
      {(detail.holidayName || detail.isWeekOff) && (
        <p
          className={`mb-4 inline-flex items-center gap-1.5 rounded-pill border border-line px-2 py-0.5 text-label font-medium ${
            detail.holidayName ? "bg-holiday/18 text-holiday" : "bg-weekoff/18 text-ink2"
          }`}
        >
          <span aria-hidden="true">{detail.holidayName ? "F" : "W"}</span>
          {detail.holidayName ?? "Week off"}
        </p>
      )}

      {/*
       * The day's headline, in the cell's own terms: the same rate, said in full, over
       * the same bar. Somebody who clicked a cell that read 75% lands on "75%".
       */}
      {expected > 0 && (
        <div className="mb-4 rounded-card border border-line bg-raised p-4">
          <div className="flex items-baseline justify-between gap-3">
            <span className="tnum text-kpi text-ink">{rate}%</span>
            <span className="tnum text-body text-ink2">
              <span className="font-semibold text-ink">{attended}</span> of {expected} came in
            </span>
          </div>
          <div className="mt-3">
            <SplitBar
              tall
              day={{
                date: detail.date,
                present: summary.present,
                halfDay: summary.halfDay,
                absent: summary.absent,
                leave: summary.leave,
                isWeekOff: false,
                holidayName: null,
              }}
            />
          </div>
        </div>
      )}

      {/* The summary §8.3 asks for, in the console's joined-cell grid. */}
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line/60">
        <Cell label="Present" value={summary.present} ink="text-present" />
        <Cell label="Half day" value={summary.halfDay} ink="text-half" />
        <Cell label="Absent" value={summary.absent} ink="text-absent" />
        <Cell label="Leave" value={summary.leave} ink="text-leave" />
        <div className="col-span-2 bg-surface p-3">
          <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">
            Payable for the day
          </dt>
          <dd className="tnum mt-1 text-kpi text-ink">{formatMoney(summary.payable)}</dd>
        </div>
      </dl>

      <ul className="mt-5 divide-y divide-line">
        {detail.members.map((member) => {
          const chip = chipFor(member, detail);
          return (
            <li key={member.id} className="flex items-center justify-between gap-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-body font-medium text-ink">{member.name}</p>
                <p className="text-label text-ink3">
                  {member.employeeCode ?? "—"}
                  {member.department ? ` · ${member.department}` : ""}
                </p>
              </div>
              <div className="shrink-0 text-right">
                {/* A letter beside the word, so the status reads without its colour. */}
                <span
                  className={`inline-flex items-center gap-1.5 rounded-pill px-2 py-0.5 text-label font-medium ${chip.tone}`}
                >
                  <span aria-hidden="true" className="font-semibold">
                    {chip.letter}
                  </span>
                  {chip.label}
                </span>
                {(member.firstIn || member.earned) && (
                  <p className="tnum mt-1 text-label text-ink3">
                    {/* Shown only when there IS a time — a day with no punch has none,
                        and a zero would read as midnight. */}
                    {member.firstIn ? formatTime(member.firstIn, timezone) : ""}
                    {member.lastOut ? ` → ${formatTime(member.lastOut, timezone)}` : ""}
                    {member.earned
                      ? `${member.firstIn ? " · " : ""}${formatMoney(member.earned)}`
                      : ""}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {detail.members.length === 0 && (
        <p className="mt-4 text-body text-ink2">Nobody is on the roster yet.</p>
      )}
    </>
  );
}

function Cell({ label, value, ink }: { label: string; value: number; ink: string }) {
  return (
    <div className="bg-surface p-3">
      <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">{label}</dt>
      <dd className={`tnum mt-1 text-h1 font-semibold ${ink}`}>{value}</dd>
    </div>
  );
}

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
  shares,
  summarise,
  viewOf,
  type Band,
  type CalendarDay,
  type DayView,
} from "../../lib/monthCalendar";

/**
 * DESIGN_PROMPT.md §4.5 / §8.3 — the month calendar, as a wall calendar.
 *
 * A printed wall calendar is the format every Indian office already reads: the month
 * named across the top, Sunday first, the date large enough to find at a glance, and
 * the festival written inside its own cell. This follows that, because the owner's
 * question is "what happened on the 14th" and the answer has to be findable without
 * decoding a legend first.
 *
 * WHAT A CELL SAYS, AND WHY IT CHANGED. Each day used to take the colour of the worst
 * thing on it — one absence made it red — with a row of tiny counts underneath. Past a
 * handful of staff that is a month of red cells that all look alike. A day is now its
 * ATTENDANCE RATE: the share of expected people who came in, as a number in the cell, a
 * colour band behind it, and a bar showing how the day split. The rule itself lives in
 * lib/monthCalendar.ts, where it is tested; this file only draws it.
 *
 * THREE LEVELS, COARSEST FIRST — the order an owner actually reads in:
 *
 *   the strip above the grid   how the month went, in four numbers
 *   the grid                   which days were unusual
 *   the drawer                 who, on the day they opened
 *
 * THE ACCESSIBILITY RULE (§4.3) still holds: colour is never the only signal. The rate
 * is printed as a number in every working cell, week offs and festivals carry a letter
 * and a hatch or a name, and the full sentence is on each cell's label. The band is
 * reinforcement for the eye, not the message.
 *
 * Week-offs come from the owner's RULES, not from attendance rows: the markAbsent job
 * deliberately skips week-offs rather than writing rows for them, so a Sunday with
 * nobody punching would otherwise look like an ordinary blank day.
 */

export type { CalendarDay } from "../../lib/monthCalendar";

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

function monthTitle(date: string): string {
  return new Date(`${date}T00:00:00Z`)
    .toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
    .toUpperCase();
}

/**
 * THE MARKS A JUDGED DAY WEARS — and, deliberately, how few of them there are.
 *
 * A cell used to carry five readings of one fact: a tinted fill, a coloured border, a
 * percentage pill, a split bar and a count. For a company whose bad days outnumber its
 * good ones that painted the month as one slab of red with nothing to look at first.
 * The sheet is calm now and the exceptions are loud: a good day is a clean cell with a
 * green dot, a fair day adds an amber rail on its left edge, and only a low day takes a
 * wash — so the days that stand out are the days that were unusual, which is the whole
 * point of colouring anything.
 *
 * BORDERS ARE HAIRLINES, ALWAYS. The ruled sheet is the calendar; band colour never
 * touches the grid. Written out in full: Tailwind only emits a class it can find as a
 * literal string.
 */
const DOT: Record<Band, string> = {
  good: "bg-present",
  fair: "bg-half",
  low: "bg-absent",
};

/** The 3px rail on a cell's left edge. A good day has none: nothing is wrong with it. */
const RAIL: Partial<Record<Band, string>> = {
  fair: "bg-half",
  low: "bg-absent",
};

const BAND_LABEL: Record<Band, string> = {
  good: `${GOOD_FROM}% or more in`,
  fair: `${FAIR_FROM}–${GOOD_FROM - 1}% in`,
  low: `Under ${FAIR_FROM}% in`,
};

interface Marks {
  /** The cell's background, with its hover. Only a low day is washed. */
  wash: string;
  /** The left rail's colour, or null for no rail. */
  rail: string | null;
  /** The top-right dot's colour, or null. */
  dot: string | null;
  /** Today's outline; empty for every other day. */
  ring: string;
}

function markOf(view: DayView): Marks {
  if (view.band) {
    return {
      wash:
        view.band === "low"
          ? "bg-absent-soft/14 hover:bg-absent-soft/18"
          : "bg-surface hover:bg-raised",
      rail: RAIL[view.band] ?? null,
      dot: DOT[view.band],
      ring: "",
    };
  }
  return {
    wash: "bg-surface hover:bg-raised",
    rail: null,
    dot: null,
    ring: view.kind === "today" ? "ring-[1.5px] ring-inset ring-brand" : "",
  };
}

/** The whole cell as one sentence, for a screen reader and for the hover title. */
function sentence(day: CalendarDay, view: DayView): string {
  const when = `${formatDate(day.date)}, ${weekdayName(day.date)}`;
  if (view.kind === "holiday") return `${when}: ${day.holidayName ?? "Holiday"}`;
  if (view.kind === "weekoff") return `${when}: week off`;
  if (view.kind === "upcoming") return `${when}: still to come`;
  if (view.kind === "empty") return `${when}: nobody on the roster`;

  const split = [
    day.present > 0 ? `${day.present} present` : "",
    day.halfDay > 0 ? `${day.halfDay} half day` : "",
    day.absent > 0 ? `${day.absent} absent` : "",
    day.leave > 0 ? `${day.leave} on leave` : "",
  ].filter(Boolean);

  const head =
    view.kind === "today"
      ? `${view.attended} of ${view.expected} in so far`
      : `${view.attended} of ${view.expected} in${view.rate === null ? "" : `, ${view.rate}%`}`;

  return `${when}: ${head}${split.length > 0 ? `. ${split.join(", ")}` : ""}`;
}

/** The two or three departments with the most absences on a day — for the hover card. */
export type TopDepartments = ReadonlyMap<string, readonly { name: string; absent: number }[]>;

export function MonthCalendar({
  days,
  timezone,
  today,
  topDepartments,
}: {
  days: CalendarDay[];
  topDepartments?: TopDepartments | undefined;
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
  const [selected, setSelected] = useState<string | null>(null);

  if (days.length === 0) {
    return <p className="mt-4 text-body text-ink3">No days in this period.</p>;
  }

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

  return (
    <>
      <div className="mt-4 space-y-10">
        {[...months.entries()].map(([key, monthDays]) => (
          <MonthGrid
            key={key}
            days={monthDays}
            today={today}
            onSelect={setSelected}
            topDepartments={topDepartments}
          />
        ))}
      </div>

      <Legend />

      <DayDrawer date={selected} timezone={timezone} onClose={() => setSelected(null)} />
    </>
  );
}

function MonthGrid({
  days,
  today,
  onSelect,
  topDepartments,
}: {
  days: CalendarDay[];
  today: string;
  onSelect: (date: string) => void;
  topDepartments?: TopDepartments | undefined;
}) {
  /*
   * ONE TAB STOP, ARROW KEYS BETWEEN DAYS. Thirty-one buttons in the tab order is
   * thirty-one presses to get past the calendar; a roving tabindex makes the grid one
   * stop, and the arrows move the way the eye does — left and right along the week,
   * up and down between weeks, Home and End to the week's ends. Today is where the
   * stop lands first when the month has one.
   */
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const [focused, setFocused] = useState(() => {
    const index = days.findIndex((day) => day.date === today);
    return index >= 0 ? index : 0;
  });
  // The hover card: which day, and where its cell is on screen.
  const [hover, setHover] = useState<{ date: string; rect: DOMRect } | null>(null);
  /*
   * EIGHTY MILLISECONDS BEFORE IT SHOWS. Sweeping the pointer across a week used to
   * open and close seven cards on the way; a card that waits for the pointer to settle
   * appears only where it stops. Leaving a cell clears at once.
   */
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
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
  // And as many after the last day as it takes to finish that week.
  const trailingBlanks = (7 - ((leadingBlanks + days.length) % 7)) % 7;
  const summary = summarise(days, today);
  const todayDay = days.find((day) => day.date === today);
  const todayView = todayDay ? viewOf(todayDay, today) : null;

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
    setFocused(next);
    buttons.current[next]?.focus();
  };

  return (
    <section>
      <h3 className="font-display text-h1 font-bold uppercase tracking-tight text-brand-ink">
        {monthTitle(first.date)}
      </h3>

      {/*
       * THE MONTH BEFORE THE DAYS. An owner opening this wants to know how it went
       * before they want to know about the 14th, and the grid alone made them add it up
       * by eye. The same joined-cell sheet as every other summary in the console.
       */}
      <dl
        className={`mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line/60 ${
          todayView ? "sm:grid-cols-3 lg:grid-cols-5" : "sm:grid-cols-4"
        }`}
      >
        {/* The one number about today that is already true: how many are in so far. */}
        {todayView && (
          <Stat
            label="Today so far"
            value={`${compact(todayView.attended)} of ${compact(todayView.expected)}`}
            note="Checked in by now"
            dot={todayView.rate === null ? null : bandOf(todayView.rate)}
            // Five cells in a two-column sheet leave a hole; today takes the first row.
            className="col-span-2 sm:col-span-1"
          />
        )}
        <Stat
          label="Attendance"
          value={summary.rate === null ? "—" : `${summary.rate}%`}
          note="Of staff expected, across the month"
        />
        <Stat
          label="Working days"
          value={String(summary.workingDays)}
          note="Completed so far"
        />
        <Stat
          label="Absences"
          value={compact(summary.absences)}
          // Person-days, said in a way that does not need the word.
          note={
            summary.leave > 0
              ? `Days missed · ${compact(summary.leave)} more on leave`
              : "Days missed, all staff"
          }
        />
        {summary.lowest ? (
          <div className="bg-surface p-3">
            <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">
              Lowest day
            </dt>
            <dd className="tnum mt-1 flex items-center gap-2 text-h1 font-semibold text-ink">
              <span
                aria-hidden="true"
                className={`h-[7px] w-[7px] shrink-0 rounded-pill ${DOT[bandOf(summary.lowest.rate)]}`}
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

      {/*
       * A RULED TABLE, like a printed calendar: a frame, a header band, and a hairline
       * between every cell — drawn by letting the container's line colour show through
       * one-pixel gaps. Every cell is an opaque surface, so the tinted box inside it is
       * mixed with the card and not with the rule colour behind.
       */}
      <div
        role="group"
        aria-label={`${monthTitle(first.date)}, one cell per day`}
        onKeyDown={move}
        className="mt-3 grid grid-cols-7 gap-px overflow-hidden rounded-card border border-line bg-line"
      >
        {WEEKDAYS.map((weekday, index) => (
          <div
            key={weekday.full}
            // The header band: a shade off the cells, the way a table's first row is.
            className={`bg-raised py-2 text-center font-display text-label font-semibold uppercase tracking-wide ${
              // Sunday and Saturday named in their own colours, the way a wall
              // calendar prints them. This is the weekday HEADING, not the day's
              // state — a Saturday the company works is still headed Saturday.
              index === 0 ? "text-leave" : index === 6 ? "text-brand-ink" : "text-ink2"
            }`}
          >
            <span aria-hidden="true">{weekday.short}</span>
            <span className="sr-only">{weekday.full}</span>
          </div>
        ))}

        {/* Empty cells, not holes: a table has every cell of every row. */}
        {Array.from({ length: leadingBlanks }, (_, i) => (
          <div key={`blank-${i}`} aria-hidden="true" className="bg-surface" />
        ))}

        {days.map((day, index) => (
          <DayCell
            key={day.date}
            day={day}
            today={today}
            onSelect={onSelect}
            tabIndex={index === focused ? 0 : -1}
            buttonRef={(element) => {
              buttons.current[index] = element;
            }}
            onFocus={() => setFocused(index)}
            onHover={(rect) => hoverAt(day.date, rect)}
          />
        ))}

        {/* The last row finished out, so the frame closes on a full week. */}
        {Array.from({ length: trailingBlanks }, (_, i) => (
          <div key={`tail-${i}`} aria-hidden="true" className="bg-surface" />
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
 * FIXED, NOT ABSOLUTE. The grid clips to its rounded frame, so a card hung inside a cell
 * would be cut off at the frame's edge; one positioned against the viewport floats over
 * it. It flips to the cell's right edge near the window's edge so it never leaves the
 * screen, carries a caret pointing at its cell, and takes no pointer events, so moving
 * onto it ends the hover cleanly.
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
  if (view.kind !== "working" && view.kind !== "today") return null;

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
          {view.kind === "today"
            ? `${view.attended} of ${view.expected} in so far`
            : `${view.rate}% in`}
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
      {departments.length > 0 && (
        <ul className="mt-2 border-t border-line pt-2 text-label text-ink2">
          {departments.map((dept) => (
            <li key={dept.name} className="flex justify-between gap-2">
              <span className="truncate">{dept.name}</span>
              <span className="tnum shrink-0 text-ink3">{dept.absent} absent</span>
            </li>
          ))}
        </ul>
      )}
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
  className = "",
  dot = null,
}: {
  label: string;
  value: string;
  note: string;
  className?: string;
  /** A band dot before the value, so the strip and the grid share one vocabulary. */
  dot?: Band | null;
}) {
  return (
    <div className={`bg-surface p-3 ${className}`}>
      <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">{label}</dt>
      <dd className="tnum mt-1 flex items-center gap-2 text-h1 font-semibold text-ink">
        {dot && <span aria-hidden="true" className={`h-[7px] w-[7px] shrink-0 rounded-pill ${DOT[dot]}`} />}
        {value}
      </dd>
      <dd className="mt-0.5 text-label text-ink3">{note}</dd>
    </div>
  );
}

function DayCell({
  day,
  today,
  onSelect,
  tabIndex,
  buttonRef,
  onFocus,
  onHover,
}: {
  day: CalendarDay;
  today: string;
  onSelect: (date: string) => void;
  tabIndex: number;
  buttonRef: (element: HTMLButtonElement | null) => void;
  onFocus: () => void;
  /** The cell's box while the pointer is on it; null when it leaves. */
  onHover: (rect: DOMRect | null) => void;
}) {
  const view = viewOf(day, today);
  const marks = markOf(view);
  const label = sentence(day, view);

  // Days with people on them. Everything else has nothing to put in the lower half.
  const counted = view.kind === "working" || view.kind === "today";
  const quiet = view.kind === "upcoming" || view.kind === "empty" || view.kind === "weekoff";

  return (
    /*
     * THE CELL IS THE DAY. The button fills its table cell edge to edge, so the rails
     * sit on the cell's own edges and the hairlines between cells stay the only lines
     * on the sheet. One primary mark — the rate, as a number — and everything else is
     * secondary: the dot, the rail, the "3 of 4" under it. Today is found by its outline
     * and its tag, never by a tint: it has not been judged yet.
     */
    <div className="bg-surface">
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
        aria-label={label}
        className={`relative block h-full w-full overflow-hidden text-left transition-colors duration-micro ${marks.wash} ${marks.ring}`}
      >
        {/* The rails: a day's band on its left edge, a festival across its top. */}
        {marks.rail && (
          <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-[3px] ${marks.rail}`} />
        )}
        {view.kind === "holiday" && (
          <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[3px] bg-holiday" />
        )}

        <span className="flex h-full min-h-[60px] flex-col p-1.5 sm:min-h-[88px] sm:p-2.5">
          <span className="flex items-start justify-between gap-1">
            <span className="flex items-center gap-1.5">
              <span
                className={`tnum font-display text-body font-bold leading-none sm:text-[22px] ${
                  quiet ? "text-ink3" : "text-ink"
                }`}
              >
                {day.date.slice(-2)}
              </span>
              {view.kind === "today" && (
                <span className="hidden rounded-pill bg-brand-wash px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase leading-none tracking-[0.08em] text-brand-ink sm:inline">
                  Today
                </span>
              )}
            </span>

            {/* The band, as a dot. Hidden on a phone, where the rate alone has to do. */}
            {marks.dot && (
              <span
                aria-hidden="true"
                className={`mt-1 hidden h-[7px] w-[7px] shrink-0 rounded-pill sm:block ${marks.dot}`}
              />
            )}
            {view.kind === "weekoff" && (
              <span
                aria-hidden="true"
                className="font-mono text-[10px] uppercase leading-none tracking-[0.08em] text-ink3"
              >
                Off
              </span>
            )}
            {view.kind === "holiday" && (
              <span
                aria-hidden="true"
                className="font-mono text-[10px] font-semibold uppercase leading-none tracking-[0.08em] text-holiday sm:hidden"
              >
                F
              </span>
            )}
          </span>

          {view.kind === "holiday" && (
            <span className="mt-1.5 line-clamp-2 hidden text-[10px] font-medium uppercase leading-tight text-holiday sm:block">
              {day.holidayName}
            </span>
          )}

          {counted && (
            <span className="mt-auto block pt-1">
              {/* The one thing the cell is for. A number, so it survives without colour. */}
              <span
                className={`tnum block text-label font-semibold leading-tight sm:text-body ${
                  view.band === "low" ? "text-absent" : "text-ink"
                }`}
              >
                {view.rate === null ? "—" : `${view.rate}%`}
              </span>
              <span className="tnum hidden text-label leading-tight text-ink3 sm:block">
                {compact(view.attended)} of {compact(view.expected)}
                {view.kind === "today" ? " in so far" : " in"}
              </span>
              {/*
               * TODAY GETS A PROGRESS RAIL, NOT A JUDGEMENT. Until the day ends, what is
               * true is how many are in; the rest is simply not known yet.
               */}
              {view.kind === "today" && (
                <span
                  aria-hidden="true"
                  className="mt-1.5 block h-[3px] w-full overflow-hidden rounded-pill bg-line"
                >
                  <span className="block h-full bg-present" style={{ width: `${view.rate ?? 0}%` }} />
                </span>
              )}
            </span>
          )}
        </span>
      </button>
    </div>
  );
}

/**
 * How the day divided: present, half day, leave, absent — left to right, best to worst.
 *
 * ON ITS OWN OPAQUE TRACK, so the segments keep their token colours whatever the cell
 * behind them is tinted. Decorative: the numbers it stands for are in the cell's label
 * and, in full, in the drawer.
 */
export function SplitBar({ day, tall }: { day: CalendarDay; tall?: boolean }) {
  const width = shares(day);
  const segments: [string, number][] = [
    ["bg-present-soft", width.present],
    ["bg-half-soft", width.half],
    ["bg-leave-soft", width.leave],
    ["bg-absent-soft", width.absent],
  ];

  return (
    <span
      aria-hidden="true"
      className={`flex w-full overflow-hidden rounded-pill bg-surface ${tall ? "h-2.5" : "h-1.5"}`}
    >
      {segments.map(
        ([colour, share]) =>
          share > 0 && <span key={colour} className={colour} style={{ width: `${share}%` }} />,
      )}
    </span>
  );
}

function Legend() {
  /*
   * Each key is the mark itself, in miniature — a dot, a rail on a tiny cell, the OFF
   * tag — rather than a filled swatch that no cell looks like any more.
   */
  const cell = "relative block h-4 w-5 overflow-hidden rounded-[3px] border border-line bg-surface";
  /*
   * The explanation is behind an "i" rather than printed under the key on every load:
   * it is read once, and after that it was two lines of space between the calendar and
   * whatever came next.
   */
  const [explained, setExplained] = useState(false);
  return (
    <div className="mt-5 space-y-2 print:hidden">
      <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 text-label text-ink2">
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className="block h-[7px] w-[7px] rounded-pill bg-present" />
          {BAND_LABEL.good}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className={cell}>
            <span className="absolute inset-y-0 left-0 w-[3px] bg-half" />
          </span>
          {BAND_LABEL.fair}
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className={`${cell} bg-absent-soft/14`}>
            <span className="absolute inset-y-0 left-0 w-[3px] bg-absent" />
          </span>
          {BAND_LABEL.low}
        </li>
        <li className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="font-mono text-[10px] uppercase tracking-[0.08em] text-ink3"
          >
            Off
          </span>
          Week off
        </li>
        <li className="flex items-center gap-2">
          <span aria-hidden="true" className={cell}>
            <span className="absolute inset-x-0 top-0 h-[3px] bg-holiday" />
          </span>
          Holiday
        </li>
        <li className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="block h-4 w-5 rounded-[3px] ring-[1.5px] ring-inset ring-brand"
          />
          Today
        </li>
        <li>
          <button
            type="button"
            onClick={() => setExplained((was) => !was)}
            aria-expanded={explained}
            aria-controls="calendar-legend-note"
            aria-label="What the colours mean"
            className={`flex h-6 w-6 items-center justify-center rounded-pill border text-[11px] font-semibold transition-colors duration-micro ${
              explained ? "border-brand bg-brand-wash text-brand-ink" : "border-line text-ink3 hover:text-ink"
            }`}
          >
            i
          </button>
        </li>
      </ul>
      {explained && (
        <p id="calendar-legend-note" className="menu-enter max-w-3xl text-label text-ink3">
          A day&rsquo;s number is the share of expected staff who came in; people on approved
          leave are not counted against it. A green dot is a normal day, an amber rail a day
          worth a look, and a red rail with a wash a day that could not have run normally.
          Select any date for that day&rsquo;s record, or move between days with the arrow
          keys.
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
        <p role="alert" className="text-body text-leave">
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

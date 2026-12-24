"use client";

import { useState } from "react";
import Link from "next/link";
import {
  formatDate,
  formatWorkedHours,
  weekdayName,
  weekdayOf,
  WEEKDAY_NAMES,
} from "../../lib/dates";
import { awayWords } from "../../lib/alerts";
import { formatTime } from "../../lib/useApi";
import { Drawer } from "../ui/Drawer";
import { MonthPager, Panel } from "./CalendarPanels";

/**
 * §9 — one employee's month, laid out as a wall calendar.
 *
 * THE SAME SHAPE AS THE OWNER'S (§8.3 / MonthCalendar): Sunday first, weekday names
 * across the top, one tile per day of the month whether or not anything was recorded on
 * it, and a LETTER on every day with a status so it survives colour blindness and a
 * black-and-white printout.
 *
 * THE WHOLE TILE IS THE COLOUR OF THE DAY — green present, yellow half day, red absent,
 * grey week off, and nothing at all for a day still to come — so the month reads from
 * across the room: a run of green, where the red is, where the weekends fall. The hues
 * are the owner's, so a day is the same colour on both consoles.
 *
 * A DATE OPENS. Pressing one shows when this person came in, when they left and how long
 * that was, beside the grid on a wide screen and over it on a phone.
 *
 * EVERY DAY HAS A CELL, under the weekday it fell on. A plain strip of whatever rows came
 * back left out every Sunday and everything still to come, and the numbers that were left
 * sat under the wrong weekday names.
 */

export interface PersonalDay {
  date: string;
  /** What was RECORDED. NULL for a day with no attendance row. */
  dayStatus: string | null;
  /**
   * What having no row MEANS, decided by the server (`unrecordedDay` in the API) with
   * the rule the nightly absence job uses. Null when there is a row.
   *
   *   absent / leave    drawn as exactly that status
   *   before_joining    this person was not on the roster yet — not an absence
   *   upcoming          the day has not happened — a blank cell
   */
  unrecorded?: "absent" | "leave" | "before_joining" | "upcoming" | null;
  isWeekOff: boolean;
  holidayName: string | null;
  firstIn?: string | null;
  lastOut?: string | null;
  workedMinutes?: number;
  overtimeMinutes?: number;
  isLate?: boolean;
}

const LETTER: Record<string, string> = {
  present: "P",
  half_day: "H",
  absent: "A",
  leave: "L",
  weekend: "W",
  holiday: "F",
};

const LABEL: Record<string, string> = {
  present: "Present",
  half_day: "Half day",
  absent: "Absent",
  leave: "Leave",
  weekend: "Week off",
  holiday: "Holiday",
};

/**
 * The tile's background, per status. Written out in full rather than assembled from a
 * token name, because Tailwind only emits a class it can find as a literal string.
 *
 * STRONGER THAN A STATUS CHIP'S 18%, WHICH WAS TRIED: on the dark theme green came out as
 * teal-black and "which days was I absent" was still a matter of reading letters. The
 * times are printed on the tile now, in plain ink, so the fill stops where they would
 * start to be hard to read; the solid letter in the corner carries the rest of the colour.
 *
 * The week off is hatched as well as grey, as it is on the owner's calendar: grey is
 * the one fill here that a black-and-white printout cannot tell from "nothing".
 */
const FILL: Record<string, string> = {
  present: "bg-present-soft/25 hover:bg-present-soft/30",
  half_day: "bg-half-soft/30 hover:bg-half-soft/40",
  absent: "bg-absent-soft/25 hover:bg-absent-soft/30",
  // Fainter than an absence: the two reds are neighbours, and one of them was agreed to.
  leave: "bg-leave-soft/12 hover:bg-leave-soft/18",
  weekend: "hatch bg-raised hover:bg-line/20",
  holiday: "bg-holiday/20 hover:bg-holiday/25",
};

const EDGE: Record<string, string> = {
  present: "border-present-soft/55",
  half_day: "border-half-soft",
  absent: "border-absent-soft/55",
  leave: "border-leave-soft/55",
  weekend: "border-line/60",
  holiday: "border-holiday/45",
};

/** The letter's own box: the status ink, with the card's colour for the letter on it. */
const BADGE: Record<string, string> = {
  present: "bg-present text-surface",
  half_day: "bg-half text-surface",
  absent: "bg-absent text-surface",
  leave: "bg-leave text-surface",
  weekend: "bg-line/40 text-ink2",
  holiday: "bg-holiday text-surface",
};

/** A day with no status: still to come, or before this person joined. */
const BLANK = {
  fill: "bg-surface hover:bg-raised",
  edge: "border-dashed border-line",
};

/** The key under the grid, in the order a month is usually read. */
const LEGEND = ["present", "half_day", "absent", "leave", "weekend", "holiday"] as const;

interface DayState {
  /** A key of the tables above, or '' for a day with none. */
  status: string;
  letter: string;
  label: string;
  fill: string;
  edge: string;
}

/**
 * What the cell says.
 *
 * A FESTIVAL OUTRANKS the attendance row, the same way it does on the owner's calendar —
 * a holiday somebody worked is still a holiday, and the two consoles must never disagree
 * about what the 15th of August was.
 *
 * The week-off comes after the row and only when there is none, because deriveDayStatus
 * already classifies a worked week-off as 'weekend'. It is what fills in the FUTURE:
 * next Sunday has no attendance and never will, and is still a Sunday off.
 *
 * A WORKING DAY WITH NOTHING RECORDED IS AN ABSENCE — the server says so (`unrecorded`)
 * and the cell is drawn red with an A, exactly like one the nightly job has already
 * written down. EXCEPT TODAY, UNTIL THERE IS A CHECK-IN: every row reads 'absent' from
 * midnight and changes when the person arrives, so a red A at eight in the morning would
 * tell somebody on their way to work that they had already missed it. The cell waits. A
 * check-in that came after the absent-after cutoff has a row WITH a time on it, and is
 * drawn as the absence the rules say it is.
 */
function state(day: PersonalDay, isToday: boolean): DayState {
  const of = (status: string, label = LABEL[status] ?? status.replace("_", " ")): DayState => ({
    status,
    letter: LETTER[status] ?? "",
    label,
    fill: FILL[status] ?? BLANK.fill,
    edge: EDGE[status] ?? BLANK.edge,
  });
  const none = (label: string, letter = ""): DayState => ({ status: "", letter, label, ...BLANK });

  if (day.holidayName) return of("holiday", day.holidayName);

  const missing = day.dayStatus === "absent" || (!day.dayStatus && day.unrecorded === "absent");
  if (isToday && missing && !day.firstIn) return none("Not checked in yet");

  if (day.dayStatus) return of(day.dayStatus);
  if (day.unrecorded === "absent") return of("absent", "Absent, nothing was recorded");
  if (day.unrecorded === "leave") return of("leave");
  if (day.isWeekOff) return of("weekend");
  if (day.unrecorded === "before_joining") return none("Before your joining date", "–");
  return none("Still to come");
}

function monthTitle(date: string): string {
  return new Date(`${date}T00:00:00Z`)
    .toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
    .toUpperCase();
}

/** The letter on a filled tile: the day's status, for anybody the colour does not reach. */
function StatusMark({ status, letter, size }: { status: string; letter: string; size: string }) {
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-[6px] font-semibold leading-none ${BADGE[status] ?? "bg-raised text-ink3"} ${size}`}
    >
      {letter}
    </span>
  );
}

export function PersonalCalendar({
  days,
  today,
  timezone,
  asked = [],
  holidays = [],
  onMonth,
}: {
  days: PersonalDay[];
  /** The company's LOCAL date, from the server. It outlines today's cell. */
  today: string;
  /** The company's zone: what a punch is drawn in. Never the browser's. */
  timezone: string;
  /** Leave asked for and not decided. Marked on its days, so a plan can be seen as one. */
  asked?: readonly { fromDate: string; toDate: string }[];
  /** The next few holidays, which may be past the end of the month on screen. */
  holidays?: readonly { date: string; name: string; daysAway: number }[];
  /** 'YYYY-MM' — draws the arrows beside the month's name. Left out, there are none. */
  onMonth?: (month: string) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  /** Phone only: the day's card, over the calendar. */
  const [opened, setOpened] = useState(false);

  if (days.length === 0) {
    return <p className="mt-4 text-body text-ink3">No days in this period.</p>;
  }

  /* Never empty: the picked day, else today, else the last day that has happened. */
  const day =
    days.find((d) => d.date === picked) ??
    days.find((d) => d.date === today) ??
    [...days].reverse().find((d) => d.date < today) ??
    days[0];

  const pick = (date: string) => {
    setPicked(date);
    // On a wide screen the panel is beside the grid; on a narrow one it would be a screen
    // further down, so the same card opens over the calendar.
    if (!window.matchMedia("(min-width: 1280px)").matches) setOpened(true);
  };

  /*
   * ONE GRID PER CALENDAR MONTH. The filter can ask for a year or any span between two
   * dates, and a single seven-wide grid of 365 cells is a ribbon, not a calendar — nobody
   * can find the 14th of March in it. Split by month, each is headed with its name and
   * starts under its real weekday. The owner's calendar does the same.
   */
  const months = new Map<string, PersonalDay[]>();
  for (const d of days) {
    const month = d.date.slice(0, 7);
    const list = months.get(month) ?? [];
    list.push(d);
    months.set(month, list);
  }

  const isAsked = (date: string) => asked.some((l) => date >= l.fromDate && date <= l.toDate);

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_288px]">
      <div className="min-w-0">
        <div className="space-y-8">
          {[...months.entries()].map(([month, monthDays]) => (
            <MonthTable
              key={month}
              days={monthDays}
              today={today}
              timezone={timezone}
              picked={day?.date ?? null}
              isAsked={isAsked}
              onPick={pick}
              onMonth={months.size === 1 ? onMonth : undefined}
            />
          ))}
        </div>
        <Legend days={days} asked={asked.length > 0} />
      </div>

      <aside className="grid grid-cols-1 content-start gap-4 md:grid-cols-2 xl:grid-cols-1">
        {day && (
          <Panel
            title={`${weekdayName(day.date)}, ${formatDate(day.date)}`}
            className="hidden xl:block"
          >
            <DayCard day={day} today={today} timezone={timezone} asked={isAsked(day.date)} />
          </Panel>
        )}
        <Panel title="Next holidays">
          {holidays.length === 0 ? (
            <p className="mt-2 text-label font-normal text-ink3">None planned yet.</p>
          ) : (
            <ul className="mt-1">
              {holidays.map((holiday) => (
                <li key={holiday.date} className="flex min-h-[40px] items-center gap-2 text-label">
                  <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-[2px] bg-holiday" />
                  <span className="min-w-0 flex-1 truncate text-ink">{holiday.name}</span>
                  <span className="tnum shrink-0 font-normal text-ink3">
                    {holiday.daysAway <= 14
                      ? awayWords(holiday.daysAway)
                      : formatDate(holiday.date)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </aside>

      <Drawer
        open={opened && day !== undefined}
        onClose={() => setOpened(false)}
        title={day ? `${formatDate(day.date)} · ${weekdayName(day.date)}` : ""}
      >
        {day && <DayCard day={day} today={today} timezone={timezone} asked={isAsked(day.date)} />}
      </Drawer>
    </div>
  );
}

/** One month — or the part of one that falls inside the period. */
function MonthTable({
  days,
  today,
  timezone,
  picked,
  isAsked,
  onPick,
  onMonth,
}: {
  days: PersonalDay[];
  today: string;
  timezone: string;
  picked: string | null;
  isAsked: (date: string) => boolean;
  onPick: (date: string) => void;
  onMonth?: ((month: string) => void) | undefined;
}) {
  const first = days[0];
  if (!first) return null;

  // Blank cells so the first day lands under its real weekday instead of under Sunday.
  const leadingBlanks = weekdayOf(first.date);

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

      <div className="mt-3 grid grid-cols-7 gap-1 sm:gap-1.5">
        {WEEKDAY_NAMES.map((name, index) => (
          <div
            key={name}
            className={`pb-1 text-center font-display text-label font-semibold uppercase tracking-wide ${
              // Sunday and Saturday in their own colours, the way a wall calendar prints
              // them. This is the HEADING — a Saturday the company works is still headed
              // Saturday; whether it is off is the cell's business, not the column's.
              index === 0 ? "text-absent" : index === 6 ? "text-brand-ink" : "text-ink2"
            }`}
          >
            <span aria-hidden="true">{name.slice(0, 3)}</span>
            <span className="sr-only">{name}</span>
          </div>
        ))}

        {Array.from({ length: leadingBlanks }, (_, i) => (
          <div key={`blank-${i}`} aria-hidden="true" />
        ))}

        {days.map((day) => (
          <Cell
            key={day.date}
            day={day}
            isToday={day.date === today}
            timezone={timezone}
            picked={day.date === picked}
            asked={isAsked(day.date)}
            onPick={onPick}
          />
        ))}
      </div>
    </section>
  );
}

function Cell({
  day,
  isToday,
  timezone,
  picked,
  asked,
  onPick,
}: {
  day: PersonalDay;
  isToday: boolean;
  timezone: string;
  picked: boolean;
  asked: boolean;
  onPick: (date: string) => void;
}) {
  const s = state(day, isToday);
  const date = Number(day.date.slice(-2));
  const times = day.firstIn
    ? `${formatTime(day.firstIn, timezone)}${day.lastOut ? ` to ${formatTime(day.lastOut, timezone)}` : ""}`
    : null;

  return (
    <button
      type="button"
      onClick={() => onPick(day.date)}
      aria-current={isToday ? "date" : undefined}
      aria-label={[
        `${formatDate(day.date)}, ${weekdayName(day.date)}: ${s.label}`,
        times,
        day.isLate ? "late" : null,
        asked ? "leave asked for" : null,
      ]
        .filter(Boolean)
        .join(", ")}
      className={`flex min-h-[64px] w-full min-w-0 flex-col overflow-hidden rounded-ctl border p-1 text-left transition-colors duration-micro sm:min-h-[92px] sm:p-2 ${s.fill} ${
        isToday ? "border-brand ring-1 ring-inset ring-brand" : s.edge
      } ${picked ? "xl:outline xl:outline-2 xl:outline-offset-1 xl:outline-brand" : ""}`}
    >
      <span className="flex w-full items-start justify-between gap-px sm:gap-1">
        {isToday ? (
          <span className="tnum flex h-6 min-w-[24px] items-center justify-center rounded-pill bg-brand px-1 font-display text-body font-bold leading-none text-on-brand sm:h-8 sm:min-w-[32px] sm:text-[20px]">
            {date}
          </span>
        ) : (
          <span
            className={`tnum font-display text-label font-bold leading-none sm:text-[22px] ${
              s.status ? "text-ink" : "text-ink3"
            }`}
          >
            {date}
          </span>
        )}
        {s.letter && (
          <StatusMark
            status={s.status}
            letter={s.letter}
            size="h-3.5 w-3.5 text-[9px] sm:h-5 sm:w-5 sm:text-label"
          />
        )}
      </span>

      {day.holidayName && (
        <span className="mt-1 line-clamp-2 w-full break-words text-[9px] font-semibold leading-tight text-holiday sm:text-[11px]">
          {day.holidayName}
        </span>
      )}

      {/* The clock, where there is room for one: what somebody opens a past day to check. */}
      {day.firstIn && (
        <span className="tnum mt-auto hidden text-[11px] font-medium leading-snug text-ink2 sm:block">
          {formatTime(day.firstIn, timezone)}
          {day.lastOut && (
            <>
              <br />
              {formatTime(day.lastOut, timezone)}
            </>
          )}
        </span>
      )}

      {/* In words, because the two hues are close and the difference matters to this person. */}
      {!day.firstIn && !asked && (s.status === "absent" || s.status === "leave") && (
        <span
          className={`mt-auto text-[9px] font-semibold leading-tight sm:text-[11px] ${
            s.status === "absent" ? "text-absent" : "text-leave"
          }`}
        >
          {LABEL[s.status]}
        </span>
      )}

      {(day.isLate || asked) && (
        <span
          className={`${day.firstIn ? "mt-auto sm:mt-0.5" : "mt-auto"} text-[9px] font-semibold leading-tight sm:text-[11px] ${
            asked ? "text-warn" : "text-half"
          }`}
        >
          {asked ? "Asked" : "Late"}
        </span>
      )}
    </button>
  );
}

/**
 * One day in full: the status, the two times, how long, and where to go with a question.
 *
 * The calendar used to be a picture — a cell answered "what was I marked" and nothing
 * else, so checking why a Tuesday was a half day meant finding the same Tuesday again in
 * a table on another screen. The times were already in the response.
 */
function DayCard({
  day,
  today,
  timezone,
  asked,
}: {
  day: PersonalDay;
  today: string;
  timezone: string;
  asked: boolean;
}) {
  const s = state(day, day.date === today);
  const ahead = day.date > today;

  return (
    <>
      <p className="mt-2 flex items-center gap-2">
        {s.letter && <StatusMark status={s.status} letter={s.letter} size="h-7 w-7 text-body" />}
        <span className="text-h2 text-ink">{s.label}</span>
        {day.isLate && (
          <span className="rounded-pill bg-half-soft/18 px-2 py-0.5 text-label text-half">Late</span>
        )}
      </p>

      {day.firstIn && (
        <dl className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-ctl border border-line/60 bg-line/40">
          <Fact label="In" value={formatTime(day.firstIn, timezone)} />
          <Fact label="Out" value={day.lastOut ? formatTime(day.lastOut, timezone) : "Not yet"} />
          <Fact label="Worked" value={formatWorkedHours(day.workedMinutes ?? 0)} />
          <Fact label="Overtime" value={formatWorkedHours(day.overtimeMinutes ?? 0)} />
        </dl>
      )}

      {asked && (
        <p className="mt-3 text-label font-normal text-warn">
          You have asked for leave on this day. Your employer has not decided yet.
        </p>
      )}

      <Link
        href={ahead ? "/employee/live" : "/employee/attendance"}
        className="btn btn-secondary btn-sm mt-4 w-full"
      >
        {ahead ? "Ask for leave" : "Open Attendance"}
      </Link>
    </>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-surface px-3 py-2">
      <dt className="text-label font-normal text-ink3">{label}</dt>
      <dd className="tnum text-body font-semibold text-ink">{value}</dd>
    </div>
  );
}

/**
 * THE KEY, DRAWN FROM THE SAME TABLES AS THE CELLS, so it cannot name a colour the grid
 * does not use. "Before joining" and "leave asked for" appear only in a period that has
 * them: a key entry with nothing to match it to is one more thing to read.
 */
function Legend({ days, asked }: { days: readonly PersonalDay[]; asked: boolean }) {
  return (
    <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-label font-normal text-ink2">
      {LEGEND.map((status) => (
        <li key={status} className="flex items-center gap-1.5">
          <StatusMark status={status} letter={LETTER[status] ?? ""} size="h-5 w-5 text-[11px]" />
          {LABEL[status]}
        </li>
      ))}
      {asked && (
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="text-[11px] font-semibold text-warn">
            Asked
          </span>
          Leave waiting for an answer
        </li>
      )}
      {days.some((day) => day.unrecorded === "before_joining" && !day.holidayName) && (
        <li className="flex items-center gap-1.5">
          <StatusMark status="" letter="–" size="h-5 w-5 text-[11px]" />
          Before joining
        </li>
      )}
    </ul>
  );
}

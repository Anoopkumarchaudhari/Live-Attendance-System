"use client";

import { useEffect, useState } from "react";
import { Drawer } from "../ui/Drawer";
import { Skeleton } from "../ui/primitives";
import { authedFetch, formatMoney, formatTime } from "../../lib/useApi";
import { formatDate, weekdayName, weekdayOf, WEEKDAY_NAMES } from "../../lib/dates";
import {
  FAIR_FROM,
  GOOD_FROM,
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

interface DayMember {
  id: string;
  name: string;
  employeeCode: string | null;
  department: string | null;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  dayStatus: string | null;
  /** What having no record means for this person on this day — see the API. */
  unrecorded?: "absent" | "leave" | "before_joining" | "upcoming" | null;
  earned: string | null;
}

interface DayDetail {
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
 * The fill behind a judged day. Written out in full: Tailwind only emits a class it can
 * find as a literal string.
 *
 * The same three hues the rest of the console uses for present, half day and absent —
 * a good day is the colour of attendance and a poor one the colour of absence, so the
 * calendar needs no palette of its own to learn.
 */
const BAND_FILL: Record<Band, string> = {
  good: "bg-present-soft/30",
  fair: "bg-half-soft/30",
  low: "bg-absent-soft/30",
};

/**
 * The border round a judged day: its band's colour at full strength, over the 30% tint.
 *
 * A BOX INSIDE EACH CELL OF A RULED TABLE — see the grid. The ruled sheet alone ran the
 * tints into each other, so a week of good days read as one green slab; boxes alone,
 * floating with gaps between them, stopped looking like a calendar. The table is the
 * calendar, and the box is the day's result sitting inside its cell.
 */
const BAND_EDGE: Record<Band, string> = {
  good: "border-present-soft",
  fair: "border-half-soft",
  low: "border-absent-soft",
};

const BAND_LABEL: Record<Band, string> = {
  good: `${GOOD_FROM}% or more in`,
  fair: `${FAIR_FROM}–${GOOD_FROM - 1}% in`,
  low: `Under ${FAIR_FROM}% in`,
};

/** The cell's background for the kinds that are not judged by a band. */
function fillOf(view: DayView): string {
  if (view.band) return BAND_FILL[view.band];
  if (view.kind === "holiday") return "bg-holiday/30";
  if (view.kind === "weekoff") return "bg-weekoff/30 hatch";
  return "";
}

/**
 * The box's border. Today's is the brand outline. A day with no colour has no box at
 * all: its table cell already rules it off, and a second line just inside the first is
 * a calendar drawn twice.
 */
function edgeOf(view: DayView): string {
  if (view.kind === "today") return "border-brand ring-1 ring-inset ring-brand";
  if (view.band) return BAND_EDGE[view.band];
  if (view.kind === "holiday") return "border-holiday";
  if (view.kind === "weekoff") return "border-weekoff";
  return "border-transparent";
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

export function MonthCalendar({
  days,
  timezone,
  today,
}: {
  days: CalendarDay[];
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
          <MonthGrid key={key} days={monthDays} today={today} onSelect={setSelected} />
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
}: {
  days: CalendarDay[];
  today: string;
  onSelect: (date: string) => void;
}) {
  const first = days[0];
  if (!first) return null;

  // Blank cells so the first day lands under its real weekday column.
  const leadingBlanks = weekdayOf(first.date);
  // And as many after the last day as it takes to finish that week.
  const trailingBlanks = (7 - ((leadingBlanks + days.length) % 7)) % 7;
  const summary = summarise(days, today);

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
      <dl className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line/60 sm:grid-cols-4">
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
            <dd className="tnum mt-1 text-h1 font-semibold text-ink">{summary.lowest.rate}%</dd>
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
      <div className="mt-3 grid grid-cols-7 gap-px overflow-hidden rounded-card border border-line bg-line">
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

        {days.map((day) => (
          <DayCell key={day.date} day={day} today={today} onSelect={onSelect} />
        ))}

        {/* The last row finished out, so the frame closes on a full week. */}
        {Array.from({ length: trailingBlanks }, (_, i) => (
          <div key={`tail-${i}`} aria-hidden="true" className="bg-surface" />
        ))}
      </div>
    </section>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="bg-surface p-3">
      <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">{label}</dt>
      <dd className="tnum mt-1 text-h1 font-semibold text-ink">{value}</dd>
      <dd className="mt-0.5 text-label text-ink3">{note}</dd>
    </div>
  );
}

function DayCell({
  day,
  today,
  onSelect,
}: {
  day: CalendarDay;
  today: string;
  onSelect: (date: string) => void;
}) {
  const view = viewOf(day, today);
  const fill = fillOf(view);
  const label = sentence(day, view);

  // Days with people on them. Everything else has nothing to put in the lower half.
  const counted = view.kind === "working" || view.kind === "today";
  const quiet = view.kind === "upcoming" || view.kind === "empty";

  return (
    /*
     * THE CELL, AND THE BOX IN IT. The div is the table cell — opaque, so the hairlines
     * round it stay crisp. The button is the day: its fill and its border in the day's
     * own colour, inset by a few pixels so the colour never touches the rules.
     *
     * Today is found by its outline, not its colour: it has not been judged yet, and
     * the one cell an owner looks for first should not depend on a tint.
     */
    <div className="bg-surface p-[3px] sm:p-1">
      <button
        type="button"
        onClick={() => onSelect(day.date)}
        // aria-label carries the whole cell, because the visible content is a few
        // numbers and reads as gibberish out of context.
        aria-label={label}
        title={label}
        className={`block h-full w-full rounded-ctl border text-left transition-[filter] duration-micro hover:brightness-110 ${fill} ${edgeOf(view)}`}
      >
        <span className="flex h-full min-h-[58px] flex-col p-1 sm:min-h-[88px] sm:p-1.5">
          {/* Stacked on a phone, where a date and a percentage do not fit side by side in
              a cell fifty pixels wide; on one line from `sm`. */}
          <span className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
            <span className="flex items-baseline gap-1.5">
              <span
                className={`tnum text-body font-semibold leading-none sm:text-h1 ${
                  quiet ? "text-ink3" : "text-ink"
                }`}
              >
                {day.date.slice(-2)}
              </span>
              {view.kind === "today" && (
                <span className="hidden font-mono text-[9px] font-semibold uppercase leading-none tracking-[0.08em] text-brand-ink sm:inline">
                  Today
                </span>
              )}
            </span>

            {/* The one thing the cell is for. A number, so it survives without colour. */}
            {counted && view.rate !== null && (
              <span className="tnum self-start rounded-pill bg-surface/80 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-ink sm:text-[11px]">
                {view.rate}%
              </span>
            )}
            {(view.kind === "weekoff" || view.kind === "holiday") && (
              <span
                aria-hidden="true"
                className="self-start text-label font-semibold leading-none text-ink2"
              >
                {view.kind === "holiday" ? "F" : "W"}
              </span>
            )}
          </span>

          {view.kind === "holiday" && (
            <span className="mt-1.5 line-clamp-2 hidden text-[10px] font-medium uppercase leading-tight text-ink sm:block">
              {day.holidayName}
            </span>
          )}
          {view.kind === "weekoff" && (
            <span className="mt-1.5 hidden text-[10px] uppercase leading-tight tracking-wide text-ink2 sm:block">
              Week off
            </span>
          )}

          {counted && (
            <span className="mt-auto block pt-1.5">
              <span className="tnum mb-1 hidden text-[11px] leading-none text-ink2 sm:block">
                <span className="font-semibold text-ink">{compact(view.attended)}</span>
                {" / "}
                {compact(view.expected)}
                {view.kind === "today" ? " in so far" : " in"}
              </span>
              {/*
               * TODAY GETS A PROGRESS BAR, NOT THE SPLIT. The split is drawn from each
               * person's status, and until the day ends that status is 'absent' for
               * everybody who has not arrived — so at ten in the morning the bar was solid
               * red over a perfectly ordinary start. What is true so far is how many are
               * in, and the rest is simply not known yet: green for the first, an empty
               * track for the second.
               */}
              {view.kind === "today" ? (
                <span aria-hidden="true" className="flex h-1.5 w-full overflow-hidden rounded-pill bg-line">
                  <span className="bg-present-soft" style={{ width: `${view.rate ?? 0}%` }} />
                </span>
              ) : (
                <SplitBar day={day} />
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
function SplitBar({ day, tall }: { day: CalendarDay; tall?: boolean }) {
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
  // Each one a date box in miniature: the same fill inside the same border.
  const swatch = "block h-4 w-4 rounded-ctl border";
  return (
    <div className="mt-5 space-y-2">
      <ul className="flex flex-wrap gap-x-5 gap-y-2 text-label text-ink2">
        {(Object.keys(BAND_FILL) as Band[]).map((band) => (
          <li key={band} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`${swatch} ${BAND_FILL[band]} ${BAND_EDGE[band]}`}
            />
            {BAND_LABEL[band]}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className={`${swatch} border-weekoff bg-weekoff/30 hatch`} />
          Week off
        </li>
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className={`${swatch} border-holiday bg-holiday/30`} />
          Holiday
        </li>
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`${swatch} border-brand ring-1 ring-inset ring-brand`}
          />
          Today
        </li>
      </ul>
      <p className="max-w-3xl text-label text-ink3">
        A day&rsquo;s colour is the share of expected staff who came in; people on approved
        leave are not counted against it. The bar shows how the day split — present, half
        day, leave, absent. Select any date for that day&rsquo;s record.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The drawer
// ---------------------------------------------------------------------------

/** How one person's day reads in the list: a letter, a word and its two colours. */
interface Chip {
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
function chipFor(member: DayMember, day: DayDetail): Chip {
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

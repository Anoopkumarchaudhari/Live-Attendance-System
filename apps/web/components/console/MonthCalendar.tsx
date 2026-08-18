"use client";

import { useEffect, useState } from "react";
import { Drawer } from "../ui/Drawer";
import { Skeleton } from "../ui/primitives";
import { authedFetch, formatMoney, formatTime } from "../../lib/useApi";
import {
  formatDate,
  weekdayName,
  weekdayOf,
  WEEKDAY_NAMES,
} from "../../lib/dates";

/**
 * DESIGN_PROMPT.md §4.5 / §8.3 — the month calendar, as a wall calendar.
 *
 * A printed wall calendar is the format every Indian office already reads: the month
 * named across the top, Sunday first, the date large enough to find at a glance, and
 * the festival written inside its own cell. This follows that, because the owner's
 * question is "what happened on the 14th" and the answer has to be findable without
 * decoding a legend first.
 *
 * THE ACCESSIBILITY RULE (§4.3): every status colour is paired with a LETTER, and the
 * week-off carries a diagonal HATCH on top of its tint. The calendar leans on red and
 * green, which roughly one man in twelve cannot separate — the letters are the actual
 * signal and the colour is reinforcement, not the other way round. The hatch means it
 * survives greyscale printing too, which is how a lot of these end up being read.
 *
 * Week-offs come from the owner's RULES, not from attendance rows: the markAbsent job
 * deliberately skips week-offs rather than writing rows for them, so a Sunday with
 * nobody punching would otherwise look like an ordinary blank day.
 */

export interface CalendarDay {
  date: string;
  present: number;
  halfDay: number;
  absent: number;
  leave: number;
  checkedIn?: number;
  isWeekOff: boolean;
  holidayName: string | null;
  holidayType?: string | null;
}

interface DayMember {
  id: string;
  name: string;
  employeeCode: string | null;
  department: string | null;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  dayStatus: string | null;
  earned: string | null;
}

interface DayDetail {
  date: string;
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
 * The cell's dominant state. Order matters and is not arbitrary: a holiday that
 * somebody worked is still a holiday, and an absence is the thing an owner opened the
 * calendar to find, so it outranks a normal present day.
 */
function tone(day: CalendarDay): {
  fill: string;
  ink: string;
  letter: string;
  label: string;
} {
  if (day.holidayName) {
    return {
      fill: "bg-holiday/18",
      ink: "text-holiday",
      letter: "F",
      label: day.holidayName,
    };
  }
  if (day.isWeekOff) {
    return {
      fill: "bg-weekoff/18 hatch",
      ink: "text-ink2",
      letter: "W",
      label: "Week off",
    };
  }
  if (day.absent > 0) {
    return {
      fill: "bg-absent-soft/18",
      ink: "text-absent",
      letter: "A",
      label: "Absences",
    };
  }
  if (day.leave > 0) {
    return {
      fill: "bg-leave-soft/18",
      ink: "text-leave",
      letter: "L",
      label: "Leave",
    };
  }
  if (day.halfDay > 0) {
    return {
      fill: "bg-half-soft/18",
      ink: "text-half",
      letter: "H",
      label: "Half days",
    };
  }
  if (day.present > 0) {
    return {
      fill: "bg-present-soft/18",
      ink: "text-present",
      letter: "P",
      label: "All present",
    };
  }
  return {
    fill: "bg-raised",
    ink: "text-ink3",
    letter: "—",
    label: "Nothing recorded",
  };
}

const STATUS_LABEL: Record<string, string> = {
  present: "Present",
  half_day: "Half day",
  absent: "Absent",
  leave: "Leave",
  weekend: "Week off",
  holiday: "Holiday",
};

export function MonthCalendar({
  days,
  timezone,
}: {
  days: CalendarDay[];
  /**
   * The company's zone. Required, not defaulted: a punch shown in UTC is off by five
   * and a half hours for every Indian company, and a silent default is exactly how
   * that ships unnoticed.
   */
  timezone: string;
}) {
  const [selected, setSelected] = useState<string | null>(null);

  if (days.length === 0) {
    return (
      <p className="mt-4 text-body text-ink3">
        No days in this period.
      </p>
    );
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
      <div className="mt-4 space-y-8">
        {[...months.entries()].map(([key, monthDays]) => (
          <MonthGrid
            key={key}
            days={monthDays}
            onSelect={(date) => setSelected(date)}
          />
        ))}
      </div>

      <p className="mt-4 text-label text-ink3">
        P present · H half day · A absent · L leave · W week off · F festival.
        Letters are shown alongside the colours so the calendar reads without relying
        on colour vision, and week-offs are hatched so it survives a black-and-white
        printer. Select any date for that day&rsquo;s record.
      </p>

      <DayDrawer
        date={selected}
        timezone={timezone}
        onClose={() => setSelected(null)}
      />
    </>
  );
}

function MonthGrid({
  days,
  onSelect,
}: {
  days: CalendarDay[];
  onSelect: (date: string) => void;
}) {
  const first = days[0];
  if (!first) return null;

  // Blank cells so the first day lands under its real weekday column.
  const leadingBlanks = weekdayOf(first.date);

  return (
    <section>
      <h3 className="mb-2 font-display text-h1 font-bold uppercase tracking-tight text-brand-ink">
        {monthTitle(first.date)}
      </h3>

      {/* One bordered sheet whose cells share hairlines, like a printed calendar. */}
      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-card border border-line bg-line/60">
        {WEEKDAYS.map((weekday, index) => (
          <div
            key={weekday.full}
            className={`bg-surface py-2 text-center font-display text-label font-semibold uppercase tracking-wide ${
              // Sunday and Saturday named in their own colours, the way a wall
              // calendar prints them. This is the weekday HEADING, not the day's
              // state — a Saturday the company works is still headed Saturday.
              index === 0
                ? "text-leave"
                : index === 6
                  ? "text-brand-ink"
                  : "text-ink2"
            }`}
          >
            <span aria-hidden="true">{weekday.short}</span>
            <span className="sr-only">{weekday.full}</span>
          </div>
        ))}

        {Array.from({ length: leadingBlanks }, (_, i) => (
          <div
            key={`blank-${i}`}
            aria-hidden="true"
            className="min-h-[74px] bg-surface"
          />
        ))}

        {days.map((day) => {
          const t = tone(day);
          const dow = weekdayOf(day.date);
          return (
            <button
              key={day.date}
              type="button"
              onClick={() => onSelect(day.date)}
              // aria-label carries the whole cell, because the visible content is a
              // number and a letter and reads as gibberish out of context. The weekday
              // is named in full here: a screen reader user has no column heading to
              // follow across, so "05-08-2026" alone never tells them it was a Wednesday.
              aria-label={`${formatDate(day.date)}, ${weekdayName(day.date)}: ${t.label}`}
              className={`flex min-h-[74px] flex-col items-center justify-start p-1.5 text-center transition-colors duration-micro hover:brightness-[0.97] ${t.fill}`}
            >
              <span className="flex w-full items-start justify-between gap-1">
                <span
                  // The date, large. Sunday reads in the leave red the way it is
                  // printed on a wall calendar; a festival takes the holiday colour.
                  className={`tnum text-h1 font-semibold leading-none ${
                    day.holidayName
                      ? "text-holiday"
                      : dow === 0
                        ? "text-leave"
                        : "text-ink"
                  }`}
                >
                  {day.date.slice(-2)}
                </span>
                {/* The letter, not the colour, is what carries the state. */}
                <span
                  className={`text-label font-semibold leading-none ${t.ink}`}
                  aria-hidden="true"
                >
                  {t.letter}
                </span>
              </span>

              {/*
               * The weekday, on the cell.
               *
               * The column heading above already answers it for anyone reading the grid
               * as a grid — but an owner scanning for one date reads a single cell, and
               * on a phone the seven columns are narrow enough that the heading is a long
               * way from the bottom rows. Left-aligned under the date, muted, so it never
               * competes with the number.
               */}
              <span
                aria-hidden="true"
                className={`mt-0.5 block w-full text-left text-[9px] uppercase leading-none tracking-wide ${
                  dow === 0 ? "text-leave/70" : "text-ink3"
                }`}
              >
                {weekdayName(day.date).slice(0, 3)}
              </span>

              {day.holidayName && (
                <span className="mt-1 line-clamp-2 w-full text-[10px] font-medium uppercase leading-tight text-holiday">
                  {day.holidayName}
                </span>
              )}

              {/* The counts, only when there is something to say. */}
              {!day.holidayName && !day.isWeekOff && (
                <span className="mt-auto flex w-full flex-wrap justify-center gap-x-1.5 text-[10px] leading-tight">
                  {day.present > 0 && (
                    <span className="tnum text-present">{day.present}P</span>
                  )}
                  {day.halfDay > 0 && (
                    <span className="tnum text-half">{day.halfDay}H</span>
                  )}
                  {day.absent > 0 && (
                    <span className="tnum text-absent">{day.absent}A</span>
                  )}
                  {day.leave > 0 && (
                    <span className="tnum text-leave">{day.leave}L</span>
                  )}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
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

      {detail && (
        <>
          {detail.holidayName && (
            <p className="mb-4 inline-flex items-center gap-1.5 rounded-pill border border-line bg-holiday/18 px-2 py-0.5 text-label font-medium text-holiday">
              <span aria-hidden="true">F</span>
              {detail.holidayName}
            </p>
          )}

          {/* The summary §8.3 asks for, in the console's joined-cell grid. */}
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line/60">
            <Cell label="Present" value={detail.summary.present} ink="text-present" />
            <Cell label="Half day" value={detail.summary.halfDay} ink="text-half" />
            <Cell label="Absent" value={detail.summary.absent} ink="text-absent" />
            <Cell label="Leave" value={detail.summary.leave} ink="text-leave" />
            <div className="col-span-2 bg-surface p-3">
              <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">
                Payable for the day
              </dt>
              <dd className="tnum mt-1 text-kpi text-ink">
                {formatMoney(detail.summary.payable)}
              </dd>
            </div>
          </dl>

          <ul className="mt-5 divide-y divide-line">
            {detail.members.map((member) => (
              <li key={member.id} className="flex items-baseline justify-between gap-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-body font-medium text-ink">{member.name}</p>
                  <p className="text-label text-ink3">
                    {member.employeeCode ?? "—"}
                    {member.department ? ` · ${member.department}` : ""}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-label text-ink2">
                    {member.dayStatus
                      ? (STATUS_LABEL[member.dayStatus] ?? member.dayStatus)
                      : "Nothing recorded"}
                  </p>
                  <p className="tnum text-label text-ink3">
                    {/* An em dash rather than 00:00 — a day with no punch has no time,
                        and a zero would read as midnight. */}
                    {member.firstIn ? formatTime(member.firstIn, timezone) : "—"}
                    {member.lastOut ? ` → ${formatTime(member.lastOut, timezone)}` : ""}
                    {member.earned ? ` · ${formatMoney(member.earned)}` : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>

          {detail.members.length === 0 && (
            <p className="mt-4 text-body text-ink2">Nobody is on the roster yet.</p>
          )}
        </>
      )}
    </Drawer>
  );
}

function Cell({
  label,
  value,
  ink,
}: {
  label: string;
  value: number;
  ink: string;
}) {
  return (
    <div className="bg-surface p-3">
      <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">
        {label}
      </dt>
      <dd className={`tnum mt-1 text-h1 font-semibold ${ink}`}>{value}</dd>
    </div>
  );
}

'use client';

import { formatDate, weekdayName, weekdayOf, WEEKDAY_NAMES } from '../../lib/dates';

/**
 * §9 — one employee's month, laid out as a wall calendar.
 *
 * THE SAME SHAPE AS THE OWNER'S (§8.3 / MonthCalendar): Sunday first, weekday names
 * across the top, one cell per day of the month whether or not anything was recorded on
 * it, and a LETTER in every cell so the state survives colour blindness and a
 * black-and-white printout.
 *
 * THE WHOLE CELL IS THE COLOUR OF THE DAY — green present, yellow half day, red absent,
 * grey week off, and nothing at all for a day still to come. It used to be a
 * four-pixel strip under the date, which asked somebody to find a hairline of colour in
 * each of thirty boxes to learn how their month had gone. Filled, the month reads from
 * across the room: a run of green, where the red is, where the weekends fall. The hues
 * are the owner's (MonthCalendar `tone`) — the same tokens, so a day is the same colour
 * on both consoles — laid on more heavily here; see FILL for why.
 *
 * It used to be a plain 7-across strip of whatever attendance rows came back, which had
 * two faults that compounded each other. Days with no row — every Sunday, because the
 * markAbsent job skips week-offs, and every day still to come in the month — were simply
 * absent from the list, so a month read 01, 03, 04, 05. And with nothing anchoring a cell
 * to a weekday column, the seven-wide grid put those four numbers in the first four
 * boxes: the 03 sat under where Monday should be, and the whole thing looked like a
 * calendar while being one day of the week out. Nobody can spot their own Sunday in that.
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
  unrecorded?: 'absent' | 'leave' | 'before_joining' | 'upcoming' | null;
  isWeekOff: boolean;
  holidayName: string | null;
}

const LETTER: Record<string, string> = {
  present: 'P',
  half_day: 'H',
  absent: 'A',
  leave: 'L',
  weekend: 'W',
  holiday: 'F',
};

const LABEL: Record<string, string> = {
  present: 'Present',
  half_day: 'Half day',
  absent: 'Absent',
  leave: 'Leave',
  weekend: 'Week off',
  holiday: 'Holiday',
};

/**
 * The cell's background, per status. Written out in full rather than assembled from a
 * token name, because Tailwind only emits a class it can find as a literal string.
 *
 * AT 45%, NOT THE 18% OF A STATUS CHIP. At 18% these were tried first and were honest
 * to the token and useless to the reader: on the dark theme green came out as teal-black
 * and the half-day gold as grey, and "which days was I absent" was still a matter of
 * reading letters. The point of filling the cell is that the colour can be seen from the
 * other side of a desk, so the fill is strong — and everything printed ON it is plain
 * ink (see the cell), because a green letter on a green cell is how a strong fill costs
 * a calendar its legibility.
 *
 * The week off is hatched as well as grey, as it is on the owner's calendar: grey is
 * the one fill here that a black-and-white printout cannot tell from "nothing".
 */
const FILL: Record<string, string> = {
  present: 'bg-present-soft/45',
  half_day: 'bg-half-soft/45',
  absent: 'bg-absent-soft/45',
  leave: 'bg-leave-soft/45',
  weekend: 'bg-weekoff/45 hatch',
  holiday: 'bg-holiday/45',
};

/**
 * The border round each date box: the day's own colour at full strength.
 *
 * A BOX INSIDE EACH CELL OF A RULED TABLE. Both halves are needed. The ruled sheet alone
 * — how a printed calendar is drawn — ran the fills into each other, so three absences
 * in a row read as one red slab. Boxes alone, floating with gaps between them, stopped
 * looking like a calendar at all: no frame, no header band, and holes where the month
 * did not start on a Sunday. So the table is the calendar, and the box is the day's
 * status sitting inside its cell with a margin of plain surface round it.
 *
 * The solid token over its own 45% tint, so the edge is always a clear step stronger
 * than the fill it surrounds, in both themes, without a second palette.
 */
const EDGE: Record<string, string> = {
  present: 'border-present-soft',
  half_day: 'border-half-soft',
  absent: 'border-absent-soft',
  leave: 'border-leave-soft',
  weekend: 'border-weekoff',
  holiday: 'border-holiday',
};

/**
 * A day with no colour of its own has no box either — its table cell already rules it
 * off, and a second line just inside the first is a calendar drawn twice.
 */
const PLAIN_EDGE = 'border-transparent';

/** The key under the grid, in the order a month is usually read. */
const LEGEND = ['present', 'half_day', 'absent', 'leave', 'weekend', 'holiday'] as const;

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
 * THERE IS NO "NOT MARKED". A working day this person was expected on, with nothing
 * recorded, is an ABSENCE — the server says so (`unrecorded`) and the cell is drawn red
 * with an A, exactly like one the nightly job has already written down. That leaves two
 * kinds of empty cell, and they are told apart rather than sharing a blank:
 *
 *   before joining   dimmed, with a dash. Somebody who joined on the 8th was not absent
 *                    on the 1st, and a red cell there would be an absence their payslip
 *                    has never heard of.
 *   still to come    nothing at all. Nobody has missed a day that has not happened.
 */
function state(day: PersonalDay): {
  letter: string;
  label: string;
  fill: string;
  edge: string;
  /** Drawn faded: a day that was never this person's to attend. */
  dim?: boolean;
} {
  const of = (status: string, label: string) => ({
    letter: LETTER[status] ?? '',
    label,
    fill: FILL[status] ?? '',
    edge: EDGE[status] ?? PLAIN_EDGE,
  });

  if (day.holidayName) return of('holiday', day.holidayName);

  /*
   * THE RECORDED STATUS IS DRAWN AS IT IS, TODAY INCLUDED. It is tempting to soften a
   * red "absent" on today's cell for somebody who has checked in — and it would be
   * wrong, which is why this note is here. The status is not waiting for a check-out:
   * `deriveDayStatus` marks an on-time arrival PRESENT the moment they punch in. A row
   * that reads 'absent' with a check-in on it is somebody who arrived after the
   * company's absent-after cutoff, and absent is what the rules say that day is.
   */
  if (day.dayStatus) {
    return of(day.dayStatus, LABEL[day.dayStatus] ?? day.dayStatus.replace('_', ' '));
  }
  if (day.unrecorded === 'absent') return of('absent', 'Absent — nothing was recorded');
  if (day.unrecorded === 'leave') return of('leave', 'Leave');
  if (day.isWeekOff) return of('weekend', 'Week off');
  if (day.unrecorded === 'before_joining') {
    // Dashed: a box for a day that was never this person's, drawn as not quite there.
    return {
      letter: '–',
      label: 'Before your joining date',
      fill: '',
      edge: 'border-line border-dashed',
      dim: true,
    };
  }
  return { letter: '', label: 'Still to come', fill: '', edge: PLAIN_EDGE };
}

function monthTitle(date: string): string {
  return new Date(`${date}T00:00:00Z`)
    .toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .toUpperCase();
}

export function PersonalCalendar({
  days,
  today,
}: {
  days: PersonalDay[];
  /**
   * The company's LOCAL date, from the server — it outlines today's cell. Optional so
   * the calendar can be drawn for a past period, where there is no today on it.
   */
  today?: string;
}) {
  if (days.length === 0) {
    return <p className="mt-4 text-body text-ink3">No days in this period.</p>;
  }

  /*
   * ONE TABLE PER CALENDAR MONTH. The dashboard's filter can now ask for a year or any
   * span between two dates, and a single seven-wide grid of 365 cells is a ribbon, not a
   * calendar — nobody can find the 14th of March in it. Split by month, a year is twelve
   * small calendars, each headed with its name and starting under its real weekday. The
   * owner's calendar does the same, for the same reason.
   */
  const months = new Map<string, PersonalDay[]>();
  for (const day of days) {
    const month = day.date.slice(0, 7);
    const list = months.get(month) ?? [];
    list.push(day);
    months.set(month, list);
  }

  return (
    <>
      <div className="mt-1 space-y-6">
        {[...months.entries()].map(([month, monthDays]) => (
          <MonthTable key={month} days={monthDays} today={today} />
        ))}
      </div>

      {/*
       * THE KEY, DRAWN FROM THE SAME TABLES AS THE CELLS. It was a sentence of letters on
       * the page that rendered this; with the cells now coloured, a key that shows the
       * colour is the one a reader can match by eye — and one built from FILL and LETTER
       * cannot name a colour the grid does not use.
       */}
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-label text-ink2">
        {LEGEND.map((status) => (
          <li key={status} className="flex items-center gap-1.5">
            {/* A date box in miniature: the same fill inside the same edge. */}
            <span
              aria-hidden="true"
              className={`flex h-5 w-5 items-center justify-center rounded-ctl border text-[10px] font-semibold leading-none text-ink ${FILL[status] ?? ''} ${EDGE[status] ?? PLAIN_EDGE}`}
            >
              {LETTER[status]}
            </span>
            {LABEL[status]}
          </li>
        ))}
        {/*
         * Only when the month has such days — which is the month somebody joined in and
         * no other. A key entry for something that is not on the grid is one more thing
         * to read and nothing to match it to.
         */}
        {days.some((day) => state(day).dim) && (
          <li className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="flex h-5 w-5 items-center justify-center rounded-ctl border border-dashed border-line text-[10px] font-semibold leading-none text-ink3"
            >
              –
            </span>
            Before joining
          </li>
        )}
      </ul>
    </>
  );
}

/** One month — or the part of one that falls inside the period — as a ruled table. */
function MonthTable({ days, today }: { days: PersonalDay[]; today: string | undefined }) {
  const first = days[0];
  if (!first) return null;

  // Blank cells so the first day lands under its real weekday instead of under Sunday.
  const leadingBlanks = weekdayOf(first.date);
  // And as many after the last day as it takes to finish that week.
  const trailingBlanks = (7 - ((leadingBlanks + days.length) % 7)) % 7;

  return (
    <section>
      <p className="font-mono text-label uppercase tracking-[0.08em] text-ink3">
        {monthTitle(first.date)}
      </p>

      {/*
       * A RULED TABLE: a frame, a header band, and a hairline between every cell — drawn
       * by letting the container's line colour show through one-pixel gaps. Every cell is
       * an opaque surface, so the tinted box inside it is mixed with the card and not
       * with the rule colour behind.
       */}
      <div className="mt-3 grid grid-cols-7 gap-px overflow-hidden rounded-card border border-line bg-line">
        {WEEKDAY_NAMES.map((name, index) => (
          <div
            key={name}
            // The header band: a shade off the cells, the way a table's first row is.
            className={`bg-raised py-2 text-center font-display text-label font-semibold uppercase tracking-wide ${
              // Sunday and Saturday in their own colours, the way a wall calendar prints
              // them. This is the HEADING — a Saturday the company works is still headed
              // Saturday; whether it is off is the cell's business, not the column's.
              index === 0 ? 'text-leave' : index === 6 ? 'text-brand-ink' : 'text-ink2'
            }`}
          >
            <span aria-hidden="true">{name.slice(0, 3)}</span>
            <span className="sr-only">{name}</span>
          </div>
        ))}

        {/* Empty cells, not holes: a table has every cell of every row. */}
        {Array.from({ length: leadingBlanks }, (_, i) => (
          <div key={`blank-${i}`} aria-hidden="true" className="bg-surface" />
        ))}

        {days.map((day) => {
          const s = state(day);
          const dow = weekdayOf(day.date);
          const isToday = day.date === today;
          return (
            /*
             * THE CELL, AND THE BOX IN IT. The outer div is the table cell — opaque, so
             * the hairlines round it stay crisp. The inner one is the day: its fill and
             * its border, inset by a few pixels so the colour never touches the rules.
             */
            <div key={day.date} className="bg-surface p-[3px] sm:p-1">
              <div
                className={`flex h-full min-h-[58px] flex-col items-center rounded-ctl border p-1 ${s.fill} ${
                  // Today is found by its outline — the same mark the owner's calendar
                  // uses — so it stands out whatever the day turns out to be. The ring
                  // sits inside the border, doubling it without moving the box.
                  isToday ? 'border-brand ring-1 ring-inset ring-brand' : s.edge
                }`}
                // The visible content is a number, three letters and a letter, which
                // reads as noise out of context. The label is the whole cell in one
                // sentence.
                title={`${formatDate(day.date)}, ${weekdayName(day.date)} — ${s.label}`}
              >
                {/*
                 * ON A FILLED CELL EVERYTHING IS PLAIN INK. The date used to turn red on
                 * a Sunday and violet on a festival, which was the only colour those
                 * cells had; now the cell itself is grey or violet, and a red numeral on
                 * a grey fill is the least readable thing on the page. The fill says
                 * what kind of day it is — the number only has to be found.
                 *
                 * An unfilled Sunday keeps its red numeral: a company that works
                 * Sundays still has the day printed the way a wall calendar prints it.
                 */}
                <span
                  className={`tnum block text-body font-semibold leading-none ${
                    s.dim ? 'text-ink3' : !s.fill && dow === 0 ? 'text-leave' : 'text-ink'
                  }`}
                >
                  {day.date.slice(-2)}
                </span>
                {/* The weekday, on the cell itself. The column heading answers it for a
                    reader following the grid down; this answers it for one glance at one
                    date, which is how somebody checks a single day of their own month. */}
                <span
                  className={`mt-0.5 block text-[9px] uppercase leading-none tracking-wide ${
                    s.fill ? 'text-ink2' : 'text-ink3'
                  }`}
                >
                  {weekdayName(day.date).slice(0, 3)}
                </span>
                {/* The letter is what carries the state; the fill behind it is
                    reinforcement. `min-h` keeps an unmarked cell the height of the rest. */}
                <span
                  className={`mt-2 block min-h-[12px] text-label font-semibold leading-none ${
                    s.dim ? 'text-ink3' : 'text-ink'
                  }`}
                >
                  {s.letter}
                </span>
              </div>
            </div>
          );
        })}

        {/* The last row finished out, so the frame closes on a full week. */}
        {Array.from({ length: trailingBlanks }, (_, i) => (
          <div key={`tail-${i}`} aria-hidden="true" className="bg-surface" />
        ))}
      </div>
    </section>
  );
}

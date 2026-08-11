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
  /** NULL for a day with no attendance row — the future, or nothing yet classified. */
  dayStatus: string | null;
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

const STRIP: Record<string, string> = {
  present: 'bg-present-soft',
  half_day: 'bg-half-soft',
  absent: 'bg-absent-soft',
  leave: 'bg-leave-soft',
  weekend: 'bg-weekoff',
  holiday: 'bg-holiday',
};

/**
 * What the cell says.
 *
 * A FESTIVAL OUTRANKS the attendance row, the same way it does on the owner's calendar —
 * a holiday somebody worked is still a holiday, and the two consoles must never disagree
 * about what the 15th of August was.
 *
 * The week-off comes last and only when there is no row at all, because deriveDayStatus
 * already classifies a worked week-off as 'weekend'. It is what fills in the FUTURE:
 * next Sunday has no attendance and never will, and is still a Sunday off.
 */
function state(day: PersonalDay): { letter: string; label: string; strip: string } {
  if (day.holidayName) {
    return { letter: 'F', label: day.holidayName, strip: STRIP.holiday ?? 'bg-line' };
  }
  if (day.dayStatus) {
    return {
      letter: LETTER[day.dayStatus] ?? '·',
      label: LABEL[day.dayStatus] ?? day.dayStatus.replace('_', ' '),
      strip: STRIP[day.dayStatus] ?? 'bg-line',
    };
  }
  if (day.isWeekOff) {
    return { letter: 'W', label: 'Week off', strip: STRIP.weekend ?? 'bg-line' };
  }
  return { letter: '·', label: 'Nothing recorded', strip: 'bg-line/40' };
}

function monthTitle(date: string): string {
  return new Date(`${date}T00:00:00Z`)
    .toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .toUpperCase();
}

export function PersonalCalendar({ days }: { days: PersonalDay[] }) {
  const first = days[0];
  if (!first) return <p className="mt-4 text-body text-ink3">No days in this period.</p>;

  // Blank cells so the 1st lands under its real weekday instead of always under Sunday.
  const leadingBlanks = weekdayOf(first.date);

  return (
    <>
      <p className="mt-1 font-mono text-label uppercase tracking-[0.08em] text-ink3">
        {monthTitle(first.date)}
      </p>

      <div className="mt-3 grid grid-cols-7 gap-px overflow-hidden rounded-card border border-line bg-line/60">
        {WEEKDAY_NAMES.map((name, index) => (
          <div
            key={name}
            className={`bg-surface py-1.5 text-center font-display text-label font-semibold uppercase tracking-wide ${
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

        {Array.from({ length: leadingBlanks }, (_, i) => (
          <div key={`blank-${i}`} aria-hidden="true" className="min-h-[62px] bg-surface" />
        ))}

        {days.map((day) => {
          const s = state(day);
          const dow = weekdayOf(day.date);
          return (
            <div
              key={day.date}
              className="flex min-h-[62px] flex-col items-center bg-surface p-1"
              // The visible content is a number, three letters and a letter, which reads
              // as noise out of context. The label is the whole cell in one sentence.
              title={`${formatDate(day.date)}, ${weekdayName(day.date)} — ${s.label}`}
            >
              <span
                className={`tnum block text-body font-semibold leading-none ${
                  day.holidayName ? 'text-holiday' : dow === 0 ? 'text-leave' : 'text-ink'
                }`}
              >
                {day.date.slice(-2)}
              </span>
              {/* The weekday, on the cell itself. The column heading answers it for a
                  reader following the grid down; this answers it for one glance at one
                  date, which is how somebody checks a single day of their own month. */}
              <span className="mt-0.5 block text-[9px] uppercase leading-none tracking-wide text-ink3">
                {weekdayName(day.date).slice(0, 3)}
              </span>
              <span className={`mt-1 block h-1 w-full rounded-pill ${s.strip}`} aria-hidden="true" />
              <span className="mt-0.5 block text-[10px] leading-none text-ink3">
                {s.letter}
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}

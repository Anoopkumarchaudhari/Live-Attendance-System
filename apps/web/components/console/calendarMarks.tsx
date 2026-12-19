import { shares, type Band, type CalendarDay } from "../../lib/monthCalendar";

/**
 * The marks the owner's calendar is drawn with, shared by the grid and the panels beside
 * it so a day can never be one colour in its cell and another in its summary.
 *
 * Every class is written out in full: Tailwind only emits a class it can find as a
 * literal string.
 */

/** A subscription that runs out on a date the calendar shows. */
export interface Renewal {
  date: string;
  name: string;
  autoRenew: boolean;
}

/**
 * THE TILE A JUDGED DAY SITS ON, and how strongly each one is tinted is the point.
 *
 * A good day is barely green and a low day is plainly red, so in a month that went well
 * the two days that did not are the first thing seen. In a month that went badly the
 * sheet is warm rather than a slab: the tint stays light enough for the numbers on it to
 * be read.
 */
export const TILE: Record<Band, string> = {
  good: "border-present-soft/30 bg-present-soft/12 hover:bg-present-soft/18",
  fair: "border-half-soft/60 bg-half-soft/25 hover:bg-half-soft/30",
  low: "border-absent-soft/45 bg-absent-soft/18 hover:bg-absent-soft/25",
};

/** The rate's own ink on that tile. */
export const RATE_INK: Record<Band, string> = {
  good: "text-present",
  fair: "text-half",
  low: "text-absent",
};

export const DOT: Record<Band, string> = {
  good: "bg-present",
  fair: "bg-half",
  low: "bg-absent",
};

/** The bars, in the fill half of each status pair. */
export const BAR: Record<Band, string> = {
  good: "bg-present-soft",
  fair: "bg-half-soft",
  low: "bg-absent-soft",
};

/**
 * How the day divided: present, half day, leave, absent — left to right, best to worst.
 *
 * ON ITS OWN OPAQUE TRACK, so the segments keep their token colours whatever the cell
 * behind them is tinted. Decorative: the numbers it stands for are in the cell's label
 * and, in full, in the panel and the drawer.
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

/** The departments a day hit hardest, under its counts. */
export function AbsentIn({
  departments,
}: {
  departments: readonly { name: string; absent: number }[];
}) {
  return (
    <ul className="mt-3 space-y-0.5 border-t border-line pt-2 text-label text-ink2">
      {departments.map((dept) => (
        <li key={dept.name} className="flex justify-between gap-2">
          <span className="truncate">{dept.name}</span>
          <span className="tnum shrink-0 text-ink3">{dept.absent} absent</span>
        </li>
      ))}
    </ul>
  );
}

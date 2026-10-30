"use client";

import Link from "next/link";
import { deltaLabel, deltaTone, type NowCell } from "../../../lib/dashboard";
import { compact } from "../../../lib/monthCalendar";
import { formatDate, weekdayShort } from "../../../lib/dates";

/**
 * The "Now" sheet — six live numbers, always about this minute, whatever period the
 * rest of the page is on.
 *
 * WHAT IT REPLACES. Nine tiles, period-aware: pick March and "Present" became a
 * person-day total for March while "Live now" stayed this morning's, and the two read
 * as the same kind of number. The sheet is one kind of number now — today's — and the
 * period's totals live in the calendar's own strip, which is where they are read.
 *
 * THE DENOMINATOR IS IN EVERY CELL. "31" means nothing; "31 of 46" is the answer. The
 * roster headcount is not a cell of its own any more, it is the "of".
 *
 * THE DELTA IS AGAINST THE SAME WEEKDAY LAST WEEK, because that is the comparison an
 * owner actually makes — a Monday against a Monday, not against yesterday's Sunday. The
 * server says which day it compared and whether the comparison is meaningful (null
 * when last week's day was a holiday); the chip is simply not drawn in that case.
 */

export interface NowData {
  date: string;
  comparedTo: string;
  headcount: number;
  expected: number;
  live: number;
  checkedIn: number;
  checkedOut: number;
  absent: number;
  onLeave: number;
  halfDay: number;
  deltas: {
    checkedIn: number | null;
    checkedOut: number | null;
    absent: number | null;
    onLeave: number | null;
    halfDay: number | null;
  };
}

/** The drawer each cell opens — the tile keys the API already understands. */
export type NowTile = "live" | "checked_in" | "checked_out" | "absent" | "leave" | "half_day";

const CELLS: {
  key: NowCell;
  tile: NowTile;
  label: string;
  value: (now: NowData) => number;
  delta: (now: NowData) => number | null;
}[] = [
  { key: "live", tile: "live", label: "Live now", value: (n) => n.live, delta: () => null },
  { key: "checkedIn", tile: "checked_in", label: "Checked in", value: (n) => n.checkedIn, delta: (n) => n.deltas.checkedIn },
  { key: "checkedOut", tile: "checked_out", label: "Checked out", value: (n) => n.checkedOut, delta: (n) => n.deltas.checkedOut },
  { key: "absent", tile: "absent", label: "Absent", value: (n) => n.absent, delta: (n) => n.deltas.absent },
  { key: "onLeave", tile: "leave", label: "On leave", value: (n) => n.onLeave, delta: (n) => n.deltas.onLeave },
  { key: "halfDay", tile: "half_day", label: "Half day", value: (n) => n.halfDay, delta: (n) => n.deltas.halfDay },
];

const TONE = {
  good: "bg-present-soft/18 text-present",
  bad: "bg-absent-soft/18 text-absent",
  flat: "bg-raised text-ink3",
} as const;

/**
 * Two presentations of one sheet — spaced cards on a phone, one joined sheet from lg,
 * exactly as the tiles were, so the console keeps its one idiom for a row of numbers.
 */
const GRID =
  "grid grid-cols-2 gap-3 sm:grid-cols-3 " +
  "lg:grid-cols-6 lg:gap-px lg:overflow-hidden lg:rounded-card lg:border lg:border-line lg:bg-line/60";

const CELL =
  "min-h-[104px] rounded-card border border-line/60 bg-surface p-4 shadow-card " +
  "lg:rounded-none lg:border-0 lg:shadow-none";

export function NowSheet({
  now,
  onOpen,
}: {
  now: NowData;
  onOpen: (tile: NowTile, label: string) => void;
}) {
  return (
    <section aria-labelledby="now-heading">
      <SheetHeading date={now.date} headcount={now.headcount} />
      <ul className={`mt-2 ${GRID}`}>
        {CELLS.map((cell) => {
          const value = cell.value(now);
          const delta = cell.delta(now);
          const tone = delta === null ? null : deltaTone(cell.key, delta);
          return (
            <li key={cell.key}>
              <button
                type="button"
                onClick={() => onOpen(cell.tile, cell.label)}
                className={`${CELL} h-full w-full text-left transition-colors duration-micro ease-out hover:bg-raised`}
              >
                <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
                  {cell.label}
                </span>
                <span className="mt-2 flex items-baseline gap-1.5">
                  <span className="tnum text-kpi text-ink">{compact(value)}</span>
                  <span className="tnum text-label text-ink3">of {compact(now.expected)}</span>
                </span>
                {/*
                 * Drawn only when the server offered a comparison. Never "—": a chip
                 * that says nothing is a chip somebody will try to read.
                 */}
                {delta !== null && tone && (
                  <span
                    className={`tnum mt-1.5 inline-flex items-center rounded-pill px-2 py-0.5 text-label ${TONE[tone]}`}
                  >
                    {deltaLabel(delta, now.comparedTo)}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** "NOW · THU 29 OCT" on the left, the roster on the right. */
function SheetHeading({ date, headcount }: { date: string; headcount: number }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h2
        id="now-heading"
        className="font-mono text-label uppercase tracking-[0.08em] text-ink3"
      >
        Now · <span className="tnum">{weekdayShort(date)} {formatDate(date)}</span>
      </h2>
      <span className="tnum text-label text-ink3">
        {compact(headcount)} on the roster
      </span>
    </div>
  );
}

/** The sheet before its numbers land: the same six cells at the same height. */
export function NowSheetSkeleton() {
  return (
    <div>
      <div className="skeleton h-4 w-40 bg-line/25" />
      <ul className={`mt-2 ${GRID}`} aria-hidden="true">
        {CELLS.map((cell) => (
          <li key={cell.key} className={CELL}>
            <div className="skeleton h-3 w-20 bg-line/25" />
            <div className="skeleton mt-3 h-8 w-24 bg-line/25" />
            <div className="skeleton mt-2 h-4 w-28 bg-line/25" />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A company with nobody on it yet. One card and one action — not six zeros, which
 * read as six things having gone wrong.
 */
export function EmptyRoster() {
  return (
    <div className="rounded-card border border-line bg-surface p-6 text-center shadow-card lg:shadow-none">
      <p className="font-display text-h1 font-bold uppercase tracking-tight text-brand-ink">
        Add your first employee
      </p>
      <p className="mx-auto mt-2 max-w-md text-body text-ink2">
        Share your company code with your staff, or approve the people already waiting.
        The dashboard fills in from their first punch.
      </p>
      <Link href="/owner/employees" className="btn btn-primary mt-5">
        Go to Employees
      </Link>
    </div>
  );
}

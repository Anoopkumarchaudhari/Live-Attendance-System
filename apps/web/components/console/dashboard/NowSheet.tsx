"use client";

import Link from "next/link";
import { deltaLabel, deltaTone, type NowCell } from "../../../lib/dashboard";
import { compact } from "../../../lib/monthCalendar";
import { formatDate, weekdayShort } from "../../../lib/dates";
import { Ring, RingKey, type RingPart } from "./Ring";

/**
 * The "Now" sheet — a ring and six live numbers, always about this minute, whatever
 * period the rest of the page is on.
 *
 * THE RING IS THE HEADLINE: of everybody on the roster, who is in on time, who came late,
 * who is on leave and who is not in yet. The last of those is drawn in the neutral track
 * and not in red — at nine in the morning most of a company is "not in yet", and that is
 * a morning, not a problem. The tiles beside it are the same people by name: each opens
 * its list.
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
  /** Of `checkedIn`, those who arrived after the shift start. */
  late: number;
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

/** The status each tile counts, as a mark beside its name — the calendar's own colours. */
const MARK: Record<NowCell, string> = {
  live: "bg-brand",
  checkedIn: "bg-present",
  checkedOut: "bg-ink3",
  absent: "bg-absent",
  onLeave: "bg-leave",
  halfDay: "bg-half",
};

const GRID = "grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3";

const CELL = "min-h-[96px] rounded-card border border-line/60 bg-raised p-3 sm:p-4";

/** The sheet's own frame: the ring on the left from md, above the tiles on a phone. */
const SHEET =
  "mt-2 grid grid-cols-1 gap-5 rounded-card border border-line/60 bg-surface p-4 shadow-card sm:p-5 " +
  "md:grid-cols-[176px_minmax(0,1fr)] lg:shadow-none";

/** Everybody on the roster, once each. */
function partsOf(now: NowData): RingPart[] {
  const late = Math.min(now.late, now.checkedIn);
  return [
    { key: "ontime", label: "On time", value: now.checkedIn - late, color: "var(--chart-present)" },
    { key: "late", label: "Late", value: late, color: "var(--chart-halfday)" },
    { key: "leave", label: "On leave", value: now.onLeave, color: "var(--chart-leave)" },
    {
      key: "out",
      label: "Not in yet",
      value: Math.max(0, now.expected - now.checkedIn),
      color: "rgb(var(--line))",
    },
  ];
}

export function NowSheet({
  now,
  onOpen,
}: {
  now: NowData;
  onOpen: (tile: NowTile, label: string) => void;
}) {
  const parts = partsOf(now);
  const rate =
    now.expected > 0 ? Math.min(100, Math.round((now.checkedIn / now.expected) * 100)) : null;

  return (
    <section aria-labelledby="now-heading" className="flex h-full flex-col">
      <SheetHeading date={now.date} headcount={now.headcount} />
      <div className={`${SHEET} flex-1`}>
        <div className="flex items-center gap-5 md:flex-col md:justify-center md:gap-4">
          <Ring
            parts={parts}
            center={rate === null ? "—" : `${rate}%`}
            caption={`${compact(now.checkedIn)} of ${compact(now.expected)} in`}
            label={`Today so far: ${parts.map((p) => `${p.value} ${p.label.toLowerCase()}`).join(", ")}`}
          />
          <RingKey parts={parts} />
        </div>

        {/* Equal rows, so the tiles share whatever height the alerts beside them take. */}
        <ul className={`${GRID} auto-rows-fr`}>
          {CELLS.map((cell) => {
            const value = cell.value(now);
            const delta = cell.delta(now);
            const tone = delta === null ? null : deltaTone(cell.key, delta);
            return (
              <li key={cell.key}>
                <button
                  type="button"
                  onClick={() => onOpen(cell.tile, cell.label)}
                  className={`${CELL} h-full w-full text-left transition-colors duration-micro ease-out hover:border-brand-sub`}
                >
                  <span className="flex items-center gap-1.5 text-label text-ink2">
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 shrink-0 rounded-pill ${MARK[cell.key]}`}
                    />
                    {cell.label}
                  </span>
                  <span className="mt-1.5 flex items-baseline gap-1.5">
                    <span className="tnum text-kpi text-ink">{compact(value)}</span>
                    <span className="tnum text-label text-ink3">
                      {/* Leave is a share of the roster; the rest are shares of who was due. */}
                      of {compact(cell.key === "onLeave" ? now.headcount : now.expected)}
                    </span>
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
      </div>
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

/** The sheet before its numbers land: the ring and the same six cells, at their height. */
export function NowSheetSkeleton() {
  return (
    <div>
      <div className="skeleton h-4 w-40 bg-line/25" />
      <div className={SHEET} aria-hidden="true">
        <div className="skeleton mx-auto h-40 w-40 rounded-pill bg-line/25" />
        <ul className={GRID}>
          {CELLS.map((cell) => (
            <li key={cell.key} className={CELL}>
              <div className="skeleton h-3 w-20 bg-line/25" />
              <div className="skeleton mt-3 h-8 w-24 bg-line/25" />
              <div className="skeleton mt-2 h-4 w-28 bg-line/25" />
            </li>
          ))}
        </ul>
      </div>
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

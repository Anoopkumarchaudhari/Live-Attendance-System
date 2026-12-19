"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { formatDate, formatHhMm, formatWorkedHours, weekdayShort } from "../../../lib/dates";
import { hoursPoints } from "../../../lib/employeeDashboard";
import { formatTime } from "../../../lib/useApi";
import type { PersonalDay } from "../PersonalCalendar";
import { Card, DAY_STATUS_LABEL } from "../../ui/primitives";
import { Ring, RingKey, type RingPart } from "./Ring";
import type { DayStatus } from "@liveattendance/shared";

/**
 * The employee dashboard's own panels: today, the period in one ring, and the hours
 * worked each day.
 */

export interface TodayStatus {
  dayStatus: string;
  liveStatus: string;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
}

export interface Shift {
  start: string;
  fullDayMinutes: number;
  paidLeavePerMonth: number;
}

/**
 * Today: where this person stands, and the one thing to do next.
 *
 * THE CLOCK RUNS WHILE THEY ARE IN. The recorded total is written at check-out, so until
 * then it would say 00:00 to somebody five hours into their day; the minutes since they
 * came in are counted here instead, and replaced by the recorded figure when there is one.
 */
export function TodayCard({
  status,
  notCheckedIn,
  shift,
  timezone,
  className = "",
}: {
  status: TodayStatus | null;
  /** A working day with no check-in and no leave. */
  notCheckedIn: boolean;
  shift: Shift | null;
  timezone: string;
  className?: string;
}) {
  const live = status?.liveStatus === "live" && status.firstIn !== null;
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [live]);

  const worked =
    live && now !== null && status?.firstIn
      ? Math.max(status.workedMinutes, Math.floor((now - Date.parse(status.firstIn)) / 60_000))
      : (status?.workedMinutes ?? 0);
  const full = shift?.fullDayMinutes ?? 0;
  const share = full > 0 ? Math.min(100, Math.round((worked / full) * 100)) : 0;

  const heading = live
    ? "You are checked in"
    : notCheckedIn
      ? "Not checked in yet"
      : status
        ? (DAY_STATUS_LABEL[status.dayStatus as DayStatus] ?? status.dayStatus)
        : "Nothing recorded yet";

  return (
    <Card title="Today" className={className}>
      <p className="flex items-center gap-2 text-h1 text-ink">
        <span
          aria-hidden="true"
          className={`h-2.5 w-2.5 shrink-0 rounded-pill ${live ? "bg-present" : notCheckedIn ? "bg-warn" : "bg-ink3"}`}
        />
        {heading}
      </p>
      {shift && (
        <p className="mt-1 text-label font-normal text-ink3">
          Shift starts {formatHhMm(shift.start)}. A full day is{" "}
          {formatWorkedHours(shift.fullDayMinutes)} hours.
        </p>
      )}

      <dl className="mt-4 grid grid-cols-3 gap-px overflow-hidden rounded-ctl border border-line/60 bg-line/40">
        <Fact label="Clock in" value={formatTime(status?.firstIn ?? null, timezone)} />
        <Fact label="Clock out" value={live ? "—" : formatTime(status?.lastOut ?? null, timezone)} />
        <Fact label="Time at work" value={formatWorkedHours(worked)} />
      </dl>

      {full > 0 && (
        <div className="mt-4">
          <div className="flex justify-between text-label font-normal text-ink3">
            <span>Full day</span>
            <span className="tnum font-semibold text-ink">{share}%</span>
          </div>
          <span
            aria-hidden="true"
            className="mt-1 block h-2.5 overflow-hidden rounded-pill bg-line/40"
          >
            <span
              className="block h-full rounded-pill bg-present-soft"
              style={{ width: `${share}%` }}
            />
          </span>
        </div>
      )}

      <Link
        href="/employee/live"
        className={`btn mt-5 w-full ${notCheckedIn || live ? "btn-primary" : "btn-secondary"}`}
      >
        {notCheckedIn ? "Go and check in" : live ? "Go and check out" : "Open Live"}
      </Link>
    </Card>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 bg-surface px-3 py-2">
      <dt className="text-label font-normal text-ink3">{label}</dt>
      <dd className="tnum truncate text-h2 text-ink">{value}</dd>
    </div>
  );
}

export interface DayTotals {
  presentDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  paidLeaveDays: number;
}

/** The period in one ring: of the days that counted, how many were attended. */
export function AttendanceRing({
  totals,
  lateDays,
  /** How many paid days a month allows, when the period IS a month. Null otherwise. */
  leaveAllowance,
}: {
  totals: DayTotals;
  lateDays: number;
  leaveAllowance: number | null;
}) {
  const attended = totals.presentDays + totals.halfDays;
  // Approved leave is not held against anybody here, as it is not on the owner's side.
  const expected = attended + totals.absentDays;
  const rate = expected > 0 ? Math.round((attended / expected) * 100) : null;

  const parts: RingPart[] = [
    { key: "present", label: "Present", value: totals.presentDays, color: "var(--chart-present)" },
    { key: "half", label: "Half day", value: totals.halfDays, color: "var(--chart-halfday)" },
    { key: "leave", label: "Leave", value: totals.leaveDays, color: "var(--chart-leave)" },
    { key: "absent", label: "Absent", value: totals.absentDays, color: "var(--chart-absent)" },
  ];

  return (
    <>
      <div className="flex items-center gap-6">
        <Ring
          parts={parts}
          center={rate === null ? "—" : `${rate}%`}
          caption={rate === null ? "No days yet" : `${attended} of ${expected} days`}
          label={`Attendance: ${parts.map((p) => `${p.value} ${p.label.toLowerCase()}`).join(", ")}`}
        />
        <RingKey parts={parts} />
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-ctl border border-line/60 bg-line/40">
        <Fact label="Late arrivals" value={String(lateDays)} />
        <Fact
          label="Paid leave used"
          value={
            leaveAllowance === null
              ? String(totals.paidLeaveDays)
              : `${totals.paidLeaveDays} of ${leaveAllowance}`
          }
        />
      </dl>
    </>
  );
}

/**
 * Hours worked each day, against a full day.
 *
 * Bars rather than a line: each day is its own amount, and nothing is true between two of
 * them. Overtime is the part above the full-day line, in a second colour. Days off are
 * left out — a gap for every Sunday makes a pattern that is only the calendar's.
 */
export function HoursChart({
  days,
  today,
  fullDayMinutes,
}: {
  days: readonly PersonalDay[];
  today: string;
  fullDayMinutes: number;
}) {
  const points = hoursPoints(days, today);

  if (points.length === 0) {
    return <p className="py-2 text-body text-ink3">No finished days in this period yet.</p>;
  }

  const total = points.reduce((sum, p) => sum + p.minutes, 0);
  const overtime = points.reduce((sum, p) => sum + p.overtime, 0);
  const worked = points.filter((p) => p.minutes > 0).length;
  // A little headroom, and never shorter than a full day, so the line is always on the chart.
  const top = Math.max(fullDayMinutes, ...points.map((p) => p.minutes)) * 1.08;
  const pct = (minutes: number) => `${(minutes / top) * 100}%`;

  return (
    <>
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        <Head label="Total" value={formatWorkedHours(total)} />
        <Head label="Average day" value={worked > 0 ? formatWorkedHours(total / worked) : "—"} />
        <Head label="Overtime" value={formatWorkedHours(overtime)} />
      </dl>

      <div className="relative mt-5 h-40 border-b border-line">
        {fullDayMinutes > 0 && (
          <div
            aria-hidden="true"
            className="absolute inset-x-0 border-t border-dashed border-ink3/55"
            style={{ bottom: pct(fullDayMinutes) }}
          />
        )}
        <ul className="absolute inset-0 flex items-end gap-[2px] sm:gap-1">
          {points.map((p) => {
            const words = `${weekdayShort(p.date)} ${formatDate(p.date)}: ${formatWorkedHours(p.minutes)} worked${
              p.overtime > 0 ? `, ${formatWorkedHours(p.overtime)} of it overtime` : ""
            }`;
            return (
              <li
                key={p.date}
                title={words}
                className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end"
              >
                <span className="sr-only">{words}</span>
                {p.overtime > 0 && (
                  <span
                    aria-hidden="true"
                    className="mb-[2px] block w-full max-w-[22px] rounded-t-[4px]"
                    style={{ height: pct(p.overtime), background: "var(--chart-halfday)" }}
                  />
                )}
                <span
                  aria-hidden="true"
                  className={`block w-full max-w-[22px] group-hover:opacity-80 ${p.overtime > 0 ? "" : "rounded-t-[4px]"}`}
                  style={{
                    height: p.minutes > 0 ? pct(p.minutes - p.overtime) : "2px",
                    background: p.minutes > 0 ? "var(--chart-salary)" : "rgb(var(--line))",
                  }}
                />
              </li>
            );
          })}
        </ul>
      </div>
      <div aria-hidden="true" className="mt-1 flex gap-[2px] sm:gap-1">
        {points.map((p, index) => (
          <span key={p.date} className="tnum min-w-0 flex-1 text-center text-[10px] text-ink3">
            {/* Every date when there is room; every third once the bars are thin. */}
            {points.length <= 14 || index % 3 === 0 ? Number(p.date.slice(-2)) : ""}
          </span>
        ))}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-label font-normal text-ink2">
        <Key color="var(--chart-salary)">Worked</Key>
        {overtime > 0 && <Key color="var(--chart-halfday)">Overtime</Key>}
        {fullDayMinutes > 0 && (
          <li className="flex items-center gap-2">
            <span aria-hidden="true" className="w-4 border-t border-dashed border-ink3" />
            <span className="tnum">Full day, {formatWorkedHours(fullDayMinutes)}</span>
          </li>
        )}
      </ul>
    </>
  );
}

function Head({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-label font-normal text-ink3">{label}</dt>
      <dd className="tnum text-h1 text-ink">{value}</dd>
    </div>
  );
}

function Key({ color, children }: { color: string; children: string }) {
  return (
    <li className="flex items-center gap-2">
      <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[3px]" style={{ background: color }} />
      {children}
    </li>
  );
}

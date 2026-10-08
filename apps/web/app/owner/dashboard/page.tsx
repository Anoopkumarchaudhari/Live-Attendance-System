"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import {
  useApi,
  authedFetch,
  formatMoney,
  formatTime,
} from "../../../lib/useApi";
/*
 * THE CHARTS ARE LOADED ON DEMAND, and Recharts is the reason.
 *
 * Imported statically it put 116 kB into this route's first load — 251 kB against
 * 103–153 kB for every other page in the console, on the screen an owner opens most
 * mornings. Nothing above these two cards needs it: the KPI tiles, the notice banner and
 * the period filter are all rendered from the same one response, and they are what the
 * page is actually for.
 *
 * `ssr: false` because Recharts measures its container to lay out. Rendering it on the
 * server produces markup for a zero-width box that is immediately thrown away and
 * redrawn, which costs the render twice and flashes once.
 *
 * The skeleton is the same height as the chart it replaces. Without a fixed height the
 * card collapses to nothing and the page below it jumps up, then back down when the
 * chunk lands — which is a worse experience than the 116 kB was.
 */
const ChartFallback = () => (
  <div className="skeleton h-[220px] w-full bg-line/25" aria-hidden="true" />
);

const AttendanceMixChart = dynamic(
  () => import("../../../components/console/Charts").then((m) => m.AttendanceMixChart),
  { ssr: false, loading: ChartFallback },
);

const PayrollCompositionChart = dynamic(
  () =>
    import("../../../components/console/Charts").then((m) => m.PayrollCompositionChart),
  { ssr: false, loading: ChartFallback },
);
import { MonthCalendar } from "../../../components/console/MonthCalendar";
import { formatDate, weekdayName } from "../../../lib/dates";
import {
  PeriodFilter,
  type Period,
  periodQuery,
} from "../../../components/console/PeriodFilter";
import { Drawer } from "../../../components/ui/Drawer";
import {
  Card,
  KpiSkeleton,
  KpiTile,
  Skeleton,
} from "../../../components/ui/primitives";

/**
 * §8.3 / DESIGN_PROMPT §6.1 — the owner dashboard.
 *
 * Nine KPI tiles, two charts, a month calendar. The period selector governs the whole
 * page and is persisted in the URL query string, so a view is shareable and survives
 * a refresh.
 */

interface Dashboard {
  today: string;
  timezone: string;
  period: { from: string; to: string };
  kpis: {
    totalEmployees: number;
    present: number;
    halfDay: number;
    absent: number;
    onLeave: number;
    checkedIn: number;
    checkedOut: number;
    currentlyLive: number;
    todaysPayout: string;
  };
  attendanceMix: {
    date: string;
    present: number;
    halfDay: number;
    absent: number;
    leave: number;
    headcount: number;
    topAffectedDepartments: { name: string; absent: number }[];
  }[];
  payrollComposition: {
    period: string;
    salary: string;
    pf: string;
    allowance: string;
    netPayable: string;
    employeeCount: number;
    changePercent: number | null;
  }[];
  weekOffDays: number[];
  calendar: {
    date: string;
    present: number;
    halfDay: number;
    absent: number;
    leave: number;
    checkedIn: number;
    isWeekOff: boolean;
    holidayName: string | null;
    holidayType: string | null;
  }[];
}

interface Member {
  id: string;
  name: string;
  employeeCode: string | null;
  department: string | null;
  workDate: string | null;
  firstIn: string | null;
  lastOut: string | null;
  dayStatus: string | null;
}

/**
 * The ninth tile is the payout, which has no drawer — there is no list of people
 * behind a sum of money that would tell an owner anything the roster does not.
 */
const TILES = [
  { key: "total", label: "Employees", field: "totalEmployees" },
  { key: "present", label: "Present", field: "present" },
  { key: "half_day", label: "Half day", field: "halfDay" },
  { key: "absent", label: "Absent", field: "absent" },
  { key: "leave", label: "On leave", field: "onLeave" },
  { key: "checked_in", label: "Checked in", field: "checkedIn" },
  { key: "checked_out", label: "Checked out", field: "checkedOut" },
  { key: "live", label: "Live now", field: "currentlyLive" },
] as const;

/**
 * Two presentations of one grid.
 *
 * On a phone: spaced, so each KpiTile reads as its own rounded card — the stat-card row
 * an app puts under its header. From lg up: one bordered sheet whose cells share
 * hairlines, like the step boxes on the signup forms, with `gap-px` over the line
 * colour drawing the internal rules and the tiles going borderless to suit.
 */
const KPI_GRID =
  "grid grid-cols-2 gap-3 sm:grid-cols-3 " +
  // The sheet is what gets the corner; the cells inside stay square and are clipped by
  // it, or the shared hairlines would be notched at all four corners.
  "lg:grid-cols-5 lg:gap-px lg:overflow-hidden lg:rounded-card lg:border lg:border-line lg:bg-line/60";

export default function DashboardPage() {
  /**
   * `null` until the first response: the server owns "what month is it" because it
   * knows the company's timezone, and guessing here from the browser's clock would
   * load the wrong month for anyone travelling.
   */
  const [period, setPeriod] = useState<Period | null>(null);
  /*
   * `null` while the range reads backwards, which stops a half-typed date being sent to
   * a server that can only refuse it. See periodQuery — the screen holds what it has
   * until the date is finished.
   */
  const query = periodQuery(period);

  const { data, error, loading } = useApi<Dashboard>(
    query === null ? null : `/owner/dashboard${query}`,
  );
  const [drawer, setDrawer] = useState<{ tile: string; label: string } | null>(
    null,
  );

  // Adopt the server's period once, so the filter starts on the month it returned.
  useEffect(() => {
    if (!period && data) {
      setPeriod(
        data.period.from === `${data.period.to.slice(0, 7)}-01`
          ? { mode: "month", from: data.period.from, to: data.period.to }
          : { mode: "custom", from: data.period.from, to: data.period.to },
      );
    }
  }, [data, period]);

  if (loading && !data) {
    return (
      <div className="space-y-8">
        {/*
         * The skeleton is the real grid, not a spinner. It also means the tiles do not
         * arrive into an empty page and shove the charts down — §9's zero-layout-shift
         * rule applies to the first paint as much as to the 30-second refresh.
         */}
        <ul className={KPI_GRID}>
          {Array.from({ length: 9 }, (_, i) => (
            <li key={i}>
              <KpiSkeleton />
            </li>
          ))}
          <li aria-hidden="true" className="hatch hidden bg-surface lg:block" />
        </ul>
        <Skeleton className="h-64" />
        <span role="status" className="sr-only">
          Loading the dashboard…
        </span>
      </div>
    );
  }
  if (error)
    return (
      <p role="alert" className="text-body text-leave">
        {error}
      </p>
    );
  if (!data) return null;

  // Whether the labels have to speak in person-days rather than "today".
  const multiDay = data.period.from !== data.period.to;

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
            Dashboard
          </h1>
          <p className="mt-1 text-body text-ink2">
            Today is{' '}
            <span className="tnum">
              {formatDate(data.today)}, {weekdayName(data.today)}
            </span>
            . Showing <span className="tnum">{formatDate(data.period.from)}</span> to{' '}
            <span className="tnum">{formatDate(data.period.to)}</span>.
          </p>
        </div>

        {/* One period for the whole page — tiles, both charts and the calendar. */}
        {period && (
          <PeriodFilter period={period} onChange={setPeriod} today={data.today} />
        )}
      </header>

      {/* Nine tiles. Each of the eight countable ones is a button opening a drawer.
          The tenth cell is a hatched filler so the sheet's grid stays complete. */}
      <ul className={KPI_GRID}>
        {TILES.map((tile) => (
          <li key={tile.key}>
            <KpiTile
              label={tile.label}
              value={data.kpis[tile.field]}
              onClick={() => setDrawer({ tile: tile.key, label: tile.label })}
            />
          </li>
        ))}
        <li>
          <KpiTile
            label={multiDay ? "Payout for period" : "Today’s payout"}
            value={formatMoney(data.kpis.todaysPayout)}
          />
        </li>
        {/* Completes the sheet's grid on desktop; on a phone there is no grid to
            complete, and an empty hatched card would just be a stray tile. */}
        <li aria-hidden="true" className="hatch hidden bg-surface lg:block" />
      </ul>

      {multiDay && (
        <p className="text-label text-ink3">
          Over a range the day counts are person-days — three people absent twice is
          six. Employees is a headcount and Live now is always right now.
        </p>
      )}

      {/* The two charts side by side from xl up: they answer one question together —
          how the month went, and what it cost. */}
      <div className="grid gap-6 xl:grid-cols-2">
        <Card title="Attendance mix">
          <AttendanceMixChart data={data.attendanceMix} />
        </Card>

        <Card title="Payroll composition">
          <PayrollCompositionChart data={data.payrollComposition} />
        </Card>
      </div>

      <Card title="Calendar">
        <MonthCalendar days={data.calendar} timezone={data.timezone} today={data.today} />
      </Card>

      <TileDrawer
        tile={drawer?.tile ?? null}
        label={drawer?.label ?? ""}
        from={data.period.from}
        to={data.period.to}
        timezone={data.timezone}
        onClose={() => setDrawer(null)}
      />
    </div>
  );
}

/**
 * §8.3 — "each a button opening a drawer".
 *
 * Queried over the SAME period the tile counted, so the list can never be shorter
 * than the number that opened it. Each row carries its own date, because over a range
 * one person legitimately appears on several days.
 */
function TileDrawer({
  tile,
  label,
  from,
  to,
  timezone,
  onClose,
}: {
  tile: string | null;
  label: string;
  from: string;
  to: string;
  timezone: string;
  onClose: () => void;
}) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!tile) return;
    // Cleared on every open, so the previous tile's people are never shown under the
    // new tile's heading while the fetch is in flight.
    setMembers(null);
    setError(null);
    let cancelled = false;
    void authedFetch<{ members: Member[] }>(
      `/owner/dashboard/tile/${tile}?from=${from}&to=${to}`,
    )
      .then((r) => {
        if (!cancelled) setMembers(r.members);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load that list.");
      });
    return () => {
      cancelled = true;
    };
  }, [tile, from, to]);

  return (
    <Drawer open={tile !== null} onClose={onClose} title={label}>
      <p className="tnum text-label text-ink3">
        {from === to
          ? `${formatDate(from)} · ${weekdayName(from)}`
          : `${formatDate(from)} → ${formatDate(to)}`}
      </p>

      {error && (
        <p role="alert" className="mt-4 text-body text-leave">
          {error}
        </p>
      )}

      {!members && !error && (
        <div className="mt-4 space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-10" />
          ))}
          <span role="status" className="sr-only">
            Loading…
          </span>
        </div>
      )}

      {members && members.length === 0 && (
        <p className="mt-4 text-body text-ink2">Nobody in this group.</p>
      )}

      {members && members.length > 0 && (
        <ul className="mt-5 divide-y divide-line">
          {members.map((member, index) => (
            <li
              // The same person can appear on several days of a range, so the key has
              // to include the date — an id alone would collide and React would drop
              // rows from the list.
              key={`${member.id}-${member.workDate ?? index}`}
              className="flex items-center justify-between gap-4 py-3"
            >
              <div className="min-w-0">
                <p className="truncate text-body font-medium text-ink">
                  {member.name}
                </p>
                <p className="text-label text-ink3">
                  {member.employeeCode ?? "—"}
                  {member.department ? ` · ${member.department}` : ""}
                </p>
              </div>
              <div className="shrink-0 text-right">
                {/* Only when the range spans days — on a single day it is the heading
                    already, and repeating it on every row is noise. */}
                {from !== to && member.workDate && (
                  <p className="tnum text-label text-ink3">
                    {formatDate(member.workDate)} ·{' '}
                    {weekdayName(member.workDate).slice(0, 3)}
                  </p>
                )}
                <p className="tnum text-label text-ink2">
                  {formatTime(member.firstIn, timezone)}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}

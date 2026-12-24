"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useApi, authedFetch, formatMoney, formatTime, primeCache } from "../../../lib/useApi";
import { useLiveReload } from "../../../lib/live";
import { formatDate, weekdayName } from "../../../lib/dates";
import { changePercent, refreshedLabel, trendPoints } from "../../../lib/dashboard";
import type { CalendarDay } from "../../../lib/monthCalendar";
import {
  PeriodFilter,
  monthPeriod,
  periodOf,
  periodQuery,
  type Period,
} from "../../../components/console/PeriodFilter";
import { MonthCalendar } from "../../../components/console/MonthCalendar";
import { YearCalendar } from "../../../components/console/dashboard/YearCalendar";
import { DaySheet } from "../../../components/console/dashboard/DaySheet";
import {
  EmptyRoster,
  NowSheet,
  NowSheetSkeleton,
  type NowData,
  type NowTile,
} from "../../../components/console/dashboard/NowSheet";
import { AlertsPanel } from "../../../components/console/dashboard/AlertsPanel";
import { FeatureHub } from "../../../components/console/dashboard/FeatureHub";
import {
  LatestArrivals,
  TopFive,
  type LatestArrival,
} from "../../../components/console/dashboard/PeopleCards";
import type { Renewal } from "../../../components/console/calendarMarks";
import { ownerAlerts, type AttentionData, type NeedsYouData } from "../../../lib/alerts";
import { ownerFeatures } from "../../../lib/features";
import { areaOf } from "../../../lib/delegateNav";
import {
  DepartmentsCard,
  noDepartments,
  type DepartmentRow,
} from "../../../components/console/dashboard/DepartmentsCard";
import type { ArrivalSlot } from "../../../components/console/Charts";
import { Drawer } from "../../../components/ui/Drawer";
import { Dropdown } from "../../../components/ui/Dropdown";
import { Segmented } from "../../../components/ui/Segmented";
import { Card, Skeleton } from "../../../components/ui/primitives";

/*
 * THE CHARTS ARE LOADED ON DEMAND, and Recharts is the reason.
 *
 * Imported statically it put 116 kB into this route's first load — 251 kB against
 * 103–153 kB for every other page in the console, on the screen an owner opens most
 * mornings. Nothing above the chart card needs it: the Now sheet, the alerts, the
 * calendar and the screens are all rendered from the same one response, and they are
 * what the page is actually for.
 *
 * `ssr: false` because Recharts measures its container to lay out. The skeleton is the
 * same height as the chart it replaces, so the page below it does not jump when the
 * chunk lands.
 */
const ChartFallback = () => (
  <div className="skeleton mt-4 h-72 w-full bg-line/25" aria-hidden="true" />
);
const AttendanceMixChart = dynamic(
  () => import("../../../components/console/Charts").then((m) => m.AttendanceMixChart),
  { ssr: false, loading: ChartFallback },
);
const PayrollCompositionChart = dynamic(
  () => import("../../../components/console/Charts").then((m) => m.PayrollCompositionChart),
  { ssr: false, loading: ChartFallback },
);
const ArrivalsChart = dynamic(
  () => import("../../../components/console/Charts").then((m) => m.ArrivalsChart),
  { ssr: false, loading: ChartFallback },
);
const AttendanceRateChart = dynamic(
  () => import("../../../components/console/Charts").then((m) => m.AttendanceRateChart),
  { ssr: false, loading: ChartFallback },
);

/**
 * §8.3 — the owner dashboard, in the order an owner asks: who is in right now, what needs
 * me, how is the month going and what is coming, where do I go next, and then the detail
 * — the trend, the arrivals, the departments, the ranking and the money.
 *
 * IT IS THE WAY IN TO EVERYTHING ELSE. Each alert opens the screen that settles it, the
 * calendar's days ahead open Holidays, Requests and Subscriptions, and the sheet of
 * screens carries one live figure each. A delegate sees only the parts and the links for
 * the screens they were given; the server decides that (`areas`, and nulls in
 * `attention`), not this page.
 *
 * ONE PERIOD governs the calendar and everything under it. The Now sheet and the alerts
 * are always this minute.
 */

interface Dashboard {
  today: string;
  timezone: string;
  period: { from: string; to: string };
  weekOffDays: number[];
  /** False for a delegate without the Payroll area: every money field is then empty. */
  money: boolean;
  /** The screens a delegate may open; null for an owner, who may open them all. */
  areas: string[] | null;
  workdayStart: string | null;
  now: NowData;
  needsYou: NeedsYouData;
  attention: AttentionData;
  latestArrivals: LatestArrival[];
  /** Subscriptions that run out inside the period. */
  renewals: Renewal[];
  /** Only for a single-day period; the month is drawn as a trend instead. */
  arrivals: ArrivalSlot[] | null;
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
  payroll: { net: string; previousNet: string | null } | null;
  departments: DepartmentRow[];
  calendar: CalendarDay[];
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

/** What a drawer was opened for: which list, over which days, narrowed to whom. */
interface DrawerRequest {
  tile: NowTile;
  label: string;
  from: string;
  to: string;
  /** `undefined` = not narrowed; `null` = the people with no department. */
  department?: string | null;
}

const REFRESH_MS = 30_000;

/** The ?from=&to= on the address bar, if it names a range. */
function periodFromAddress(): { from: string; to: string } | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const from = params.get("from");
  const to = params.get("to");
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  return from && to && iso.test(from) && iso.test(to) ? { from, to } : null;
}

export default function DashboardPage() {
  /**
   * `null` until the first response unless the address bar already says: the server
   * owns "what month is it" because it knows the company's timezone, and guessing here
   * from the browser's clock would load the wrong month for anyone travelling. A view
   * somebody shared, or refreshed, carries its own range and skips the guess.
   */
  const [period, setPeriod] = useState<Period | null>(() => {
    const given = periodFromAddress();
    return given ? periodOf(given.from, given.to) : null;
  });
  const query = periodQuery(period);

  const { data, error, loading, reload } = useApi<Dashboard>(
    query === null ? null : `/owner/dashboard${query}`,
  );

  // Adopt the server's period once, so the filter starts on the month it returned.
  // The dated request for that same period would return this very answer, so it is
  // cached under the dated path first instead of being fetched a second time.
  useEffect(() => {
    if (period || !data) return;
    const adopted = periodOf(data.period.from, data.period.to);
    const dated = periodQuery(adopted);
    // Only a finished answer is fresh; a stale one painted while loading must not be primed.
    if (dated && !loading) primeCache(`/owner/dashboard${dated}`, data);
    setPeriod(adopted);
  }, [data, period, loading]);

  // The range lives in the address bar, so a view is shareable and survives a refresh.
  useEffect(() => {
    if (!period || query === null) return;
    window.history.replaceState(null, "", `${window.location.pathname}${query}`);
  }, [period, query]);

  /*
   * REFRESH EVERY THIRTY SECONDS WHILE THE TAB IS LOOKED AT. A hidden tab polling all
   * day is a hundred thousand requests the server answers for nobody; the moment it is
   * shown again the next tick catches it up. The live stream covers the gaps in between
   * — a punch, a leave request, a join — so a change is on screen before the tick.
   */
  // Bumps the day sheet, which fetches on its own, along with the rest.
  const [reloads, setReloads] = useState(0);
  const refresh = useCallback(() => {
    reload();
    setReloads((n) => n + 1);
  }, [reload]);
  /*
   * `refresh`, NOT `reload`, from the poll and the stream. The day sheet fetches its own
   * list of people and re-reads only when `reloads` moves, so with the poll calling the
   * bare `reload` the Now sheet above it advanced every thirty seconds while the day
   * sheet under it stayed at whatever it first showed — two answers to "who is in" on
   * one screen, until somebody pressed Refresh.
   */
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  useLiveReload(refresh, ["attendance", "leave", "requests"]);

  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (data) setRefreshedAt(Date.now());
  }, [data]);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  const [drawer, setDrawer] = useState<DrawerRequest | null>(null);
  const [trend, setTrend] = useState<"rate" | "mix">("rate");

  // Per-day departments for the calendar's hover card, from the mix the chart already has.
  const topDepartments = useMemo(
    () =>
      new Map(
        (data?.attendanceMix ?? []).map((point) => [point.date, point.topAffectedDepartments]),
      ),
    [data],
  );

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-11 w-72" />
        <NowSheetSkeleton />
        <div className="grid gap-6 xl:grid-cols-5">
          <Skeleton className="h-96 rounded-card xl:col-span-5" />
          <Skeleton className="h-48 rounded-card xl:col-span-3" />
          <Skeleton className="h-48 rounded-card xl:col-span-2" />
        </div>
        <span role="status" className="sr-only">
          Loading the dashboard…
        </span>
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-body text-absent">
          {error}
        </p>
        <button type="button" onClick={refresh} className="btn btn-secondary">
          Try again
        </button>
      </div>
    );
  }
  if (!data) return null;

  const shown = period ?? periodOf(data.period.from, data.period.to);
  const multiDay = data.period.from !== data.period.to;
  const showDepartments = !noDepartments(data.departments);
  const showPayroll = data.money && data.payroll !== null;

  const may = (href: string) =>
    data.areas === null || data.areas.includes(areaOf(href) ?? "");
  const linkFor = (href: string) => (may(href) ? href : null);
  const alerts = ownerAlerts(data.needsYou, data.attention, data.areas);
  const features = ownerFeatures({
    areas: data.areas,
    now: data.now,
    workdayStart: data.workdayStart,
    needsYou: data.needsYou,
    attention: data.attention,
    net: data.payroll?.net ?? null,
  });
  // Ranked by the month; over a year or a custom range there is no one month to rank.
  const rankedMonth =
    data.period.from.slice(0, 7) === data.period.to.slice(0, 7) && may("/owner/leaderboard")
      ? data.period.from.slice(0, 7)
      : null;

  const calendarTitle =
    shown.mode === "day" ? "The day" : shown.mode === "year" ? "The year" : "Calendar";

  return (
    <div className="space-y-6">
      {/* The calendar is the one thing worth paper, and it wants the page on its side. */}
      <style>{"@media print { @page { size: A4 landscape; margin: 10mm; } }"}</style>

      <div className="print:hidden">
        <PeriodFilter
          period={shown}
          onChange={setPeriod}
          today={data.today}
          actions={
            <RefreshBadge
              at={refreshedAt}
              now={clock}
              refreshing={loading}
              onRefresh={refresh}
            />
          }
        />
      </div>

      {error && (
        <p role="alert" className="text-label text-absent print:hidden">
          {error} Showing the last numbers that loaded.
        </p>
      )}

      <div className="grid grid-cols-1 items-stretch gap-6 print:hidden xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {data.now.headcount === 0 ? (
          <EmptyRoster />
        ) : (
          <NowSheet
            now={data.now}
            onOpen={(tile, label) =>
              setDrawer({ tile, label, from: data.today, to: data.today })
            }
          />
        )}
        {/* Its top edge lines up with the sheet beside it, which has a heading above it. */}
        <AlertsPanel alerts={alerts} className="xl:mt-6" />
      </div>

      <Card title={calendarTitle}>
        {shown.mode === "day" && shown.from === shown.to ? (
          <DaySheet
            date={shown.from}
            timezone={data.timezone}
            money={data.money}
            reloadKey={reloads}
          />
        ) : shown.mode === "year" ? (
          <YearCalendar
            days={data.calendar}
            today={data.today}
            onPickMonth={(month) => setPeriod(monthPeriod(month))}
          />
        ) : (
          <MonthCalendar
            days={data.calendar}
            timezone={data.timezone}
            today={data.today}
            topDepartments={topDepartments}
            renewals={data.renewals}
            holidays={data.attention.holidays}
            onMonth={(month) => setPeriod(monthPeriod(month))}
            linkFor={linkFor}
          />
        )}
      </Card>

      {features.length > 0 && (
        <section aria-labelledby="screens-heading" className="print:hidden">
          <h2
            id="screens-heading"
            className="mb-3 font-display text-body font-semibold uppercase tracking-wide text-brand-ink"
          >
            All screens
          </h2>
          <FeatureHub features={features} />
        </section>
      )}

      {/*
       * THE DETAIL, TWO TO A ROW. Which cards appear depends on the company and on who is
       * looking, so the grid packs them and a last odd one takes the whole row rather
       * than leaving a hole beside it.
       *
       * `grid-cols-1` IS NOT REDUNDANT: without a column of its own a phone's grid is as
       * wide as its widest card wants to be, and one long name pushed all five off the
       * side of the screen.
       */}
      <div className="grid grid-cols-1 gap-6 print:hidden xl:grid-cols-2 xl:[&>*:last-child:nth-child(odd)]:col-span-2">
        <Card
          title={data.arrivals ? "The day by the hour" : "Attendance trend"}
          actions={
            data.arrivals ? undefined : (
              <Segmented
                label="How the trend is drawn"
                value={trend}
                onChange={setTrend}
                options={[
                  { value: "rate", label: "Rate" },
                  { value: "mix", label: "Mix" },
                ]}
              />
            )
          }
        >
          {data.arrivals ? (
            <ArrivalsChart
              data={data.arrivals}
              expected={data.now.expected}
              workdayStart={data.workdayStart}
              isToday={data.period.from === data.today}
            />
          ) : trend === "rate" ? (
            <AttendanceRateChart data={trendPoints(data.calendar, data.today)} />
          ) : (
            <AttendanceMixChart data={data.attendanceMix} />
          )}
        </Card>

        <Card title="Latest arrivals" meta="Today">
          <LatestArrivals
            people={data.latestArrivals}
            timezone={data.timezone}
            canOpenLive={may("/owner/live")}
          />
        </Card>

        {showDepartments && (
          <Card title="Departments" meta="Worst first">
            <DepartmentsCard
              rows={data.departments}
              multiDay={multiDay}
              onOpen={(department) =>
                setDrawer({
                  tile: "absent",
                  label: `Absent · ${department ?? "Unassigned"}`,
                  from: data.period.from,
                  to: data.period.to,
                  department,
                })
              }
            />
          </Card>
        )}

        {rankedMonth && (
          <Card title="Top five" meta="Leaderboard">
            <TopFive month={rankedMonth} />
          </Card>
        )}

        {showPayroll && data.payroll && (
          <Card title="Payroll">
            <PayrollHeadline
              net={data.payroll.net}
              previousNet={data.payroll.previousNet}
              months={data.payrollComposition.length}
            />
            <PayrollCompositionChart data={data.payrollComposition} />
          </Card>
        )}
      </div>

      <TileDrawer request={drawer} timezone={data.timezone} onClose={() => setDrawer(null)} />
    </div>
  );
}

/**
 * "Updated just now · Refresh", on the period row's right edge. Quiet: a mono label
 * and a ghost button, because it is there for the one time somebody wonders whether
 * the page is still live, not for every glance.
 */
function RefreshBadge({
  at,
  now,
  refreshing,
  onRefresh,
}: {
  at: number | null;
  now: number;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className="flex h-11 items-center gap-2 lg:ml-auto">
      <span className="tnum font-mono text-label uppercase tracking-[0.08em] text-ink3">
        {refreshing ? "Updating…" : at ? `Updated ${refreshedLabel(at, now)}` : ""}
      </span>
      <button
        type="button"
        onClick={onRefresh}
        disabled={refreshing}
        aria-label="Refresh the dashboard"
        className="btn btn-ghost btn-sm"
      >
        <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14">
          <path
            d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="ml-1.5">Refresh</span>
      </button>
    </div>
  );
}

/** The net payable over the period, with its change against the months before. */
function PayrollHeadline({
  net,
  previousNet,
  months,
}: {
  net: string;
  previousNet: string | null;
  months: number;
}) {
  const change = changePercent(net, previousNet);
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="font-mono text-label uppercase tracking-[0.08em] text-ink3">
        Net payable
      </span>
      <span className="tnum text-kpi text-ink">{formatMoney(net)}</span>
      {change !== null && (
        <span
          className={`tnum inline-flex items-center rounded-pill px-2 py-0.5 text-label ${
            change > 0
              ? "bg-half-soft/18 text-half"
              : change < 0
                ? "bg-present-soft/18 text-present"
                : "bg-raised text-ink3"
          }`}
        >
          {change > 0 ? "▲" : change < 0 ? "▼" : "="} {Math.abs(change)}% vs the previous{" "}
          {months === 1 ? "month" : `${months} months`}
        </span>
      )}
      {previousNet === null && months > 0 && (
        <span className="text-label text-ink3">No earlier months frozen to compare.</span>
      )}
    </div>
  );
}

const ALL_DEPARTMENTS = "__all";
const NO_DEPARTMENT = "__none";

/**
 * "Each a button opening a drawer" — the people behind a number.
 *
 * Queried over the SAME days the number counted, so the list can never be shorter than
 * the number that opened it. Narrowed by department here, over the rows already
 * fetched: the list is at most one row per person per day, and a department filter
 * over it is a filter, not a sum.
 */
/** Rows a tile drawer unfolds at a time. */
const DRAWER_PAGE = 100;

function TileDrawer({
  request,
  timezone,
  onClose,
}: {
  request: DrawerRequest | null;
  timezone: string;
  onClose: () => void;
}) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [department, setDepartment] = useState(ALL_DEPARTMENTS);
  /** How many rows are unfolded — see the foot of the list. */
  const [visible, setVisible] = useState(DRAWER_PAGE);

  useEffect(() => {
    if (!request) return;
    // Cleared on every open, so the previous list is never shown under the new heading
    // while the fetch is in flight; the department starts where the opener pointed.
    setMembers(null);
    setError(null);
    setVisible(DRAWER_PAGE);
    setDepartment(
      request.department === undefined
        ? ALL_DEPARTMENTS
        : request.department === null
          ? NO_DEPARTMENT
          : request.department,
    );
    let cancelled = false;
    void authedFetch<{ members: Member[] }>(
      `/owner/dashboard/tile/${request.tile}?from=${request.from}&to=${request.to}`,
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
  }, [request]);

  const departments = useMemo(() => {
    const names = new Set<string>();
    let unassigned = false;
    for (const member of members ?? []) {
      if (member.department) names.add(member.department);
      else unassigned = true;
    }
    const options = [
      { value: ALL_DEPARTMENTS, label: "All departments" },
      ...[...names].sort((a, b) => a.localeCompare(b)).map((name) => ({ value: name, label: name })),
    ];
    if (unassigned) options.push({ value: NO_DEPARTMENT, label: "No department" });
    return options;
  }, [members]);

  const shown = (members ?? []).filter((member) =>
    department === ALL_DEPARTMENTS
      ? true
      : department === NO_DEPARTMENT
        ? member.department === null
        : member.department === department,
  );
  const multiDay = request !== null && request.from !== request.to;

  return (
    <Drawer open={request !== null} onClose={onClose} title={request?.label ?? ""}>
      {request && (
        <p className="tnum text-label text-ink3">
          {multiDay
            ? `${formatDate(request.from)} to ${formatDate(request.to)}`
            : `${formatDate(request.from)} · ${weekdayName(request.from)}`}
        </p>
      )}

      {/* Only once there is more than one department to choose between. */}
      {members && departments.length > 2 && (
        <div className="mt-4">
          <Dropdown
            label="Department"
            options={departments}
            value={department}
            onChange={setDepartment}
            className="max-w-xs"
          />
        </div>
      )}

      {error && (
        <p role="alert" className="mt-4 text-body text-absent">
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

      {members && shown.length === 0 && (
        <p className="mt-4 text-body text-ink2">Nobody in this group.</p>
      )}

      {members && shown.length > 0 && (
        <ul className="mt-5 divide-y divide-line">
          {shown.slice(0, visible).map((member, index) => (
            <li
              // Over a range one person appears on several days: the key needs the date.
              key={`${member.id}-${member.workDate ?? index}`}
              className="flex items-center justify-between gap-4 py-3"
            >
              <div className="min-w-0">
                <p className="truncate text-body font-medium text-ink">{member.name}</p>
                <p className="text-label text-ink3">
                  {member.employeeCode ?? "—"}
                  {member.department ? ` · ${member.department}` : ""}
                </p>
              </div>
              <div className="shrink-0 text-right">
                {multiDay && member.workDate && (
                  <p className="tnum text-label text-ink3">
                    {formatDate(member.workDate)} · {weekdayName(member.workDate).slice(0, 3)}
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

      {/*
       * A WINDOW, NOT THE WHOLE LIST. Over a month this is one row per person per day;
       * at the size of company this product is built for that is a list the browser
       * cannot draw, and nobody reads past the first screen of it anyway. The count
       * says how long the list really is, and the button unfolds it a page at a time.
       */}
      {members && shown.length > visible && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <span className="text-label text-ink3">
            Showing {visible} of {shown.length}
          </span>
          <button
            type="button"
            onClick={() => setVisible((n) => n + DRAWER_PAGE)}
            className="btn btn-secondary btn-sm"
          >
            Show {Math.min(DRAWER_PAGE, shown.length - visible)} more
          </button>
        </div>
      )}
    </Drawer>
  );
}

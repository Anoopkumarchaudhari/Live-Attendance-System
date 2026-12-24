"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { formatMoney, useApi } from "../../../lib/useApi";
import { useLiveReload } from "../../../lib/live";
import { formatDate } from "../../../lib/dates";
import { employeeAlerts, type EmployeeAlertInput } from "../../../lib/alerts";
import { employeeFeatures } from "../../../lib/features";
import { needsCheckIn, ownSums } from "../../../lib/employeeDashboard";
import { PersonalCalendar, type PersonalDay } from "../../../components/console/PersonalCalendar";
import { AlertsPanel } from "../../../components/console/dashboard/AlertsPanel";
import { FeatureHub } from "../../../components/console/dashboard/FeatureHub";
import {
  AttendanceRing,
  HoursChart,
  TodayCard,
  type DayTotals,
  type Shift,
  type TodayStatus,
} from "../../../components/console/dashboard/EmployeePanels";
import {
  PeriodFilter,
  monthPeriod,
  periodOf,
  periodQuery,
  type Period,
} from "../../../components/console/PeriodFilter";
import { Card, ErrorNote, ListSkeleton } from "../../../components/ui/primitives";

/**
 * §9 Dashboard.
 *
 *   Row 1: today, with the one thing to do next, beside what is waiting
 *   Row 2: a personal calendar, every date of which opens
 *   Row 3: every other screen, each with its one figure
 *   Row 4: the period — days, hours and pay
 *
 * ONE PERIOD FOR ROWS 2 AND 4, chosen with the same Today / Month / Year / Custom control
 * the salary and attendance screens carry — so "what did September look like" is asked
 * the same way everywhere, and the figures and the calendar always describe the same
 * span. Row 1 is not governed by it: today is today whatever the filter says, and a leave
 * request waiting on a decision is waiting now.
 */

interface Dashboard {
  today: string;
  timezone: string;
  /** The span the totals and the calendar describe. */
  from: string;
  to: string;
  todayStatus: TodayStatus | null;
  pendingLeave: { id: string; fromDate: string; toDate: string; leaveType: string }[];
  decidedLeave: { id: string; fromDate: string; toDate: string; status: string }[];
  upcomingHolidays: { date: string; name: string; daysAway: number }[];
  shift: Shift | null;
  totals: DayTotals & {
    monthlySalary: string | null;
    payable: string | null;
    pfAmount: string | null;
    allowance: string | null;
  };
  calendar: PersonalDay[];
}

/** '2026-08' → 'August 2026'. A month is not a date, so it is not dd-mm-yyyy. */
function monthName(period: string): string {
  return new Date(`${period}-01T00:00:00Z`).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * What the span is CALLED in a heading, rather than what it runs from and to.
 *
 * "Totals for October 2026" and "Totals for 2026" say what a reader wants to know;
 * "Totals for 01-10-2026 to 31-10-2026" makes them work out that it is October. Only a
 * genuinely custom range is written as two dates — the one case where the dates ARE the
 * information. Decided by `periodOf`, so a heading and the filter beside it can never
 * disagree about whether a span is a month.
 */
function spanName(from: string, to: string, today: string): string {
  const mode = periodOf(from, to).mode;
  // A day is "today" only when it IS today; any other one is named by its date.
  if (mode === "day") return from === today ? "today" : formatDate(from);
  if (mode === "month") return monthName(from.slice(0, 7));
  if (mode === "year") return from.slice(0, 4);
  return `${formatDate(from)} to ${formatDate(to)}`;
}

export default function EmployeeDashboardPage() {
  /**
   * `null` until the first response: the server owns "what month is it" because it
   * knows the company's timezone, and guessing from the browser's clock would load the
   * wrong month for somebody whose phone is set to another zone.
   */
  const [period, setPeriod] = useState<Period | null>(null);
  /*
   * `null` while the range reads backwards, which stops a half-typed date being sent to
   * a server that can only refuse it. See periodQuery — the screen holds what it has
   * until the date is finished.
   */
  const query = periodQuery(period);

  const { data, error, loading, reload } = useApi<Dashboard>(
    query === null ? null : `/me/dashboard${query}`,
  );

  /*
   * The shell polls the same address for the bell; asking for it here is answered from
   * that copy, so the panel and the badge cannot disagree about what is unread. Silent:
   * a dashboard whose notices failed to load is still a dashboard.
   */
  const { data: notices } = useApi<NonNullable<EmployeeAlertInput["notices"]>>("/me/notices", {
    silent: true,
  });

  // A check-in on the phone, a decision on leave: on this screen without a reload.
  useLiveReload(reload, ["attendance", "leave"]);

  // Adopt the server's span once, so the filter comes up on the mode that span IS.
  useEffect(() => {
    if (!period && data) setPeriod(periodOf(data.from, data.to));
  }, [data, period]);

  if (loading && !data) return <ListSkeleton rows={4} label="Loading…" />;
  // Only the first load has nothing to fall back on; a refetch that fails keeps what is
  // on screen and is reported above it.
  if (error && !data) return <ErrorNote message={error} onRetry={reload} retrying={loading} />;
  if (!data) return null;

  const notCheckedIn = needsCheckIn(data.calendar, data.today) && !data.todayStatus?.firstIn;
  const sums = ownSums(data.calendar);
  const isMonth = periodOf(data.from, data.to).mode === "month";
  const span = spanName(data.from, data.to, data.today);

  const alerts = employeeAlerts({
    today: data.today,
    notCheckedIn,
    pendingLeave: data.pendingLeave,
    decidedLeave: data.decidedLeave,
    upcomingHolidays: data.upcomingHolidays,
    notices: notices ?? null,
  });
  const features = employeeFeatures({
    liveStatus: data.todayStatus?.liveStatus ?? null,
    shiftStart: data.shift?.start ?? null,
    workedMinutes: sums.workedMinutes,
    lateDays: sums.lateDays,
    payable: data.totals.payable,
    unread: notices?.unread ?? 0,
    nextHoliday: data.upcomingHolidays[0] ?? null,
  });

  return (
    <div className="space-y-6">
      {/* Row 1 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <TodayCard
          status={data.todayStatus}
          notCheckedIn={notCheckedIn}
          shift={data.shift}
          timezone={data.timezone}
        />
        <AlertsPanel alerts={alerts} empty="Nothing new. You are up to date." />
      </div>

      {/* One period for the calendar and the figures below. */}
      {period && <PeriodFilter period={period} onChange={setPeriod} today={data.today} />}
      {error && (
        <p role="alert" className="text-label text-absent">
          {error} Showing the last figures that loaded.
        </p>
      )}

      {/* Row 2 */}
      <Card title="Your calendar">
        <PersonalCalendar
          days={data.calendar}
          today={data.today}
          timezone={data.timezone}
          asked={data.pendingLeave}
          holidays={data.upcomingHolidays}
          onMonth={(month) => setPeriod(monthPeriod(month))}
        />
      </Card>

      {/* Row 3 */}
      <section aria-labelledby="screens-heading">
        <h2
          id="screens-heading"
          className="mb-3 font-display text-body font-semibold uppercase tracking-wide text-brand-ink"
        >
          All screens
        </h2>
        <FeatureHub features={features} />
      </section>

      {/* Row 4 */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card title={`Attendance for ${span}`}>
          <AttendanceRing
            totals={data.totals}
            lateDays={sums.lateDays}
            leaveAllowance={isMonth ? (data.shift?.paidLeavePerMonth ?? null) : null}
          />
        </Card>

        <Card title="Hours worked each day">
          <HoursChart
            days={data.calendar}
            today={data.today}
            fullDayMinutes={data.shift?.fullDayMinutes ?? 0}
          />
        </Card>

        <Card title={`Pay for ${span}`} className="xl:col-span-2">
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-ctl border border-line/60 bg-line/40 sm:grid-cols-4">
            {[
              ["Payable", formatMoney(data.totals.payable)],
              ["Monthly salary", formatMoney(data.totals.monthlySalary)],
              ["PF", formatMoney(data.totals.pfAmount)],
              ["Allowance", formatMoney(data.totals.allowance)],
            ].map(([label, value]) => (
              <div key={label} className="bg-surface px-3 py-2">
                <dt className="text-label font-normal text-ink3">{label}</dt>
                <dd className="tnum mt-0.5 text-h1 text-ink">{value}</dd>
              </div>
            ))}
          </dl>
          {data.totals.monthlySalary === null ? (
            <p className="mt-3 text-label font-normal text-ink3">
              Your salary has not been set yet, so no payable figure can be shown. That is
              different from earning nothing — ask your employer to set it.
            </p>
          ) : (
            <Link
              href="/employee/salary"
              className="mt-3 inline-flex min-h-[44px] items-center text-label text-brand-ink hover:underline"
            >
              See how it is worked out
              <span aria-hidden="true">&nbsp;›</span>
            </Link>
          )}
        </Card>
      </div>
    </div>
  );
}

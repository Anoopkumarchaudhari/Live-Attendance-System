'use client';

import { useEffect, useState } from 'react';
import { formatMoney, formatTime, useApi } from '../../../lib/useApi';
import { formatDate, formatWorkedHours } from '../../../lib/dates';
import { PersonalCalendar, type PersonalDay } from '../../../components/console/PersonalCalendar';
import {
  PeriodFilter,
  periodOf,
  periodQuery,
  type Period,
} from '../../../components/console/PeriodFilter';

/**
 * §9 Dashboard.
 *
 *   Row 1: today's status and any pending leave request
 *   Row 2: period totals — present, leave, absent, half day, salary, payable, PF, allowance
 *   Row 3: a personal calendar
 *
 * ONE PERIOD FOR ROWS 2 AND 3, chosen with the same Today / Month / Year / Custom control
 * the salary and attendance screens carry — so "what did September look like" is asked
 * the same way everywhere, and the totals and the calendar under them always describe
 * the same span. Row 1 is not governed by it: today is today whatever the filter says,
 * and a leave request waiting on a decision is waiting now.
 */

interface Dashboard {
  today: string;
  timezone: string;
  /** The span the totals and the calendar describe. */
  from: string;
  to: string;
  todayStatus: {
    dayStatus: string;
    liveStatus: string;
    firstIn: string | null;
    lastOut: string | null;
    workedMinutes: number;
  } | null;
  pendingLeave: { id: string; fromDate: string; toDate: string; leaveType: string }[];
  totals: {
    presentDays: number;
    halfDays: number;
    absentDays: number;
    leaveDays: number;
    paidLeaveDays: number;
    monthlySalary: string | null;
    payable: string | null;
    pfAmount: string | null;
    allowance: string | null;
  };
  calendar: (PersonalDay & { firstIn: string | null })[];
}

/** '2026-08' → 'August 2026'. A month is not a date, so it is not dd-mm-yyyy. */
function monthName(period: string): string {
  return new Date(`${period}-01T00:00:00Z`).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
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
  const mode = periodOf(from, to, today).mode;
  if (mode === 'today') return 'today';
  if (mode === 'month') return monthName(from.slice(0, 7));
  if (mode === 'year') return from.slice(0, 4);
  return from === to ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`;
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

  const { data, error, loading } = useApi<Dashboard>(
    query === null ? null : `/me/dashboard${query}`,
  );

  // Adopt the server's span once, so the filter comes up on the mode that span IS.
  useEffect(() => {
    if (!period && data) setPeriod(periodOf(data.from, data.to, data.today));
  }, [data, period]);

  if (loading && !data) return <p className="text-body text-ink3">Loading…</p>;
  if (error) return <p className="text-body text-leave">{error}</p>;
  if (!data) return null;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
            Dashboard
          </h1>
          <p className="mt-1 text-body text-ink3">
            Showing <span className="tnum">{formatDate(data.from)}</span>
            {data.from !== data.to && (
              <>
                {' '}
                to <span className="tnum">{formatDate(data.to)}</span>
              </>
            )}
            .
          </p>
        </div>

        {/* One period for the totals and the calendar below. */}
        {period && <PeriodFilter period={period} onChange={setPeriod} today={data.today} />}
      </header>

      {/* Row 1 */}
      <div className="grid gap-4 sm:grid-cols-2">
        <section className="rounded-card border border-line bg-surface p-5">
          <h2 className="font-mono text-label uppercase tracking-[0.08em] text-ink3">Today</h2>
          {data.todayStatus ? (
            <>
              <p className="mt-2 text-2xl font-semibold capitalize text-ink">
                {data.todayStatus.dayStatus.replace('_', ' ')}
              </p>
              <p className="mt-1 text-body text-ink3">
                In {formatTime(data.todayStatus.firstIn, data.timezone)} · Out{' '}
                {formatTime(data.todayStatus.lastOut, data.timezone)} ·{' '}
                {/*
                  "worked", not "h". This line already holds two clock times, and
                  "08:03 h" beside them invites being read as a third — the word says
                  which of the numbers is a length rather than a moment.
                */}
                {formatWorkedHours(data.todayStatus.workedMinutes)} worked
              </p>
            </>
          ) : (
            <p className="mt-2 text-body text-ink3">Nothing recorded yet today.</p>
          )}
        </section>

        <section className="rounded-card border border-line bg-surface p-5">
          <h2 className="font-mono text-label uppercase tracking-[0.08em] text-ink3">Leave requests</h2>
          {data.pendingLeave.length === 0 ? (
            <p className="mt-2 text-body text-ink3">Nothing awaiting a decision.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {data.pendingLeave.map((leave) => (
                <li key={leave.id} className="text-body">
                  <span className="inline-flex items-center gap-1.5 rounded-pill bg-warn-soft/18 px-2 py-0.5 text-label font-medium text-warn">
                    <span aria-hidden="true">●</span> Awaiting approval
                  </span>
                  <span className="ml-2 text-ink2">
                    {formatDate(leave.fromDate)} to {formatDate(leave.toDate)} (
                    {leave.leaveType})
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Row 2 */}
      <section className="rounded-card border border-line bg-surface p-5">
        <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
          Totals for {spanName(data.from, data.to, data.today)}
        </h2>
        <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          {[
            ['Present', String(data.totals.presentDays)],
            ['Half day', String(data.totals.halfDays)],
            ['Absent', String(data.totals.absentDays)],
            ['Leave', String(data.totals.leaveDays)],
            ['Salary', formatMoney(data.totals.monthlySalary)],
            ['Payable', formatMoney(data.totals.payable)],
            ['PF', formatMoney(data.totals.pfAmount)],
            ['Allowance', formatMoney(data.totals.allowance)],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-label text-ink3">{label}</dt>
              <dd className="mt-0.5 text-lg font-semibold text-ink">{value}</dd>
            </div>
          ))}
        </dl>
        {data.totals.monthlySalary === null && (
          <p className="mt-3 text-label text-ink3">
            Your salary has not been set yet, so no payable figure can be shown. That is
            different from earning nothing — ask your employer to set it.
          </p>
        )}
      </section>

      {/* Row 3 */}
      <section className="rounded-card border border-line bg-surface p-5">
        <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">Your calendar</h2>
        <PersonalCalendar days={data.calendar} today={data.today} />
        {/* The colour key is drawn by the calendar itself, from the tables its cells use. */}
        <p className="mt-3 text-[11px] text-ink3">
          Every day in the period has a cell, under the weekday it actually fell on —
          Sundays and days still to come included. A working day with nothing recorded
          counts as absent.
        </p>
      </section>
    </div>
  );
}

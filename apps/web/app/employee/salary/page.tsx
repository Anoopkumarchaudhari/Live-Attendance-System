'use client';

import { useEffect, useState } from 'react';
import { useApi } from '../../../lib/useApi';
import { formatDate } from '../../../lib/dates';
import { Card, Skeleton } from '../../../components/ui/primitives';
import {
  PeriodFilter,
  monthPeriod,
  type Period,
  periodQuery,
} from '../../../components/console/PeriodFilter';
import {
  SalaryMonthCard,
  SalarySummary,
  SalaryTotal,
  type SalaryPayload,
} from '../../../components/console/SalaryBreakdown';
import { PayslipDocument } from '../../../components/console/PayslipDocument';

/**
 * §9 Salary — what this month comes to, and why.
 *
 * The employee sees the same figures their employer does, from the same endpoint
 * shape and the same engine. Nothing here recomputes anything.
 */
export default function EmployeeSalaryPage() {
  const [period, setPeriod] = useState<Period | null>(null);
  /*
   * `null` while the range reads backwards, which stops a half-typed date being sent to
   * a server that can only refuse it. See periodQuery — the screen holds what it has
   * until the date is finished.
   */
  const query = periodQuery(period);

  const { data, error, loading } = useApi<SalaryPayload & { today?: string }>(
    query === null ? null : `/me/salary${query}`,
  );

  // Adopt the server's month once — it knows the company's timezone and the browser
  // does not, so a phone abroad must not decide which month somebody's pay is for.
  useEffect(() => {
    if (!period && data) setPeriod(monthPeriod(data.from.slice(0, 7)));
  }, [data, period]);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-28" />
        <Skeleton className="h-64" />
        <span role="status" className="sr-only">
          Loading your salary…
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

  return (
    <div className="space-y-6">
      {/* Everything on screen collapses for print, so the payslip below is the only
          thing with height and the sheet ends where the document does. */}
      <div className="space-y-6 print:hidden">
        <div>
          <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
            Salary
          </h1>
          <p className="mt-1 text-body text-ink3">
            <span className="tnum">{formatDate(data.from)}</span> to{' '}
            <span className="tnum">{formatDate(data.to)}</span>. Worked out from your
            recorded attendance.
          </p>
        </div>

        {period && (
          <PeriodFilter
            period={period}
            onChange={setPeriod}
            today={data.to}
            actions={
              <button
                type="button"
                onClick={() => window.print()}
                className="btn btn-primary shrink-0"
              >
                Download slip
              </button>
            }
          />
        )}

        <SalarySummary totals={data.totals} />

        {data.months.map((month) => (
          <SalaryMonthCard key={month.period} month={month} />
        ))}

        {data.months.length > 1 && (
          <SalaryTotal totals={data.totals} months={data.months.length} />
        )}

        {data.months.length === 0 && (
          <Card title="Nothing to show">
            <p className="text-body text-ink2">
              There is no attendance in this period.
            </p>
          </Card>
        )}
      </div>

      {/*
       * Hidden on screen, laid out only for print. `window.print()` needs the document
       * in the DOM, and keeping it mounted here means the printed sheet is built from
       * the very data on screen rather than from a second fetch that could differ.
       */}
      <div className="hidden print:block">
        <PayslipDocument data={data} />
      </div>
    </div>
  );
}

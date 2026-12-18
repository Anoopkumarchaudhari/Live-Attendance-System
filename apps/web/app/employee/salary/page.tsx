'use client';

import { useEffect, useState } from 'react';
import { useApi } from '../../../lib/useApi';
import { Card, ErrorNote, Skeleton } from '../../../components/ui/primitives';
import {
  PeriodFilter,
  monthPeriod,
  type Period,
  periodQuery,
} from '../../../components/console/PeriodFilter';
import { SalaryOverview, type SalaryPayload } from '../../../components/console/SalaryBreakdown';
import { PayslipDocument } from '../../../components/console/PayslipDocument';

/**
 * §9 Salary — what this period comes to.
 *
 * A SUMMARY: the days counted, the allowance, the PF and the total. The line-by-line
 * workings are on the slip the button downloads, not on this screen — see
 * SalaryBreakdown for why.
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

  const { data, error, loading, reload } = useApi<SalaryPayload & { today?: string }>(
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
  // Only the FIRST load has nothing to fall back on. A later failure — a month that
  // would not fetch — keeps the figures already on screen and says so above them.
  if (error && !data) return <ErrorNote message={error} onRetry={reload} retrying={loading} />;
  if (!data) return null;

  return (
    <div className="space-y-6">
      {/* Everything on screen collapses for print, so the payslip below is the only
          thing with height and the sheet ends where the document does. */}
      <div className="space-y-6 print:hidden">
        {error && <ErrorNote message={error} onRetry={reload} retrying={loading} />}
        {period && (
          <PeriodFilter
            period={period}
            onChange={setPeriod}
            /*
             * The company's own today, so the month picker's ceiling and the year list
             * never move with the period. Fed `data.to` before, which after choosing
             * August became 31 August — and the picker then refused September.
             */
            today={data.today ?? data.to}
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

        <SalaryOverview data={data} />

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

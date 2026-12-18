'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { authedFetch, formatMoney, useApi } from '../../../lib/useApi';
import { Card, ErrorNote, Skeleton } from '../../../components/ui/primitives';
import {
  PeriodFilter,
  monthPeriod,
  type Period,
  periodQuery,
  isQueryablePeriod,
} from '../../../components/console/PeriodFilter';
import {
  EmployeeFilter,
  matchesEmployee,
  type FilterableEmployee,
} from '../../../components/console/EmployeeFilter';
import {
  SalaryOverview,
  type SalaryPayload,
} from '../../../components/console/SalaryBreakdown';
import { PayslipDocument } from '../../../components/console/PayslipDocument';
import {
  PayslipStackDocument,
  type SlipsExport,
} from '../../../components/console/PayslipStackDocument';
import { DownloadMenu } from '../../../components/console/DownloadMenu';
import {
  PayrollRegisterDocument,
  periodHeading,
  type PayrollExport,
} from '../../../components/console/PayrollRegisterDocument';
import { useOptionalAlert } from '../../../components/ui/AlertDialog';
import { whenLogoReady } from '../../../lib/print';

/**
 * §8 Salary — the roster's pay for a period, and any one person's summary.
 *
 * The drill-down renders the SAME component the employee's own screen does, from the
 * same response shape. An owner and an employee reading the same month therefore
 * cannot be shown different numbers — which is the one thing a payroll screen must
 * never do. It is a summary on both; the workings are on the slip it downloads.
 */

interface RosterRow {
  id: string;
  name: string;
  employeeCode: string | null;
  department: string | null;
  monthlySalary: string | null;
  presentDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  payable: string | null;
}

interface Roster {
  period: { from: string; to: string };
  /** The company's local today — what the period control's ceiling is measured from. */
  today: string;
  employees: RosterRow[];
}

/**
 * The button names the period it will download, so nobody has to check the filter
 * before pressing it — except where that name is two dates long. "Download 01-08-2026
 * to 15-08-2026" is a button nobody can read at a glance and a control that reflows the
 * header every time an end date changes, so a custom span is simply "the payroll"; the
 * document it produces still carries the exact range on its face.
 */
function downloadLabel(period: Period): string {
  if (period.mode === 'year') return `Download ${period.from.slice(0, 4)}`;
  if (period.mode === 'month') return `Download ${periodHeading(period.from, period.to)}`;
  return 'Download payroll';
}

/**
 * What the download menu can produce: the roster's register, or a stack of slips.
 * Each is one print job with its own document, and only one is ever mounted.
 */
type PrintJob =
  { kind: 'register'; data: PayrollExport } | { kind: 'slips'; data: SlipsExport };

/**
 * THE TAB'S TITLE IS THE PDF'S FILE NAME. "Save as PDF" offers whatever the document
 * is called, and every download saved under the console's page title is a folder of
 * files nobody can tell apart. Set for the print and put back afterwards.
 */
function printTitle(job: PrintJob): string {
  const heading = periodHeading(job.data.period.from, job.data.period.to);
  return job.kind === 'register' ? `Payroll ${heading}` : `Salary slips ${heading}`;
}

// `whenLogoReady` lives in lib/print now: the attendance download prints a letterhead
// too, and two copies of a helper whose whole value is its error and timeout semantics
// is how one of them quietly loses them.

export default function OwnerSalaryPage() {
  const [period, setPeriod] = useState<Period | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  /**
   * The document being printed, mounted only while it is: the register, or the stack
   * of slips. One at a time — see the effect below for why neither may linger.
   */
  const [printing, setPrinting] = useState<PrintJob | null>(null);
  const [preparing, setPreparing] = useState(false);
  /*
   * `null` while the range reads backwards, which stops a half-typed date being sent to
   * a server that can only refuse it. See periodQuery — the screen holds what it has
   * until the date is finished.
   */
  const query = periodQuery(period);

  const { data, error, loading, reload } = useApi<Roster>(
    query === null ? null : `/owner/salary${query}`,
  );
  const alert = useOptionalAlert();

  /**
   * Whose pay to show. Empty is "everybody" — the same state model as the attendance
   * screen's picker, and the same control.
   *
   * The table is narrowed HERE, over rows already fetched; only the download sends the
   * ids on, because its grand totals are money and are summed where Decimal lives.
   */
  const [employeeIds, setEmployeeIds] = useState<Set<string>>(() => new Set());

  /*
   * The picker's list is the ROSTER, removed people included, not this period's rows —
   * see EmployeeFilter. Built from the rows it would lose anybody who left before the
   * period on screen, and a tick placed in March would vanish from the control in April
   * while still quietly narrowing the table. Silent: a payroll that loaded fine should
   * not raise a dialog because a filter's option list did not.
   */
  const roster = useApi<{ employees: FilterableEmployee[] }>(
    '/owner/employees?includeRemoved=true',
    { silent: true },
  );

  const visible = useMemo(
    () => (data?.employees ?? []).filter((person) => matchesEmployee(employeeIds, person.id)),
    [data, employeeIds],
  );

  useEffect(() => {
    if (!period && data) setPeriod(monthPeriod(data.period.from.slice(0, 7)));
  }, [data, period]);

  /**
   * The download itself: fetch the period's payroll, then hand it to the browser.
   *
   * The fetch is what takes the time — a year across a full roster is a lot of
   * arithmetic — so the button says so while it runs. Printing an empty roster is
   * allowed: "nobody was on the roster in March" is a legitimate thing to file.
   */
  const downloadPayroll = useCallback(async () => {
    /*
     * `isQueryablePeriod`, not just `period` — a range that reads backwards is one the
     * server can only refuse, and the table above is already holding the previous span
     * rather than showing it. Exporting it anyway would raise a dialog about a date the
     * person is halfway through typing.
     */
    if (!isQueryablePeriod(period) || !period) return;
    setPreparing(true);
    try {
      /*
       * THE DOCUMENT IS WHAT THE TABLE IS SHOWING. A register that ignored the ticks
       * would hand over the whole company's pay to somebody who asked for two people's,
       * which is the worst way for a filter to be wrong. The ids go to the server rather
       * than being applied to the response — see the route for why the totals are not
       * re-added here.
       */
      const only = employeeIds.size > 0 ? `&employees=${[...employeeIds].join(',')}` : '';
      setPrinting({
        kind: 'register',
        data: await authedFetch<PayrollExport>(
          `/owner/salary/export?from=${period.from}&to=${period.to}${only}`,
        ),
      });
    } catch (err) {
      setPreparing(false);
      alert?.showError(err, { onRetry: () => void downloadPayroll() });
    }
  }, [period, employeeIds, alert]);

  /**
   * The stack of slips: everyone the table is showing, one sheet each.
   *
   * THE SAME TICKS AS THE REGISTER. Narrow the table to two people and the download is
   * two slips; leave it at everyone and it is the whole roster's. The ids go to the
   * server, as for the register, so the stack and the screen cannot disagree about
   * who is in it.
   */
  const downloadSlips = useCallback(async () => {
    if (!isQueryablePeriod(period) || !period) return;
    setPreparing(true);
    try {
      const only = employeeIds.size > 0 ? `&employees=${[...employeeIds].join(',')}` : '';
      const stack = await authedFetch<SlipsExport>(
        `/owner/salary/slips?from=${period.from}&to=${period.to}${only}`,
      );
      if (stack.slips.length === 0) {
        // An empty register still prints — "nobody was on the roster" is a thing to
        // file — but an empty stack of slips is a blank sheet, so it is said instead.
        setPreparing(false);
        alert?.show({
          tone: 'info',
          title: 'No slips to download',
          message: 'Nobody was on the roster in this period.',
        });
        return;
      }
      setPrinting({ kind: 'slips', data: stack });
    } catch (err) {
      setPreparing(false);
      alert?.showError(err, { onRetry: () => void downloadSlips() });
    }
  }, [period, employeeIds, alert]);

  /**
   * Print once the document is on the page, and take it back down afterwards.
   *
   * IT MUST NOT STAY MOUNTED. The drill-down below prints one person's slip, and a
   * roster left in the DOM from an earlier download would print behind it — handing
   * somebody a payslip with every colleague's salary stapled to the back, which is the
   * worst possible version of this feature.
   *
   * `afterprint` is the signal rather than the return of print(): the call blocks until
   * the dialog closes in some engines and returns immediately in others, and unmounting
   * the document while a preview is still open prints blank sheets.
   */
  useEffect(() => {
    if (!printing) return;
    let cancelled = false;

    const previous = document.title;
    document.title = printTitle(printing);
    const done = () => {
      document.title = previous;
      setPrinting(null);
      setPreparing(false);
    };
    window.addEventListener('afterprint', done);

    void whenLogoReady(printing.data.company.logoUrl).then(() => {
      if (cancelled) return;
      window.print();
      // The dialog is gone by now wherever print() blocks; where it does not,
      // `afterprint` is what re-enables the button. Either way it stops saying
      // "Preparing…" once there is nothing left to prepare.
      setPreparing(false);
    });

    return () => {
      cancelled = true;
      document.title = previous;
      window.removeEventListener('afterprint', done);
    };
  }, [printing]);

  /** Opening one person's summary retires the print document, for the reason above. */
  const openEmployee = useCallback((id: string) => {
    setPrinting(null);
    setOpenId(id);
  }, []);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-64" />
        <span role="status" className="sr-only">
          Loading salaries…
        </span>
      </div>
    );
  }
  // Only the first load has nothing to fall back on. A refetch that fails — a period
  // change, a live reload — keeps the roster on screen and says so above it, with the
  // period control still there to recover with.
  if (error && !data) return <ErrorNote message={error} onRetry={reload} retrying={loading} />;
  if (!data) return null;

  return (
    <div className="space-y-6">
      {/*
       * The roster collapses for print.
       *
       * The drill-down is an overlay, so this page stays mounted behind it — and
       * without this the printed payslip came out with the WHOLE COMPANY'S PAY on the
       * sheet above it. One person's slip must carry one person's figures; handing
       * somebody a document listing every colleague's salary is the worst possible
       * version of this feature.
       */}
      <div className="space-y-6 print:hidden">
        {error && <ErrorNote message={error} onRetry={reload} retrying={loading} />}
        <header className="flex flex-wrap items-end justify-between gap-4">
          {period && (
            <PeriodFilter
              period={period}
              onChange={setPeriod}
              /*
               * The company's today, NOT the period's end. Fed `period.to` before, so
               * after one look at August the month box's ceiling became 31 August and
               * every later month — including the current one — could not be picked.
               */
              today={data.today}
              /*
               * Beside the filter, not beside the table: what it downloads is whatever
               * the filter currently says — this month, this year, or a custom span —
               * and putting the two controls together is what makes that obvious
               * without a sentence explaining it.
               */
              actions={
                <>
                  <EmployeeFilter
                    employees={roster.data?.employees ?? []}
                    selected={employeeIds}
                    onChange={setEmployeeIds}
                    loading={roster.loading && !roster.data}
                  />
                  {/*
                   * ONE DOWNLOAD CONTROL, TWO DOCUMENTS. The register is one sheet for the
                   * owner's file; the slips are one sheet per person, to hand out. Both
                   * follow the ticks beside them, and the menu is the same control the
                   * attendance screen uses for the same choice.
                   *
                   * Dead when the ticks leave nobody in this period. An unfiltered empty
                   * roster still prints a register — "nobody was on the roster in March"
                   * is a thing to file — but an empty sheet produced by a filter is a
                   * mistake, and the message under the table says how to undo it.
                   */}
                  <DownloadMenu
                    label={
                      preparing
                        ? 'Preparing…'
                        : employeeIds.size > 0
                          ? // Narrowed, the button says so: it is the last place to notice
                            // that the file is some of the roster before it is one.
                            `${downloadLabel(period)} (${visible.length} of ${data.employees.length})`
                          : downloadLabel(period)
                    }
                    disabled={preparing || (employeeIds.size > 0 && visible.length === 0)}
                    options={[
                      {
                        key: 'register',
                        label: 'Payroll register',
                        hint: 'One sheet for your file: a row per person, with totals.',
                        onSelect: () => void downloadPayroll(),
                      },
                      {
                        key: 'slips',
                        label: 'Salary slips',
                        hint:
                          employeeIds.size > 0
                            ? `One slip per person, each on its own page, for the ${visible.length} selected.`
                            : 'One slip per person, each on its own page, for everyone.',
                        onSelect: () => void downloadSlips(),
                      },
                    ]}
                  />
                </>
              }
            />
          )}
        </header>

        <Card
          title="Payroll"
          meta={
            employeeIds.size > 0
              ? `${visible.length} of ${data.employees.length} on the roster`
              : `${data.employees.length} on the roster`
          }
        >
          {/* The table scrolls inside its own container so the page body never does.
            `min-w` is what makes it actually scroll: without it five columns squeeze
            into a 390px screen and every money figure wraps mid-number. */}
          <div className="-mx-5 overflow-x-auto px-5">
            <table className="w-full min-w-[40rem] text-body">
              <thead className="bg-raised text-left font-mono text-label uppercase tracking-[0.08em] text-ink3">
                <tr>
                  <th scope="col" className="px-4 py-2.5">
                    ID
                  </th>
                  <th scope="col" className="px-4 py-2.5">
                    Name
                  </th>
                  <th scope="col" className="px-4 py-2.5">
                    Department
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right">
                    Set salary
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right">
                    Payable
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visible.map((person) => (
                  <tr
                    key={person.id}
                    className="cursor-pointer transition-colors duration-micro hover:bg-raised"
                    onClick={() => openEmployee(person.id)}
                  >
                    <td className="px-4 py-3 font-mono text-label text-ink3">
                      {person.employeeCode ?? '—'}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        className="text-left font-medium text-ink underline-offset-2 hover:underline"
                      >
                        {person.name}
                      </button>
                      <span className="block text-label text-ink3">
                        {person.presentDays}P · {person.halfDays}H · {person.absentDays}A ·{' '}
                        {person.leaveDays}L
                      </span>
                    </td>
                    <td className="px-4 py-3 text-ink3">{person.department ?? '—'}</td>
                    <td className="tnum px-4 py-3 text-right text-ink2">
                      {/* NULL is "not configured" and renders as a dash, never ₹0.00. */}
                      {person.monthlySalary === null ? '—' : formatMoney(person.monthlySalary)}
                    </td>
                    <td className="tnum px-4 py-3 text-right font-medium text-ink">
                      {person.payable === null ? '—' : formatMoney(person.payable)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* "Nothing matches" and "nothing there" are different answers, and only one of
            them is fixed by changing a filter. */}
          {visible.length === 0 && (
            <p className="px-4 py-6 text-body text-ink3">
              {data.employees.length === 0
                ? 'Nobody is on the roster yet.'
                : 'Nobody you picked was on the roster in this period. Choose “All employees” to see everyone.'}
            </p>
          )}
        </Card>
      </div>

      {openId && period && (
        <EmployeeSalary
          userId={openId}
          from={period.from}
          to={period.to}
          onClose={() => setOpenId(null)}
        />
      )}

      {/*
       * The document being downloaded — hidden on screen, laid out only for print, and
       * only while a download is in flight. `window.print()` needs it in the DOM;
       * nothing else does.
       */}
      {printing && (
        <div className="hidden print:block">
          {printing.kind === 'register' ? (
            <PayrollRegisterDocument data={printing.data} />
          ) : (
            <PayslipStackDocument data={printing.data} />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * One person's summary, over the page's period.
 *
 * A full-screen sheet rather than a side drawer. It was sized for a table of arithmetic
 * that is no longer here; it stays full-width because the payslip it prints is laid out
 * inside it, and a year's month-by-month table still wants the room.
 */
function EmployeeSalary({
  userId,
  from,
  to,
  onClose,
}: {
  userId: string;
  from: string;
  to: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<SalaryPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    setError(null);
    let cancelled = false;

    void authedFetch<SalaryPayload>(`/owner/salary/${userId}?from=${from}&to=${to}`)
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch(() => {
        if (!cancelled) setError('Could not load that salary.');
      });

    return () => {
      cancelled = true;
    };
  }, [userId, from, to]);

  return (
    /*
     * z-40 clears the mobile tab bar (z-30) rather than sitting under it, and the
     * bottom padding keeps the last row off the home indicator on a phone.
     *
     * `print:static` matters: a fixed-position ancestor prints only its first screenful
     * in some engines, and would clip a two-page payslip to whatever fitted the
     * viewport.
     */
    <div className="fixed inset-0 z-40 overflow-y-auto bg-canvas print:static print:overflow-visible print:bg-white">
      <div
        className="mx-auto max-w-4xl px-4 py-6 print:max-w-none print:p-0"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 2rem)' }}
      >
        <div className="flex flex-wrap items-start justify-between gap-4 print:hidden">
          <div>
            <h2 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
              {data?.employee.name ?? 'Payroll'}
            </h2>
            <p className="mt-1 text-body text-ink3">
              {data?.employee.employeeCode ?? '—'}
              {data?.employee.department ? ` · ${data.employee.department}` : ''} ·{' '}
              <span className="tnum">{from}</span> to <span className="tnum">{to}</span>
            </p>
          </div>
          <div className="flex gap-2">
            {data && (
              <button type="button" onClick={() => window.print()} className="btn btn-primary">
                Download slip
              </button>
            )}
            <button type="button" onClick={onClose} className="btn btn-secondary">
              Close
            </button>
          </div>
        </div>

        {error && (
          <p role="alert" className="mt-6 text-body text-leave">
            {error}
          </p>
        )}

        {!data && !error && (
          <div className="mt-6 space-y-4">
            <Skeleton className="h-28" />
            <Skeleton className="h-64" />
          </div>
        )}

        {data && (
          <div className="mt-6 print:hidden">
            <SalaryOverview data={data} />
          </div>
        )}

        {data && (
          <div className="hidden print:block">
            <PayslipDocument data={data} />
          </div>
        )}
      </div>
    </div>
  );
}

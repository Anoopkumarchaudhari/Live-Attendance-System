'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatTime, useApi } from '../../../lib/useApi';
import { formatDate, formatWorkedHours, weekdayName } from '../../../lib/dates';
import {
  PeriodFilter,
  periodOf,
  type Period,
} from '../../../components/console/PeriodFilter';
import {
  StatusFilter,
  matchesStatus,
  tallyByStatus,
} from '../../../components/console/StatusFilter';
import { downloadCsv } from '../../../lib/csv';
import { attendanceCsv, attendanceFilename } from '../../../lib/attendanceCsv';
import { whenLogoReady } from '../../../lib/print';
import { DownloadMenu } from '../../../components/console/DownloadMenu';
import {
  AttendanceDocument,
  type AttendanceDocumentData,
} from '../../../components/console/AttendanceDocument';
import { PrintSheet } from '../../../components/console/PrintSheet';

/**
 * §9 Attendance — the current month by default. READ-ONLY.
 *
 * An employee cannot correct their own record; only the owner can, only on the day
 * itself, and every correction appears here with its reason. That visibility is what
 * makes an owner edit accountable rather than silent.
 *
 * The month comes from the SERVER's default range, not from a period this page picks:
 * "this month" depends on the company's local today, which the browser does not know
 * until a response arrives. Choosing it here would cost every page load an extra
 * request. The filter reads the mode back off what came, so the control still opens on
 * Month rather than Custom.
 */

interface Payload {
  today: string;
  timezone: string;
  period: { from: string; to: string };
  rows: {
    id: string;
    workDate: string;
    firstIn: string | null;
    lastOut: string | null;
    workedMinutes: number;
    dayStatus: string;
    isLate: boolean;
    lateByMinutes: number;
    /** What they themselves said about arriving late, on the day they said it. */
    lateReason: { text: string; at: string; editable: boolean } | null;
    edited: {
      by: string | null;
      at: string;
      field: string | null;
      oldValue: string | null;
      newValue: string | null;
      reason: string | null;
    } | null;
  }[];
}

/**
 * "check-in 12:18 → 12:14" — what the employer actually changed.
 *
 * This screen has always named the person and printed their reason, and stopped there.
 * But the reason explains a change the reader cannot see: the new time is in the row,
 * the old one is gone, and "corrected because of heavy rain" gives no way to tell a
 * four-minute tidy-up from an hour taken off somebody's day. The before is the whole
 * substance of what /terms calls a correction being "visible to the affected employee".
 */
function CorrectionChange({
  edited,
  timezone,
}: {
  edited: NonNullable<Payload['rows'][number]['edited']>;
  timezone: string;
}) {
  if (!edited.newValue) return null;

  const what = edited.field === 'last_out' ? 'check-out' : 'check-in';
  const from = edited.oldValue ? formatTime(edited.oldValue, timezone) : null;
  const to = formatTime(edited.newValue, timezone);

  /*
   * Nothing to show when the clock did not move — an employer can save the correction
   * drawer unchanged to record a reason, and "12:11 PM → 12:11 PM" is a sentence shaped
   * like a change rather than a change. Compared as RENDERED, because the original
   * punch carries seconds and the correction is to the minute, so two values that
   * display identically are not equal as instants.
   */
  if (from === to) return null;

  return (
    <span className="block">
      {what}{' '}
      {from ? (
        <>
          <span className="tnum">{from}</span>
          <span aria-hidden="true"> → </span>
          <span className="sr-only"> changed to </span>
          <span className="tnum font-medium text-ink2">{to}</span>
        </>
      ) : (
        <>
          set to <span className="tnum font-medium text-ink2">{to}</span>
        </>
      )}
    </span>
  );
}

/**
 * The employer's stated reason, on the employee's own row.
 *
 * /terms promises every correction is "permanently attributed and visible to the
 * affected employee". The reason is the substance of that promise, and rendering it
 * beside the change is what makes the record answerable rather than merely logged.
 */
function CorrectionReason({ reason }: { reason: string | null }) {
  if (!reason) return null;
  return <span className="block italic">&ldquo;{reason}&rdquo;</span>;
}

/**
 * What THEY said, on the morning they arrived late.
 *
 * Kept on their own history and not only on Live, because this is the screen somebody
 * opens when a month's pay looks wrong. A half day with a deduction and no memory of why
 * is the argument this whole feature exists to prevent, and it is only prevented if the
 * sentence is still findable in November.
 */
function LateReason({ text }: { text: string }) {
  return (
    <span className="block text-label text-ink3">
      You said: <span className="italic">&ldquo;{text}&rdquo;</span>
    </span>
  );
}

/** A letter alongside every colour, per §4. */
const LETTER: Record<string, string> = {
  present: 'P',
  half_day: 'H',
  absent: 'A',
  leave: 'L',
  weekend: 'W',
  holiday: 'F',
};

const STYLE: Record<string, string> = {
  present: 'bg-present-soft/10 text-present',
  half_day: 'bg-half-soft/20 text-half',
  absent: 'bg-absent-soft/10 text-absent',
  leave: 'bg-leave-soft/10 text-leave',
  weekend: 'bg-weekoff/20 text-ink3',
  holiday: 'bg-holiday/10 text-holiday',
};

export default function EmployeeAttendancePage() {
  /**
   * Null until the first response says what "today" is IN THE COMPANY'S ZONE — the same
   * reason the owner's table cannot seed its own period. A phone in another zone would
   * otherwise open on a day the company has not had yet, then send that back as a
   * filter. The server's unfiltered default is the last six days, so the control and
   * the table agree without a second request.
   */
  const [period, setPeriod] = useState<Period | null>(null);
  const [statuses, setStatuses] = useState<Set<string>>(() => new Set());

  const query = period ? `?from=${period.from}&to=${period.to}` : '';
  const { data, error, loading } = useApi<Payload>(`/me/attendance${query}`);

  const counts = useMemo(() => tallyByStatus(data?.rows ?? []), [data]);
  const rows = useMemo(
    () => (data?.rows ?? []).filter((row) => matchesStatus(statuses, row.dayStatus)),
    [data, statuses],
  );

  /**
   * An employee's own record, in a file they keep.
   *
   * Worth having for the same reason the screen exists at all: this is the evidence
   * behind somebody's pay, and "you can look at it on our website" is a weaker thing to
   * offer than a copy they hold. Same builder as the owner's export, minus the columns
   * that name a person — every row here is theirs.
   */
  const downloadCsvFile = useCallback(() => {
    if (!data) return;
    downloadCsv(
      attendanceFilename({ from: data.period.from, to: data.period.to, statuses }),
      attendanceCsv(rows, {
        withEmployee: false,
        formatTime: (iso) => formatTime(iso, data.timezone),
      }),
    );
  }, [data, rows, statuses]);

  /** The letterhead for the printed copy. Silent — see the owner's table. */
  const profile = useApi<{
    company: { name: string; companyCode: string; logoUrl: string | null };
  }>('/me/profile', { silent: true });

  const [sheet, setSheet] = useState<AttendanceDocumentData | null>(null);

  const downloadPdf = useCallback(() => {
    if (!data) return;
    setSheet({
      company: {
        name: profile.data?.company.name ?? '',
        companyCode: profile.data?.company.companyCode ?? '',
        logoUrl: profile.data?.company.logoUrl ?? null,
      },
      period: data.period,
      rows,
      // Their own record: the sheet is about one person and never names them in a
      // column, so there is nothing to put here.
      employeeName: null,
      statuses: [...statuses],
      timezone: data.timezone,
      formatTime: (iso) => formatTime(iso, data.timezone),
      withEmployee: false,
    });
  }, [data, profile.data, rows, statuses]);

  useEffect(() => {
    if (!sheet) return;
    let cancelled = false;

    const done = () => setSheet(null);
    window.addEventListener('afterprint', done);

    void whenLogoReady(sheet.company.logoUrl).then(() => {
      if (!cancelled) window.print();
    });

    return () => {
      cancelled = true;
      window.removeEventListener('afterprint', done);
    };
  }, [sheet]);

  if (loading && !data) return <p className="text-body text-ink3">Loading…</p>;
  if (error) return <p className="text-body text-leave">{error}</p>;
  if (!data) return null;

  /*
   * The control follows what was ASKED for, not what came back, so it never looks
   * ignored while a filtered request is still in flight — the rows underneath stay on
   * the previous period until the new ones land.
   *
   * Before anything has been asked for, the mode is READ BACK from the range the server
   * chose, which is the current month. Naming it here instead would be this file
   * asserting what the default is; `periodOf` recognises whatever it turns out to be.
   */
  const shown = period ?? periodOf(data.period.from, data.period.to, data.today);

  return (
    /*
     * `print:hidden` on the screen, with the sheet portalled out below it. Without this
     * a download prints the filters, the cards and the browser's URL footer, and the
     * document behind all of it — see PrintSheet.
     */
    <div className="space-y-4 print:hidden">
      <header>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-ink">Attendance</h1>
        <p className="mt-1 text-body text-ink3">
          {formatDate(data.period.from)} to {formatDate(data.period.to)}. This is your own
          record only.
        </p>
      </header>

      {/*
        The same two controls the owner's table has, and for the same reason: this list
        runs to a month or a year now, and "which of these were half days" is not a
        question anybody should answer by scrolling. Month/Year/Custom rather than the
        fixed six days it was pinned to — an employee checking last month's pay could
        not reach last month.
      */}
      <div className="space-y-4">
        <PeriodFilter
          period={shown}
          onChange={setPeriod}
          today={data.today}
          actions={
            <DownloadMenu
              label={`Download ${rows.length} ${rows.length === 1 ? 'day' : 'days'}`}
              disabled={rows.length === 0}
              options={[
                {
                  key: 'excel',
                  label: 'Excel (CSV)',
                  hint: 'Opens in Excel or Sheets.',
                  onSelect: downloadCsvFile,
                },
                {
                  key: 'pdf',
                  label: 'PDF',
                  hint: 'A copy of your record to keep or send.',
                  onSelect: downloadPdf,
                },
              ]}
            />
          }
        />
        <StatusFilter selected={statuses} onChange={setStatuses} counts={counts} />
      </div>

      <div className="overflow-hidden border border-line bg-surface">
        {/*
         * TWO RENDERINGS OF ONE LIST — the table from md up, stacked cards below it.
         *
         * This is the screen an employee opens on their own phone, and it was a
         * five-column table that scrolled sideways: checking your hours meant dragging
         * right and losing the date off the left edge, which is the column you were
         * reading against. Only one rendering is ever in the layout, so nothing is
         * announced twice.
         */}
        <div className="hidden md:block">
          <table className="w-full text-body">
            <thead className="bg-raised text-left text-label uppercase tracking-wide text-ink3">
              <tr>
                <th scope="col" className="px-4 py-2.5">Date</th>
                <th scope="col" className="px-4 py-2.5">In</th>
                <th scope="col" className="px-4 py-2.5">Out</th>
                <th scope="col" className="px-4 py-2.5">Day</th>
                {/* HH:MM in the heading, so 08:30 is not read as half past eight. */}
                <th scope="col" className="px-4 py-2.5">Hrs (h:m)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => (
                <tr key={row.id} className={row.edited ? 'bg-absent-soft/18/40' : undefined}>
                  <td className="tnum px-4 py-3 text-ink2">
                    {formatDate(row.workDate)}
                    {/* The weekday, under the date. This list runs across a week, and
                        "was that the Saturday?" is the first question asked of any row
                        on it. */}
                    <span className="block text-label text-ink3">
                      {weekdayName(row.workDate)}
                    </span>
                    {row.lateReason && <LateReason text={row.lateReason.text} />}
                    {row.edited && (
                      <span className="block text-label text-ink3">
                        Corrected by {row.edited.by ?? 'your employer'}
                        <CorrectionChange
                          edited={row.edited}
                          timezone={data.timezone}
                        />
                        <CorrectionReason reason={row.edited.reason} />
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {formatTime(row.firstIn, data.timezone)}
                    {row.isLate && (
                      <span className="ml-1 text-label text-absent">
                        +{row.lateByMinutes}m
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">{formatTime(row.lastOut, data.timezone)}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex items-center gap-1 rounded-pill px-2 py-0.5 text-label font-medium ${
                        STYLE[row.dayStatus] ?? 'bg-raised text-ink2'
                      }`}
                    >
                      <span aria-hidden="true">{LETTER[row.dayStatus] ?? '?'}</span>
                      {row.dayStatus.replace('_', ' ')}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-ink3">
                    {formatWorkedHours(row.workedMinutes)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* ── Phones: the same rows, stacked ── */}
        <ul className="divide-y divide-line md:hidden">
          {rows.map((row) => (
            <li key={row.id} className="p-4">
              <div className="flex items-start justify-between gap-3">
                <p className="tnum text-body font-medium text-ink">
                  {formatDate(row.workDate)}
                  <span className="ml-2 text-label font-normal text-ink3">
                    {weekdayName(row.workDate)}
                  </span>
                </p>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded-pill px-2 py-0.5 text-label font-medium ${
                    STYLE[row.dayStatus] ?? 'bg-raised text-ink2'
                  }`}
                >
                  <span aria-hidden="true">{LETTER[row.dayStatus] ?? '?'}</span>
                  {row.dayStatus.replace('_', ' ')}
                </span>
              </div>

              <dl className="mt-3 grid grid-cols-3 gap-2">
                <div>
                  <dt className="text-label uppercase tracking-[0.04em] text-ink3">In</dt>
                  <dd className="tnum text-body text-ink">
                    {formatTime(row.firstIn, data.timezone)}
                    {row.isLate && (
                      <span className="ml-1 text-label text-absent">
                        +{row.lateByMinutes}m
                      </span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-label uppercase tracking-[0.04em] text-ink3">Out</dt>
                  <dd className="tnum text-body text-ink">
                    {formatTime(row.lastOut, data.timezone)}
                  </dd>
                </div>
                <div>
                  <dt className="text-label uppercase tracking-[0.04em] text-ink3">
                    Hours (h:m)
                  </dt>
                  <dd className="tnum text-body text-ink">
                    {formatWorkedHours(row.workedMinutes)}
                  </dd>
                </div>
              </dl>

              {row.lateReason && (
                <p className="mt-2">
                  <LateReason text={row.lateReason.text} />
                </p>
              )}

              {/* A correction is never hidden from the person it was made about, at
                  any screen size — that visibility is what makes an owner's edit
                  accountable rather than silent. */}
              {row.edited && (
                <p className="mt-2 text-label text-ink3">
                  Corrected by {row.edited.by ?? 'your employer'}
                  <CorrectionChange
                    edited={row.edited}
                    timezone={data.timezone}
                  />
                  <CorrectionReason reason={row.edited.reason} />
                </p>
              )}
            </li>
          ))}
        </ul>

        {/* "Nothing matches" and "nothing happened" are different answers, and only one
            of them is fixed by changing a filter. Telling somebody their month is empty
            while a chip is quietly hiding every row is how they conclude their
            attendance was lost. */}
        {rows.length === 0 && (
          <p className="px-4 py-6 text-body text-ink3">
            {data.rows.length > 0
              ? 'No days match this filter. Clear it to see the rest.'
              : 'Nothing recorded in this range.'}
          </p>
        )}
      </div>

      {/* Portalled to the body, so the `print:hidden` above cannot switch it off.
          Mounted only while a download is in flight, so a later Ctrl+P does not come
          out with this behind it. */}
      {sheet && (
        <PrintSheet>
          <AttendanceDocument data={sheet} />
        </PrintSheet>
      )}
    </div>
  );
}

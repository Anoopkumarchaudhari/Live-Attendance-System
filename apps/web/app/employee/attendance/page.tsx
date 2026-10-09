'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatTime, useApi } from '../../../lib/useApi';
import { useLiveReload } from '../../../lib/live';
import { CheckoutClaimPrompt } from '../../../components/attendance/CheckoutClaimPrompt';
import {
  formatDate,
  formatWorkedDuration,
  formatWorkedHours,
  weekdayName,
  weekdayShort,
} from '../../../lib/dates';
import { noPunchLine } from '../../../lib/dayLine';
import {
  PeriodFilter,
  periodOf,
  type Period,
  periodQuery,
} from '../../../components/console/PeriodFilter';
import {
  StatusFilter,
  matchesStatus,
  tallyByStatus,
} from '../../../components/console/StatusFilter';
import {
  OvertimeFilter,
  hasOvertime,
  tallyOvertime,
} from '../../../components/console/OvertimeFilter';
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
    /** Their own overtime — see the note on the owner's copy of this row. */
    overtimeMinutes: number;
    overtimeApproved: boolean;
    /** True when the night sweep ended a day nobody ended. */
    autoClosed: boolean;
    /**
     * "What time did you leave?", where the employer has asked.
     *
     * `pending` with no `lastOut` is the question waiting for an answer, and the only
     * state that puts a form on this screen.
     */
    checkoutClaim: {
      id: string;
      status: string;
      lastOut: string | null;
      note: string | null;
    } | null;
    edited: {
      by: string | null;
      at: string;
      field: string | null;
      oldValue: string | null;
      newValue: string | null;
      reason: string | null;
    } | null;
    /**
     * Their employer corrected what the day COUNTS as — to present, a half day, absent
     * or leave. `from` is what it said before; `by` is null where the owner's name is
     * not theirs to read, exactly as on `edited`.
     */
    statusCorrection: {
      to: string;
      /** 'paid' | 'unpaid' when `to` is leave. */
      leaveType: string | null;
      from: string;
      by: string | null;
      at: string;
      reason: string;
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

/** A status as the chips word it, with the kind of leave where one is known. */
const STATUS_WORD: Record<string, string> = {
  present: 'Present',
  half_day: 'Half day',
  absent: 'Absent',
  leave: 'Leave',
  weekend: 'Week off',
  holiday: 'Holiday',
};

function statusWords(status: string, leaveType?: string | null): string {
  const word = STATUS_WORD[status] ?? status;
  return status === 'leave' && leaveType ? `${word} (${leaveType})` : word;
}

/**
 * "Status corrected by your employer · Absent → Present", and their reason.
 *
 * Shown WHICHEVER WAY IT WENT, and for the same reason a time correction is. The chip
 * reads Present over a 01:50 PM arrival, or Absent over a day they remember working, and
 * without this line the person whose day it is cannot tell a decision from a glitch.
 * What it was before is the half they would dispute, so it is printed beside what it
 * became — /terms promises a correction is "visible to the affected employee", and a
 * new status with no old one is only half visible.
 */
function StatusCorrected({
  correction,
}: {
  correction: NonNullable<Payload['rows'][number]['statusCorrection']>;
}) {
  return (
    <>
      Status corrected by {correction.by ?? 'your employer'}
      <span className="block">
        {statusWords(correction.from)}
        <span aria-hidden="true"> → </span>
        <span className="sr-only"> changed to </span>
        <span className="font-medium text-ink2">
          {statusWords(correction.to, correction.leaveType)}
        </span>
      </span>
      <CorrectionReason reason={correction.reason} />
    </>
  );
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
  /** Narrow to the days that earned extra hours. */
  const [overtimeOnly, setOvertimeOnly] = useState(false);

  /*
   * `null` while the range reads backwards, which stops a half-typed date being sent to
   * a server that can only refuse it. See periodQuery — the screen holds what it has
   * until the date is finished.
   */
  const query = periodQuery(period);
  const { data, error, loading, reload } = useApi<Payload>(
    query === null ? null : `/me/attendance${query}`,
  );

  // "What time did you leave?" is asked on this screen, and so is its outcome shown.
  useLiveReload(reload, ['attendance']);

  const counts = useMemo(() => tallyByStatus(data?.rows ?? []), [data]);
  /** Counted before its own filter and after every other — see the owner's copy. */
  const overtimeCount = useMemo(() => tallyOvertime(data?.rows ?? []), [data]);
  const rows = useMemo(
    () =>
      (data?.rows ?? [])
        .filter((row) => matchesStatus(statuses, row.dayStatus))
        .filter((row) => !overtimeOnly || hasOvertime(row)),
    [data, statuses, overtimeOnly],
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
      {/*
        THE QUESTION, ABOVE THEIR OWN RECORD.

        At the top rather than beside the day it is about, and that is the point: the row
        for last Thursday is somewhere down a month-long list, and a prompt buried there
        would be answered by nobody. This is the one thing on the screen somebody else is
        waiting on.
      */}
      {(data.rows ?? [])
        .filter((row) => row.checkoutClaim?.status === 'pending' && !row.checkoutClaim.lastOut)
        .map((row) => (
          <CheckoutClaimPrompt
            key={row.id}
            attendanceId={row.id}
            workDate={row.workDate}
            firstIn={row.firstIn}
            timezone={data.timezone}
            onSaved={reload}
          />
        ))}

      <header>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">Attendance</h1>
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
        <OvertimeFilter active={overtimeOnly} onChange={setOvertimeOnly} count={overtimeCount} />
      </div>

      <div className="overflow-hidden rounded-card border border-line bg-surface">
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
                {/*
                  ALWAYS, and named the same word the owner's table uses.
                  
                  It began as a column that appeared only in months that had some, on the
                  reasoning that a column of dashes says nothing. That was wrong for the
                  person whose record it is: a column that comes and goes cannot be looked
                  FOR, and "was I paid for that evening" is a question somebody asks about
                  a month that turns out to have none. An empty column answers it; a
                  missing one reads as a missing feature.
                */}
                <th scope="col" className="px-4 py-2.5">OverTime</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => (
                <tr key={row.id} className={row.edited ? 'bg-warn-soft/18/40' : undefined}>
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
                    {row.statusCorrection && (
                      <span className="block text-label text-ink3">
                        <StatusCorrected correction={row.statusCorrection} />
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {formatTime(row.firstIn, data.timezone)}
                    {row.isLate && (
                      <span className="ml-1 text-label text-warn">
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
                  <td className="px-4 py-3 text-ink3">
                      {row.overtimeMinutes ? (
                        <>
                          {formatWorkedHours(row.overtimeMinutes)}
                          {/*
                            SAID PLAINLY ON THEIR OWN RECORD. Extra hours that are recorded
                            and extra hours that have been agreed to are different things,
                            and the person who worked them is the one who most needs to
                            know which of the two they are looking at.
                          */}
                          {!row.overtimeApproved && (
                            <span className="block text-label text-warn">
                              waiting for approval
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="text-ink3">—</span>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* ── Phones: the same rows, stacked ── */}
        {/*
         * TWO LINES PER DAY, and it used to be four.
         *
         * Each row carried a three-cell `<dl>` — IN, OUT, HOURS (H:M) — with its labels
         * repeated on every single day. Over a month that is ninety-three headings
         * printed to caption six clock times a day, and it cost so much height that five
         * days filled a phone screen: a thirty-one day month took six screens to read.
         *
         * The labels are gone because the LINE says what they said. Two times either
         * side of an en dash is a shift, in any language, and it is the arrangement every
         * printed timesheet has used for a century. The worked total keeps its units
         * ('8h 52m') precisely because it lost its heading — see formatWorkedDuration,
         * where the reason a bare '08:52' beside two clock times is dangerous is spelled
         * out.
         *
         * The date row and the time row are now the whole card: WHEN and WHAT, one under
         * the other, with the status at the far right where a scanning eye can run down a
         * single column of chips. Roughly nine days a screen instead of five.
         */}
        <ul className="divide-y divide-line md:hidden">
          {rows.map((row) => (
            <li key={row.id} className="px-4 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <p className="tnum truncate text-body font-medium text-ink">
                  {/*
                   * THE WEEKDAY LEADS, abbreviated. "Was that the Saturday?" is the first
                   * question anybody asks of a row on this list, and it was answered in
                   * grey at the END of the line — after a date whose own digits already
                   * repeat the month and year on all thirty-one rows. Three letters in
                   * front of the date answers it before the eye has to travel.
                   */}
                  <span className="text-ink2">{weekdayShort(row.workDate)}</span>{' '}
                  {formatDate(row.workDate)}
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

              <p className="tnum mt-1 text-label text-ink3">
                {/*
                 * TODAY IS NAMED. A list that opens on the current month puts today in
                 * the middle of thirty other rows that look exactly like it, and the row
                 * a person came to check is the one they then have to find by date.
                 */}
                {row.workDate === data.today && (
                  <span className="font-medium text-ink2">Today · </span>
                )}

                {row.firstIn ? (
                  <>
                    {formatTime(row.firstIn, data.timezone)}
                    {row.isLate && (
                      <span className="text-warn"> +{row.lateByMinutes}m</span>
                    )}
                    {' – '}
                    {/*
                     * An open shift says so rather than printing an em dash. A dash here
                     * means "no value", and "no check-out" and "has not checked out yet"
                     * are the difference between a payroll problem and an ordinary
                     * afternoon.
                     */}
                    {row.lastOut ? (
                      formatTime(row.lastOut, data.timezone)
                    ) : (
                      <span className="text-ink2">still in</span>
                    )}
                    {row.workedMinutes > 0 &&
                      ` · ${formatWorkedDuration(row.workedMinutes)}`}
                  </>
                ) : (
                  noPunchLine(row.dayStatus)
                )}
              </p>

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

              {row.statusCorrection && (
                <p className="mt-2 text-label text-ink3">
                  <StatusCorrected correction={row.statusCorrection} />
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

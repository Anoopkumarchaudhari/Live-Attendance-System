"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AttendanceTable,
  type AttendanceRow,
} from "../../../components/attendance/AttendanceTable";
import {
  EyeDialog,
  type DayEvidence,
} from "../../../components/attendance/EyeDialog";
import {
  PeriodFilter,
  periodOf,
  type Period,
  periodQuery,
} from "../../../components/console/PeriodFilter";
import {
  StatusFilter,
  matchesStatus,
  tallyByStatus,
} from "../../../components/console/StatusFilter";
import {
  EmployeeFilter,
  chosenEmployees,
  describeEmployees,
  matchesEmployee,
  type FilterableEmployee,
} from "../../../components/console/EmployeeFilter";
import { Drawer } from "../../../components/ui/Drawer";
import { ReviewQueue } from "../../../components/attendance/ReviewQueue";
import type { DayStatus } from "@liveattendance/shared";
import {
  Button,
  DAY_STATUS_LABEL,
  ErrorNote,
  StatusChip,
} from "../../../components/ui/primitives";
import { useAlert } from "../../../components/ui/AlertDialog";
import { authedFetch, formatTime, useApi } from "../../../lib/useApi";
import { useLiveReload } from "../../../lib/live";
import { downloadCsv } from "../../../lib/csv";
import {
  attendanceCsv,
  attendanceFilename,
} from "../../../lib/attendanceCsv";
import { whenLogoReady } from "../../../lib/print";
import { DownloadMenu } from "../../../components/console/DownloadMenu";
import {
  AttendanceDocument,
  type AttendanceDocumentData,
} from "../../../components/console/AttendanceDocument";
import { PrintSheet } from "../../../components/console/PrintSheet";
import { GroupByFilter } from "../../../components/console/GroupByFilter";
import {
  OvertimeFilter,
  hasOvertime,
  tallyOvertime,
} from "../../../components/console/OvertimeFilter";
import {
  flattenGroups,
  groupAttendance,
  rowUnit,
  type GroupBy,
} from "../../../lib/attendanceGroups";
import { formatDate, weekdayName } from "../../../lib/dates";
import { CONTROL_AREA } from "../../../components/ui/Form";

/**
 * §8.5 — the attendance table.
 *
 * A day inside the correction window can have its STATUS corrected — present, half day,
 * absent or leave; older days cannot. The `editable` flag from the API only decides
 * whether the control is SHOWN — the edit_recent_only RLS policy is what actually
 * refuses, so hiding the button is convenience rather than the control.
 *
 * THE PERIOD IS IN THE URL-SHAPED QUERY, not in the component's head alone: the same
 * from/to the dashboard uses, so "March" means one thing across the console. The table
 * defaults to the last six days, which is the span §8.5 specifies; the filter is what
 * makes any other span reachable without a developer.
 */

interface Payload {
  today: string;
  timezone: string;
  period: { from: string; to: string };
  rows: AttendanceRow[];
}

export default function AttendancePage() {
  /**
   * Null until the first response says what "today" is IN THE COMPANY'S ZONE.
   *
   * The filter cannot be initialised from the browser's clock: a device in another
   * timezone would open on the wrong day and then send it back as a filter, so the
   * owner would be looking at a day the company has not had yet. The unfiltered first
   * request is what establishes it.
   */
  const [period, setPeriod] = useState<Period | null>(null);

  /*
   * `null` while the range reads backwards, which stops a half-typed date being sent to
   * a server that can only refuse it. See periodQuery — the screen holds what it has
   * until the date is finished.
   */
  const query = periodQuery(period);
  const { data, error, loading, reload } = useApi<Payload>(
    query === null ? null : `/owner/attendance${query}`,
  );

  // The review queue on this screen: an employee's answer, and the night job's findings.
  useLiveReload(reload, ["attendance"]);

  /**
   * The two narrowing filters, applied over rows the period has ALREADY fetched.
   *
   * Client-side on purpose. The period is the expensive axis — it decides how much data
   * crosses the wire — and these two only decide how much of it is drawn. Sending them
   * to the server would cost a round trip per checkbox and make the counts on the chips
   * impossible, since a server returning only matches cannot say how many it left out.
   */
  const [statuses, setStatuses] = useState<Set<string>>(() => new Set());
  /** Narrow to the days that earned extra hours. Off is "not filtered", like the chips. */
  const [overtimeOnly, setOvertimeOnly] = useState(false);
  /** The ticked people. Empty is "everybody", the same state model as `statuses`. */
  const [employeeIds, setEmployeeIds] = useState<Set<string>>(() => new Set());
  /**
   * How the surviving rows are ARRANGED — a different question from which rows there
   * are, which is why it is a separate control rather than another filter.
   *
   * Ungrouped by default: the API already returns newest-date-first, which is the right
   * shape for the morning question ("who is in"), and a screen that opened pre-grouped
   * would be answering a question nobody asked yet.
   */
  const [groupBy, setGroupBy] = useState<GroupBy>("none");

  /**
   * The roster, for the employee dropdown — see EmployeeFilter for why it is not built
   * from the rows on screen. Silent: this is a filter's option list, and a screen whose
   * table loaded fine should not raise a dialog because the dropdown did not.
   */
  /*
   * `includeRemoved`, unlike the roster screen — and the two want opposite defaults for
   * the same reason.
   *
   * That screen answers "who works here", so people who have left are noise it hides
   * behind a toggle. This dropdown filters HISTORY, and a leaver's attendance is
   * precisely what an owner comes here to look up after they have gone. Their rows are
   * still in the table either way; leaving them out of the filter would mean the only
   * way to find them is to scroll, which for a year of days is no way at all.
   */
  const roster = useApi<{ employees: FilterableEmployee[] }>(
    "/owner/employees?includeRemoved=true",
    { silent: true },
  );

  /**
   * The letterhead for the printed sheet. Silent and unblocking: a download whose logo
   * or company name did not arrive is a download missing its letterhead, which is a far
   * smaller problem than a dialog on a screen nobody asked to print from.
   */
  const profile = useApi<{
    company: { name: string; companyCode: string; logoUrl: string | null };
  }>("/owner/profile", { silent: true });

  /**
   * Whether the folded filter panel is open. Phone only — `lg` ignores it entirely.
   *
   * Closed on arrival, deliberately. The period an owner wants on opening this screen is
   * almost always the one the server already chose, and a panel that remembered being
   * open would hand back the empty first screen this exists to fix.
   */
  const [filtersOpen, setFiltersOpen] = useState(false);

  /**
   * How many filters are NARROWING the table right now — the number beside "Filters".
   *
   * It is what makes folding the panel honest. The header already prints the period in
   * words, so the only thing hiding these controls could conceal is a filter quietly
   * cutting rows out; this says how many, on the button that hides them. Group-by is not
   * counted: it arranges rows, it does not remove any.
   */
  const activeFilters =
    (employeeIds.size > 0 ? 1 : 0) +
    (statuses.size > 0 ? 1 : 0) +
    // Overtime narrows rows too, and was the one filter the count left out — so a
    // folded panel with only it ticked hid rows while the button said nothing was.
    (overtimeOnly ? 1 : 0);

  /** Which day's status is being corrected. */
  const [correcting, setCorrecting] = useState<AttendanceRow | null>(null);
  /** Which day's reason is being written. Separate from `correcting` — see ReasonDrawer. */
  const [explaining, setExplaining] = useState<AttendanceRow | null>(null);

  /**
   * The eye. Two pieces of state, and they are not the same thing: `inspecting` is
   * which row was opened (so the drawer can appear at once), `evidence` is what came
   * back for it. Collapsing them into one would leave the drawer closed until the
   * request landed, which reads as the icon not working.
   */
  const [inspecting, setInspecting] = useState<AttendanceRow | null>(null);
  const [evidence, setEvidence] = useState<DayEvidence | null>(null);
  const alert = useAlert();

  /**
   * Fetched ON OPEN, never with the table.
   *
   * Every photo here is a signed object URL, and signing is per-object work: a table
   * showing a month would sign several hundred links to draw an icon nobody pressed.
   * The row already carries `hasPhoto`, which is all the icon itself needs to know.
   */
  /**
   * FACETED, in the order the two filters actually compose.
   *
   * The employee filter narrows first, and the status counts are taken from THAT — so
   * ticking nobody shows the whole company's tally, and picking one person re-counts
   * for them. Counting before the employee filter would tell an owner looking at one
   * employee that there are nine absences, meaning nine somewhere in the company.
   *
   * The status filter is deliberately NOT reflected in its own counts: a chip that
   * reads "Absent 3" while unticked has to still read 3 once ticked, or the number
   * changes under the click that was supposed to select it.
   */
  const byEmployee = useMemo(
    () =>
      (data?.rows ?? []).filter((row) => matchesEmployee(employeeIds, row.userId)),
    [data, employeeIds],
  );

  const counts = useMemo(() => tallyByStatus(byEmployee), [byEmployee]);
  /*
   * COUNTED BEFORE ITS OWN FILTER AND AFTER EVERY OTHER, exactly as the day chips are:
   * the number beside the chip has to say how many rows ticking it WOULD leave, which is
   * a question about the set it is applied to rather than about the set it produces.
   */
  const overtimeCount = useMemo(() => tallyOvertime(byEmployee), [byEmployee]);

  const rows = useMemo(
    () =>
      byEmployee
        .filter((row) => matchesStatus(statuses, row.dayStatus))
        // AND, not OR: "Present + OverTime" is present days that ran long, which is the
        // question somebody reconciling a month's extra hours is actually asking.
        .filter((row) => !overtimeOnly || hasOvertime(row)),
    [byEmployee, statuses, overtimeOnly],
  );

  const downloadUnit = useMemo(() => rowUnit(rows), [rows]);

  const groups = useMemo(() => groupAttendance(rows, groupBy), [rows, groupBy]);

  /*
   * THE EXPORTS FOLLOW THE GROUPING. A file whose rows are in a different order from
   * the table it was downloaded from is the kind of difference nobody notices until
   * they are comparing the two side by side and cannot make them agree.
   */
  const orderedRows = useMemo(() => flattenGroups(groups, rows), [groups, rows]);

  /**
   * The download, built from `rows` — the FILTERED ones.
   *
   * No request and no spinner: the data is already here, so the file is whatever the
   * table is showing at the moment the button is pressed. That is the guarantee worth
   * having — an export that quietly ignored the status chips would be wrong in a way
   * nobody checks until they have already sent it to somebody.
   */
  const chosen = useMemo(
    () => chosenEmployees(roster.data?.employees ?? [], employeeIds),
    [roster.data, employeeIds],
  );

  const downloadCsvFile = useCallback(() => {
    if (!data) return;

    downloadCsv(
      attendanceFilename({
        from: data.period.from,
        to: data.period.to,
        // One name, or a count: three names in a filename is a path nobody can read.
        employeeName: describeEmployees(chosen, 1),
        statuses,
      }),
      attendanceCsv(orderedRows, {
        withEmployee: true,
        formatTime: (iso) => formatTime(iso, data.timezone),
      }),
    );
  }, [data, chosen, statuses, orderedRows]);

  /**
   * The PDF, via the browser's own "Save as PDF" — the same path the payslip and the
   * payroll register take, so there is no PDF library in the bundle.
   *
   * The document is mounted only while it is being printed. Leaving it in the DOM would
   * mean the NEXT print on this page — a payslip opened from anywhere, a Ctrl+P — came
   * out with a month of somebody's attendance stapled behind it.
   */
  const [sheet, setSheet] = useState<AttendanceDocumentData | null>(null);

  const downloadPdf = useCallback(() => {
    if (!data) return;
    setSheet({
      company: {
        name: profile.data?.company.name ?? "",
        companyCode: profile.data?.company.companyCode ?? "",
        logoUrl: profile.data?.company.logoUrl ?? null,
      },
      period: data.period,
      // Flattened rows for the totals and the empty check; `groups` for the layout.
      rows: orderedRows,
      groups,
      employeeName: describeEmployees(chosen),
      employeeCount: chosen.length,
      statuses: [...statuses],
      timezone: data.timezone,
      formatTime: (iso) => formatTime(iso, data.timezone),
      withEmployee: true,
    });
  }, [data, profile.data, orderedRows, groups, chosen, statuses]);

  /*
   * `afterprint` rather than the return of print(): the call blocks until the dialog
   * closes in some engines and returns immediately in others, and unmounting the
   * document while a preview is still open prints blank sheets.
   */
  useEffect(() => {
    if (!sheet) return;
    let cancelled = false;

    const done = () => setSheet(null);
    window.addEventListener("afterprint", done);

    void whenLogoReady(sheet.company.logoUrl).then(() => {
      if (!cancelled) window.print();
    });

    return () => {
      cancelled = true;
      window.removeEventListener("afterprint", done);
    };
  }, [sheet]);

  /**
   * Which opening of the eye the fetch in flight belongs to.
   *
   * Closing the dialog while the evidence was still loading used to be undone a moment
   * later: the fetch landed, `setEvidence` ran, and the dialog reopened by itself on a
   * day the owner had just dismissed. The token is bumped on every open AND every close,
   * so an answer that arrives for an earlier opening is dropped.
   */
  const inspectToken = useRef(0);
  const inspect = useCallback(
    (row: AttendanceRow) => {
      const token = ++inspectToken.current;
      setInspecting(row);
      setEvidence(null);
      void (async () => {
        const found = await alert.run(() =>
          authedFetch<DayEvidence>(`/owner/attendance/${row.id}/evidence`),
        );
        if (token !== inspectToken.current) return;
        /*
         * `run` resolves to undefined when it caught something, and it has already
         * reported it. Closing on that is what stops a failed fetch leaving a drawer
         * showing its loading skeleton forever, behind the dialog explaining why.
         */
        if (found) setEvidence(found);
        else setInspecting(null);
      })();
    },
    [alert],
  );

  if (loading && !data) {
    return (
      <div className="space-y-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="skeleton h-16 bg-line/25" />
        ))}
        <span role="status" className="sr-only">
          Loading attendance…
        </span>
      </div>
    );
  }
  // Only the first load has nothing to fall back on. A later failure keeps the table and
  // the filters on screen — the filters are how the owner recovers — and is reported
  // above them instead (see the note inside the page).
  if (error && !data) return <ErrorNote message={error} onRetry={reload} retrying={loading} />;
  if (!data) return null;

  /**
   * TODAY IS THE DEFAULT, and it is read back from the response rather than assumed.
   *
   * The server's unfiltered default is this same single day, so the control and the
   * table agree without a second request — the page cannot pick the date itself,
   * because "today" is the COMPANY'S local date and this browser may be in another
   * zone entirely.
   *
   * It also keeps the control honest while a filtered request is in flight: the mode
   * stays on whatever was asked for, so the filter never looks ignored, even though
   * the rows underneath are still the previous period's until the new ones land.
   */
  const shown = period ?? periodOf(data.period.from, data.period.to);

  /*
   * BUILT ONCE, PLACED TWICE — see the note at the second placement for why. The menu
   * holds its own open/closed state, so each placement is its own instance; what is
   * shared is the label and the two formats, which is exactly the part that must not
   * drift between the desktop row and the phone.
   *
   * "RECORDS", NOT "DAYS", once more than one person is in the table. A row here is one
   * PERSON'S day, so five staff on a single date is five rows and the word was "days" —
   * a button offering five days of a range one day wide. Filtered to one person every
   * row IS a day of theirs, which is why the word is derived from the data rather than
   * picked once.
   *
   * The button NAMES ITS COUNT, so what the file will contain is legible before it lands
   * rather than after — and it is the only thing that shows the fields beside it have
   * narrowed the table. Disabled at zero: an export of nothing is a file with a header
   * row, which looks like a broken download rather than an empty filter.
   */
  const download = (
    <DownloadMenu
      label={`Download ${rows.length} ${downloadUnit}`}
      disabled={rows.length === 0}
      options={[
        {
          key: "excel",
          label: "Excel (CSV)",
          hint: "Opens in Excel or Sheets. Sort it, total it, paste it.",
          onSelect: downloadCsvFile,
        },
        {
          key: "pdf",
          label: "PDF",
          hint: "A sheet to file or hand over, with your letterhead.",
          onSelect: downloadPdf,
        },
      ]}
    />
  );

  return (
    /*
     * `print:hidden` on the whole screen, with the document as its SIBLING below.
     *
     * The console chrome already opts out of print — the header, the rail, the tab bar
     * each carry it — but the page's own body did not, so a download printed the filters,
     * the cards, the Correct buttons and the browser's URL footer, and the document
     * behind all of that. Which is how the salary screens have always done it; this one
     * simply never got the wrapper.
     */
    <div className="space-y-6 print:hidden">
      {/* A refetch that failed, above a table that is still here — see ErrorNote. */}
      {error && <ErrorNote message={error} onRetry={reload} retrying={loading} />}
      {/*
        NO HEADING AND NO LEAD LINE. The page used to open with its own name and a
        sentence giving the span and the correction window; the filters are the first
        thing now, and the span they show is printed on each of them. The correction
        window is still stated where it matters — on the Correct drawer, when a day is
        too old to change.

        THE FILTERS FOLD AWAY ON A PHONE, and the measurement is the argument.
        
        THE FILTERS FOLD AWAY ON A PHONE, and the measurement is the argument.
        
        Stacked, this screen put 650px of controls above the first attendance row — the
        period dropdown, two date fields, an employee picker, a download button, seven day
        chips over three lines and a group-by. The chips are a dropdown now, which took
        most of that back — but not all of it. On a 740px viewport that is every pixel of
        the first screen and then some: an owner opening Attendance on their phone saw no
        attendance. The table is the page; the controls are how you change it.
        
        HIDDEN, NOT REMOVED, and what is hidden is stated on the button. It prints the
        period in words, so the span on screen is never a mystery while the controls are
        folded, and the count beside "Filters" reports every narrowing filter in force. A
        person who set none sees the period alone; a person who did cannot lose track of
        it.
        
        `lg:hidden` and the panel's `lg:block`: the desktop console has the room and is
        left exactly as it was, so this costs nothing at the width it was designed for.
      */}
      {/*
        THE BUTTON AND THE PANEL ARE ONE CHILD OF THE STACK. Left as two, the stack put
        its 24px gap between them on a desktop where the button is not even shown, and
        the first field sat a band lower than the shell's own padding (10px, set in
        AppShell) intends.
      */}
      <div>
        <button
          type="button"
          onClick={() => setFiltersOpen((was) => !was)}
          aria-expanded={filtersOpen}
          aria-controls="attendance-filters"
          className="btn btn-secondary w-full justify-between lg:hidden"
        >
          <span>
            Filters
            {activeFilters > 0 && (
              <span className="ml-2 rounded-pill bg-brand-wash px-2 py-0.5 text-label text-brand-ink">
                {activeFilters}
              </span>
            )}
          </span>
          <span className="flex min-w-0 items-center gap-2">
            {/* One day is named; a span is two dates. The same words the fields show. */}
            <span className="tnum truncate text-label text-ink3">
              {shown.from === shown.to
                ? formatDate(shown.from)
                : `${formatDate(shown.from)} to ${formatDate(shown.to)}`}
            </span>
            <span aria-hidden="true" className="text-[10px]">
              {filtersOpen ? "▴" : "▾"}
            </span>
          </span>
        </button>

        {/*
          One panel, one toggle. `hidden lg:block` rather than unmounting: the controls
          inside hold no filter state of their own, but re-mounting the employee picker and
          seven checkboxes on every open is work a phone does not need to do, and it would
          move focus.
        */}
        <div
          id="attendance-filters"
          className={`${filtersOpen ? "mt-6 space-y-4" : "hidden"} lg:mt-0 lg:block lg:space-y-4`}
        >
          {/* No "jump to today" button beside this: choosing Day opens on today, so that
              already IS it, and two controls doing one thing is how they end up
              disagreeing. */}
          <PeriodFilter
            period={shown}
            onChange={setPeriod}
            today={data.today}
            /*
             * EVERY OTHER CONTROL RIDES IN THE PERIOD ROW'S `actions` SLOT, not beside it.
             * They are all one field tall now, and two flex-wrap rows wrap independently —
             * a sibling row would start a new line however much room the first one had
             * left, while in one row they fill it and wrap together only when they must.
             *
             * The order is the order of the questions: when, who, which kinds of day,
             * which also ran long, and last how to arrange what is left. Overtime stays a
             * field of its own beside Day — see its note for why it is not one of Day's
             * rows.
             */
            actions={
              <>
                <EmployeeFilter
                  employees={roster.data?.employees ?? []}
                  selected={employeeIds}
                  onChange={setEmployeeIds}
                  loading={roster.loading && !roster.data}
                />
                <StatusFilter selected={statuses} onChange={setStatuses} counts={counts} />
                <OvertimeFilter
                  active={overtimeOnly}
                  onChange={setOvertimeOnly}
                  count={overtimeCount}
                />
                <GroupByFilter value={groupBy} onChange={setGroupBy} />
                {/*
                 * THE DOWNLOAD CLOSES THE ROW, against the right edge, from `lg` up.
                 *
                 * It left this row once, when the row was a pill, two date boxes and a run
                 * of chips — a file button in the middle of that sat between "To" and the
                 * day chips on a phone, four scrolls from the table it exports. The row is a
                 * single line of like fields now, and the one control that produces a file
                 * belongs at its end: `lg:ml-auto` puts it there, and when the row has to
                 * wrap it closes the last line rather than the first.
                 */}
                <div className="hidden lg:block lg:ml-auto">{download}</div>
              </>
            }
          />
        </div>
      </div>

      {/*
        BELOW `lg` THE DOWNLOAD STAYS OUT OF THE PANEL. The filters fold away on a phone,
        and a download that folded with them would be the one control that vanishes from
        a screen whose table is still there. So the same menu renders here, `lg:hidden`,
        as the last thing before the rows — and exactly one of its two placements is
        ever on screen.
      */}
      <div className="lg:hidden">{download}</div>

      {/*
        ABOVE THE TABLE, AND ONLY WHEN THERE IS SOMETHING IN IT.

        These rows are not a filtered view of attendance — they are work waiting on a
        person, and work belongs at the top of the screen. It renders nothing at all on a
        day when nobody forgot anything, which is most days.

        FED FROM `data.rows` RATHER THAN `rows`, deliberately: `rows` is what the day
        chips and the employee picker have narrowed to, and a queue that empties because
        somebody ticked "Present" is a queue that hides the exact days it exists to
        surface.
      */}
      <ReviewQueue
        rows={data.rows}
        timezone={data.timezone}
        onDone={reload}
      />

      <AttendanceTable
        rows={rows}
        groups={groups}
        formatTime={(iso) => formatTime(iso, data.timezone)}
        onCorrect={setCorrecting}
        onInspect={inspect}
        onReason={setExplaining}
        /*
         * "Nothing matches" and "nothing happened" are different answers, and only one
         * of them is fixed by changing a filter. Saying the period is empty while a
         * status chip is quietly excluding every row is how somebody concludes their
         * staff did not come in.
         */
        emptyMessage={
          byEmployee.length > 0 || data.rows.length > 0
            ? "No days match these filters. Clear one to see more."
            : shown.from === shown.to
              ? shown.from === data.today
                ? "Nobody has been recorded yet today."
                : `Nothing was recorded on ${formatDate(shown.from)}.`
              : `Nothing was recorded between ${formatDate(shown.from)} and ${formatDate(shown.to)}.`
        }
      />

      <EyeDialog
        evidence={evidence}
        loading={inspecting !== null && evidence === null}
        onClose={() => {
          inspectToken.current += 1;
          setInspecting(null);
          // Signed URLs expire in five minutes; holding them past the close would only
          // mean the next open showed broken images.
          setEvidence(null);
        }}
      />

      <CorrectDrawer
        /*
         * Keyed on the row so the drawer REMOUNTS per day. Its reason lives in a
         * `useState`, and without this the second correction of a session opens holding
         * the first one's sentence — one employee's excuse pre-filled against another,
         * on a form whose buttons make it permanent.
         */
        key={correcting?.id ?? "none"}
        row={correcting}
        onClose={() => setCorrecting(null)}
        onSaved={() => {
          setCorrecting(null);
          reload();
        }}
      />

      <ReasonDrawer
        row={explaining}
        onClose={() => setExplaining(null)}
        onSaved={() => {
          setExplaining(null);
          reload();
        }}
      />

      {/* Portalled to the body, so the `print:hidden` above cannot switch it off.
          Mounted only while a download is in flight: window.print() needs it in the
          DOM, and a later Ctrl+P must not find it still there. */}
      {sheet && (
        <PrintSheet>
          <AttendanceDocument data={sheet} />
        </PrintSheet>
      )}
    </div>
  );
}

/**
 * Why a day looks the way it does.
 *
 * A SEPARATE DRAWER FROM THE CORRECTION, deliberately, even though both are a text box
 * and a Save. A correction changes what the record says happened and can only be made
 * on the day itself; this explains what the record already says and is most often
 * written weeks later, while payroll is being prepared. Folding them into one form
 * would put a check-in time field in front of somebody who came to type "half day —
 * dentist" against a Tuesday in March, and then refuse to save it.
 */
function ReasonDrawer({
  row,
  onClose,
  onSaved,
}: {
  row: AttendanceRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const key = row?.id ?? "";
  const existing = row?.reason?.text ?? "";

  /*
   * The box opens holding the day's CURRENT reason, so editing one is editing rather
   * than retyping. Without this it opens on whatever was last typed into it — which,
   * on a screen where an owner works down a column of absences, is the previous
   * employee's explanation pre-filled against this one.
   */
  useEffect(() => {
    setText(existing);
  }, [existing, key]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!row) return;
    setSaving(true);
    await alert.run(async () => {
      await authedFetch(`/owner/attendance/${row.id}/reason`, {
        method: "PUT",
        body: { reason: text },
      });
      onSaved();
    });
    setSaving(false);
  };

  const clear = async () => {
    if (!row) return;
    setSaving(true);
    await alert.run(async () => {
      await authedFetch(`/owner/attendance/${row.id}/reason`, { method: "DELETE" });
      onSaved();
    });
    setSaving(false);
  };

  return (
    <Drawer
      open={row !== null}
      onClose={onClose}
      title={row ? `Reason — ${row.name}` : ""}
      footer={
        <div className="flex gap-2">
          {/*
           * Removing is offered only where there is something to remove, and it is a
           * secondary control rather than a danger one: this is a sentence, not a
           * record of a decision, and treating a typo like a deletion of evidence
           * teaches people to ignore the warning that matters.
           */}
          {existing ? (
            <Button
              variant="secondary"
              className="flex-1"
              onClick={() => void clear()}
              disabled={saving}
              disabledReason="Saving…"
            >
              Remove
            </Button>
          ) : (
            <Button variant="secondary" className="flex-1" onClick={onClose}>
              Cancel
            </Button>
          )}
          <Button
            type="submit"
            form={`reason-${key}`}
            className="flex-1"
            disabled={saving}
            disabledReason="Saving…"
          >
            {saving ? "Saving…" : "Save reason"}
          </Button>
        </div>
      }
    >
      {row && (
        <form
          id={`reason-${key}`}
          key={key}
          onSubmit={submit}
          className="space-y-4"
        >
          <p className="tnum text-body text-ink2">
            {formatDate(row.workDate)} · {weekdayName(row.workDate)} ·{" "}
            {/* The same words the chip beside the row uses — "Week off", "Half day" —
                not the database value with its underscore swapped for a space. */}
            {DAY_STATUS_LABEL[row.dayStatus as DayStatus] ?? row.dayStatus}
          </p>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              Reason
            </span>
            {/* A textarea, not an input: half of these are a sentence rather than two
                words, and a single-line box scrolls the beginning out of sight exactly
                when somebody is re-reading what they wrote. */}
            <textarea
              required
              minLength={3}
              maxLength={500}
              rows={4}
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Why was this day a half day, an absence or a leave?"
              className={CONTROL_AREA}
            />
            <span className="mt-1 block text-label text-ink3">
              Visible to the employee, and printed on the payroll register beside this
              day. Any day can be explained, not just today.
            </span>
          </label>

          {row.reason && (
            <p className="text-label text-ink3">
              Last written by {row.reason.by}.
            </p>
          )}
        </form>
      )}
    </Drawer>
  );
}

/**
 * What a day can be corrected TO, in the colour each status wears everywhere else in the
 * console: the button and the chip it produces are the same statement.
 *
 * LEAVE IS TWO BUTTONS, NOT ONE WITH A PICKER. "Leave" alone is a day payroll cannot
 * price — only paid leave earns a day — so the question would have to be asked anyway,
 * and asking it as a second step means the first press of Leave does nothing visible.
 */
const CORRECTIONS = [
  {
    key: "present",
    label: "Present",
    variant: "success",
    body: { status: "present" },
    words: "present",
  },
  {
    key: "half_day",
    label: "Half day",
    variant: "warn",
    body: { status: "half_day" },
    words: "a half day",
  },
  {
    key: "absent",
    label: "Absent",
    // The danger red — an absence is a day's pay, and the button should look like it.
    variant: "leave",
    body: { status: "absent" },
    words: "absent",
  },
  {
    key: "leave_paid",
    label: "Paid leave",
    variant: "secondary",
    body: { status: "leave", leaveType: "paid" },
    words: "paid leave",
  },
  {
    key: "leave_unpaid",
    label: "Unpaid leave",
    variant: "secondary",
    body: { status: "leave", leaveType: "unpaid" },
    words: "unpaid leave",
  },
] as const;

type Correction = (typeof CORRECTIONS)[number];

/**
 * Is this button what the day ALREADY says?
 *
 * Read off the row, never assumed — the same comparison the server makes before it will
 * accept a correction. Leave matches on its KIND as well: a paid-leave day can still be
 * corrected to unpaid, because that is a day's pay and not the same thing at all. A leave
 * day whose kind is unknown (or 'sick') matches neither, so both stay on.
 */
function isCurrent(row: AttendanceRow, choice: Correction): boolean {
  if (row.dayStatus !== choice.body.status) return false;
  return "leaveType" in choice.body ? row.leaveType === choice.body.leaveType : true;
}

/**
 * Correcting what a day COUNTS as — a reason, and one button per answer.
 *
 * IT USED TO BE A CHECK-IN TIME FIELD. To forgive a half day an owner had to type an
 * arrival that never happened — 09:00 for somebody who walked in at 13:50 from a
 * client's site — so the record ended up wrong about WHEN in order to be right about
 * WHETHER. This asks for the conclusion and leaves the times exactly as the phone
 * recorded them.
 *
 * THE BUTTONS ARE THE SUBMIT, each one its own answer, rather than a picker and a Save.
 * One press is safe here for two reasons: the reason is required first, so nothing can
 * be sent by a stray tap on an empty form; and a wrong answer is no longer permanent —
 * the day can be corrected again, and the row will say it was.
 */
function CorrectDrawer({
  row,
  onClose,
  onSaved,
}: {
  row: AttendanceRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const current = row ? CORRECTIONS.find((choice) => isCurrent(row, choice)) : undefined;

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!row) return;

    /*
     * WHICH BUTTON WAS PRESSED, from the submit event itself. Each one is a real submit
     * button, so the browser has already refused an empty reason before this runs — the
     * same required-field message every other form in the console shows.
     */
    const pressed = (event.nativeEvent as SubmitEvent).submitter;
    const choice = CORRECTIONS.find(
      (candidate) => candidate.key === (pressed as HTMLButtonElement | null)?.value,
    );
    if (!choice) return;

    setSaving(true);
    /*
     * A refusal here is worth showing as the server worded it: "already recorded as
     * present", or the correction window having closed — the last of which comes from
     * the DATABASE (edit_recent_only), not from anything this form checks.
     */
    await alert.run(async () => {
      await authedFetch(`/owner/attendance/${row.id}/status`, {
        method: "POST",
        body: { ...choice.body, reason },
      });
      onSaved();
      alert.show({
        tone: "success",
        title: "Correction saved",
        message: `${row.name} is now recorded as ${choice.words} for ${formatDate(row.workDate)}.`,
      });
    });
    setSaving(false);
  };

  /** One answer. Off while saving, and off for good when it is what the day already says. */
  const answer = (choice: Correction) => {
    const same = row !== null && isCurrent(row, choice);
    return (
      <Button
        key={choice.key}
        type="submit"
        name="status"
        value={choice.key}
        variant={choice.variant}
        block
        disabled={saving || same}
        disabledReason={
          same ? `This day is already recorded as ${choice.words}.` : "Saving…"
        }
      >
        {choice.label}
      </Button>
    );
  };

  return (
    <Drawer
      open={row !== null}
      onClose={onClose}
      title={row ? `Correct ${row.name}` : ""}
      footer={
        <Button variant="secondary" block onClick={onClose}>
          Cancel
        </Button>
      }
    >
      {row && (
        <form onSubmit={submit} className="space-y-4">
          <p className="tnum text-body text-ink2">
            {formatDate(row.workDate)} · {weekdayName(row.workDate)}
          </p>

          {/*
            READ FIRST, STATED FIRST. Everything below is a change away from this line,
            and it is drawn as the chip the table draws so the owner can check it against
            the row they pressed Correct on.
          */}
          <p className="flex flex-wrap items-center gap-2 text-label text-ink3">
            <span>Recorded as</span>
            {row.dayStatus in DAY_STATUS_LABEL ? (
              <StatusChip status={row.dayStatus as DayStatus} />
            ) : (
              <span>{row.dayStatus}</span>
            )}
            {row.dayStatus === "leave" && row.leaveType && (
              <span>({row.leaveType})</span>
            )}
          </p>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              Reason
            </span>
            {/* A textarea, as the day's own reason is: half of these are a sentence
                rather than two words. It also means Enter starts a new line instead of
                submitting the form through whichever button happens to come first. */}
            <textarea
              required
              minLength={3}
              maxLength={500}
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Why is this day being corrected?"
              className={CONTROL_AREA}
            />
            <span className="mt-1 block text-label text-ink3">
              Required, permanent, and visible to the employee.
            </span>
          </label>

          <fieldset className="space-y-2">
            <legend className="mb-1 text-label font-medium text-ink2">
              Correct this day to
            </legend>
            <div className="grid grid-cols-3 gap-2">
              {CORRECTIONS.slice(0, 3).map(answer)}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {CORRECTIONS.slice(3).map(answer)}
            </div>
          </fieldset>

          {/* §9 — a button that is off always says why, in words and not only on hover. */}
          {current && (
            <p className="text-label text-ink3">
              &ldquo;{current.label}&rdquo; is switched off because that is what this
              day already says.
            </p>
          )}

          <p className="text-label text-ink3">
            The check-in and check-out times stay exactly as recorded. Only what the
            day counts as changes.
          </p>
        </form>
      )}
    </Drawer>
  );
}


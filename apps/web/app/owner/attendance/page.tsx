"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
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
import { Button, DAY_STATUS_LABEL } from "../../../components/ui/primitives";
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
import {
  formatDate,
  instantFromLocalTime,
  timeInZone,
  weekdayName,
} from "../../../lib/dates";

/**
 * §8.5 — the attendance table.
 *
 * Today's rows are correctable; older ones are not. The `editable` flag from the API
 * only decides whether the control is SHOWN — the edit_today_only RLS policy is what
 * actually refuses, so hiding the button is convenience rather than the control.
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
    (employeeIds.size > 0 ? 1 : 0) + (statuses.size > 0 ? 1 : 0);

  const [editing, setEditing] = useState<AttendanceRow | null>(null);
  /** Which day's reason is being written. Separate from `editing` — see ReasonDrawer. */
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

  const inspect = useCallback(
    (row: AttendanceRow) => {
      setInspecting(row);
      setEvidence(null);
      void (async () => {
        const found = await alert.run(() =>
          authedFetch<DayEvidence>(`/owner/attendance/${row.id}/evidence`),
        );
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
  if (error)
    return (
      <p role="alert" className="text-body text-leave">
        {error}
      </p>
    );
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
  const shown = period ?? periodOf(data.period.from, data.period.to, data.today);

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
      <header>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
          Attendance
        </h1>
        <p className="mt-1 text-body text-ink2">
          {/* One day is named, not described as a range — "04-08-2026 to 04-08-2026"
              is the kind of thing only a program would say. */}
          <span className="tnum">
            {data.period.from === data.period.to
              ? `${formatDate(data.period.from)}, ${weekdayName(data.period.from)}`
              : `${formatDate(data.period.from)} to ${formatDate(data.period.to)}`}
          </span>
          . Only today can be corrected — earlier days are permanent.
        </p>
      </header>

      {/*
        THE FILTERS FOLD AWAY ON A PHONE, and the measurement is the argument.
        
        Stacked, this screen put 650px of controls above the first attendance row — the
        period segments, two date fields, an employee picker, a download button, seven day
        chips over three lines and a group-by. On a 740px viewport that is every pixel of
        the first screen and then some: an owner opening Attendance on their phone saw no
        attendance. The table is the page; the controls are how you change it.
        
        HIDDEN, NOT REMOVED, and the difference is stated on the button. The header above
        already prints the period in words, so the one thing folding away could conceal is
        a narrowing filter — which is exactly what the count beside "Filters" reports. A
        person who did not set one sees a plain button; a person who did cannot lose track
        of it.
        
        `lg:hidden` and the panel's `lg:block`: the desktop console has the room and is
        left exactly as it was, so this costs nothing at the width it was designed for.
      */}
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
        <span aria-hidden="true" className="text-[10px]">
          {filtersOpen ? "▴" : "▾"}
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
        className={`${filtersOpen ? "space-y-4" : "hidden"} lg:block lg:space-y-4`}
      >
        {/* No "jump to today" button beside this: the Today segment already IS that,
            and two controls doing one thing is how they end up disagreeing. */}
        <PeriodFilter
          period={shown}
          onChange={setPeriod}
          today={data.today}
          /*
           * The employee dropdown rides in the period row's `actions` slot rather than
           * beside it. Both are "which rows", both are one line tall, and two flex-wrap
           * rows wrap independently — a sibling would drop to its own line the moment the
           * console narrowed, while these stay in one row and wrap together.
           */
          actions={
            <EmployeeFilter
              employees={roster.data?.employees ?? []}
              selected={employeeIds}
              onChange={setEmployeeIds}
              loading={roster.loading && !roster.data}
            />
          }
        />

        {/* Two rows of controls, and the split is meaningful: the first says WHICH days,
            the second says how to arrange them. */}
        <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
          <StatusFilter selected={statuses} onChange={setStatuses} counts={counts} />
          {/* Beside the day chips and narrowing WITH them — see the note in the component
              for why overtime is not one of them. */}
          <OvertimeFilter active={overtimeOnly} onChange={setOvertimeOnly} count={overtimeCount} />
          <GroupByFilter value={groupBy} onChange={setGroupBy} />
        </div>
      </div>

      {/*
        THE DOWNLOAD LEFT THE FILTER ROW, at every width.
        
        It used to ride in the period row's `actions` slot beside the employee picker,
        which put the one control that produces a FILE in the middle of the controls that
        decide what goes in it — and on a phone that meant it sat between "To" and the day
        chips, four scrolls from the table it exports. Here it is the last thing before
        the rows, which is both where it belongs and where it survives the panel above
        being collapsed.
        
        `ml-auto` from `lg` up keeps it against the right edge, where it was.
      */}
      <div className="flex lg:justify-end">
        <DownloadMenu
          /*
           * "RECORDS", NOT "DAYS", once more than one person is in the table. A row here
           * is one PERSON'S day, so five staff on a single date is five rows and the word
           * was "days" — a button offering five days of a range one day wide. Filtered to
           * one person every row IS a day of theirs, which is why the word is derived
           * from the data rather than picked once.
           *
           * The button NAMES ITS COUNT, so what the file will contain is legible before
           * it lands rather than after — and it is the only thing that shows the chips
           * above narrowed it. Disabled at zero: an export of nothing is a file with a
           * header row, which looks like a broken download rather than an empty filter.
           */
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
      </div>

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
        onCorrect={setEditing}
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
                : `Nothing was recorded on ${shown.from}.`
              : `Nothing was recorded between ${shown.from} and ${shown.to}.`
        }
      />

      <EyeDialog
        evidence={evidence}
        loading={inspecting !== null && evidence === null}
        onClose={() => {
          setInspecting(null);
          // Signed URLs expire in five minutes; holding them past the close would only
          // mean the next open showed broken images.
          setEvidence(null);
        }}
      />

      <EditDrawer
        /*
         * Keyed on the row so the drawer REMOUNTS per correction. Its check-in field is
         * seeded from the row it opens on, and a `useState` initialiser runs once per
         * mount — without this the second correction of a session opens holding the
         * first one's time, which is the worst possible default for this particular
         * form.
         */
        key={editing?.id ?? "none"}
        row={editing}
        // The row's times are instants; the field and the fix are wall-clock in the
        // company's zone. Nothing here may fall back to the browser's.
        timezone={data?.timezone ?? "UTC"}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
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
            {row.dayStatus.replace("_", " ")}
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
              className="w-full border border-line bg-raised px-3 py-2 text-body text-ink"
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

function EditDrawer({
  row,
  timezone,
  onClose,
  onSaved,
}: {
  row: AttendanceRow | null;
  /** The company's zone. The field is wall-clock in it, and so is what gets sent. */
  timezone: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  /**
   * Seeded from the row, so the box opens showing the time it is about to change.
   *
   * It opened EMPTY, which meant an owner shaving two minutes off a check-in had to
   * read the value off the row behind the drawer and retype it — for a field where the
   * correct answer is almost always "what is there now, slightly different".
   *
   * The initialiser runs once per mount, which is why the caller keys this component on
   * the row id. Correct here and nowhere else: keying the inner <form> (which is what
   * the code did) remounts the DOM but not the state that feeds it.
   */
  const [firstIn, setFirstIn] = useState(() =>
    row ? timeInZone(row.firstIn, timezone) : "",
  );
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const key = row?.id ?? "";

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!row) return;
    setSaving(true);
    /*
     * The refusal here comes from the DATABASE, not the form: `edit_today_only` means
     * a correction to any day but today matches no rows. That is the message worth
     * showing, so it is passed through rather than replaced.
     */
    await alert.run(async () => {
      const result = await authedFetch<{ dayStatus: string | null }>(
        `/owner/attendance/${row.id}`,
        {
          method: "PATCH",
          body: {
            /*
             * THE DAY COMES FROM THE ROW, the time from the field.
             *
             * `new Date(firstIn)` used to do this off a datetime-local value, which
             * parses in the BROWSER'S zone — so an owner travelling, or a laptop set to
             * the wrong region, silently moved every punch they corrected by the offset
             * between their device and the office. The row's own work_date and the
             * company's zone are the only two facts that should decide this instant,
             * and neither of them is on the device.
             */
            firstIn: instantFromLocalTime(row.workDate, firstIn, timezone),
            reason,
          },
        },
      );
      onSaved();

      /*
       * SAY WHAT THE CORRECTION DID TO THE DAY, not just that it saved.
       *
       * Moving a check-in re-runs the company's rules over the day, so the same edit
       * can leave the standing alone or turn a half day into a present one — and that
       * second outcome is the reason most corrections are made at all. The owner should
       * not have to find the row again and read its chip to learn whether the thing
       * they were trying to fix is fixed.
       */
      const status = result.dayStatus;
      alert.show({
        tone: "success",
        title: "Correction saved",
        message:
          status && status in DAY_STATUS_LABEL
            ? `${row.name} is now recorded as ${DAY_STATUS_LABEL[
                status as DayStatus
              ].toLowerCase()} for this day.`
            : "The times have been corrected.",
      });
    });
    setSaving(false);
  };

  return (
    <Drawer
      open={row !== null}
      onClose={onClose}
      title={row ? `Correct ${row.name}` : ""}
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={`correct-${key}`}
            className="flex-1"
            disabled={saving}
            disabledReason="Saving…"
          >
            {saving ? "Saving…" : "Save correction"}
          </Button>
        </div>
      }
    >
      {row && (
        <form
          id={`correct-${key}`}
          key={key}
          onSubmit={submit}
          className="space-y-4"
        >
          <p className="tnum text-body text-ink2">
            {formatDate(row.workDate)} · {weekdayName(row.workDate)}
          </p>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              Check-in time
            </span>
            {/*
              TIME ONLY, and pre-filled with what the row currently says.

              It was a `datetime-local`, empty. Two problems, and the empty one was the
              smaller: an owner correcting 12:16 to 12:14 had to retype the whole
              date-and-time from scratch, having just read the value they were about to
              re-enter off the row behind the drawer.

              The date being editable at all was the real fault. Nothing good is on the
              other side of it — moving a punch to another day is not a correction, and
              `edit_today_only` refuses it anyway, so the only thing the date control
              could produce was a 403 explaining that the thing it just let you do is not
              allowed. The day comes from the row now and cannot be typed.
            */}
            <input
              type="time"
              required
              value={firstIn}
              onChange={(event) => setFirstIn(event.target.value)}
              className="h-11 w-full border border-line bg-raised px-3 text-body text-ink"
            />
            <span className="mt-1 block text-label text-ink3">
              On {formatDate(row.workDate)}. Only the time can be changed.
            </span>
          </label>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              Reason
            </span>
            <input
              required
              minLength={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Why is this being corrected?"
              className="h-11 w-full border border-line bg-raised px-3 text-body text-ink"
            />
            <span className="mt-1 block text-label text-ink3">
              Required, permanent, and visible to the employee.
            </span>
          </label>
        </form>
      )}
    </Drawer>
  );
}

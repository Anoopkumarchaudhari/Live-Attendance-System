"use client";

import { formatDate, formatWorkedHours, weekdayShort } from "../../lib/dates";
import type { ExportableAttendanceRow } from "../../lib/attendanceCsv";
import { rowUnit, type AttendanceGroup } from "../../lib/attendanceGroups";

/**
 * The filtered attendance, as a document somebody can file or hand over.
 *
 * THE SECOND HALF OF THE DOWNLOAD, beside the CSV. They are not alternatives with a
 * winner: a spreadsheet is for arithmetic — sort it, total it, paste it into payroll —
 * and a sheet of paper is for the conversation where somebody disputes a day. Offering
 * one and calling it "download" is what makes people screenshot the table instead.
 *
 * PRINTED, NOT GENERATED, on the same grounds as the payslip and the payroll register:
 * the browser's own "Save as PDF" is the download path, so there is no PDF library in
 * the bundle and no server-side renderer to keep in step with this markup.
 *
 * IT SHOWS WHAT THE FILTER SHOWED. The rows arrive already narrowed, and the header
 * states the narrowing in words — a sheet listing four absences must say on its face
 * that it is four absences and not four days of work, or it is a document that lies by
 * omission the moment it leaves the screen it came from.
 */

export interface AttendanceDocumentData {
  company: { name: string; companyCode: string; logoUrl: string | null };
  period: { from: string; to: string };
  rows: readonly ExportableAttendanceRow[];
  /** Set on the owner's export when people were picked — a name, a few names, or a
      count; null for the whole roster. */
  employeeName: string | null;
  /** How many people that line names, so it can read "Employees" when it is several. */
  employeeCount?: number;
  /** The status keys that were ticked, raw. Empty means nothing was narrowed. */
  statuses: readonly string[];
  timezone: string;
  formatTime: (iso: string | null) => string;
  /** True on the owner's copy, which spans people and needs the name column. */
  withEmployee: boolean;
  /**
   * The grouping the screen was showing, or null.
   *
   * A grouped table printed as a flat list is worse than an ungrouped one: the ORDER
   * still carries the grouping, so the reader sees runs of the same name with no
   * explanation, and no totals to tell them where one ends.
   */
  groups?: AttendanceGroup<ExportableAttendanceRow>[] | null;
}

/**
 * The status palette for PAPER.
 *
 * Explicit hex, not the design tokens. Those are CSS variables that flip with the
 * viewer's theme, and this document is printed on white regardless — a sheet rendered
 * from the dark palette comes out as pale text on nothing. `ink` is the light-theme
 * solid token, which is the one already contrast-checked against a light background;
 * `wash` and `edge` are its tint and rule.
 *
 * THE LETTER IS NOT DECORATION. §4 says colour is never the only channel, and a printed
 * sheet is where that rule earns its keep twice over: about one man in twelve cannot
 * separate the green from the red, and any of these may reach a mono laser printer or a
 * browser configured to drop background graphics. The letter and the word survive all
 * three; the colour is the fast path for everyone else.
 */
interface StatusInk {
  label: string;
  letter: string;
  /** Text, and the letter badge. */
  ink: string;
  /** The chip's fill. */
  wash: string;
  /** The chip's border — the channel that survives "do not print backgrounds". */
  edge: string;
}

/** Exported so the contrast claim above is checked rather than asserted. */
export const STATUS_INK: Record<string, StatusInk> = {
  present: { label: "Present", letter: "P", ink: "#35765B", wash: "#E9F3EE", edge: "#459A76" },
  /*
   * #836823, not the --half token's #8A6E24. The token is contrast-checked against the
   * app's own surface; on this tint it lands at 4.44:1, which is under the bar by a
   * margin nobody would ever spot by eye. Darkened one step to 4.85:1.
   */
  half_day: { label: "Half day", letter: "H", ink: "#836823", wash: "#FAF5E6", edge: "#D9C487" },
  /*
   * RED ON PAPER TOO, and it has to be: this sheet is the copy an employee keeps and
   * the one an argument gets settled against. An absence printed in the same gold as a
   * half day, while the screen it was exported from shows red, is a document that
   * disagrees with the record it is a copy of.
   *
   * #A83226 on its own wash lands at 5.83:1, and the wash moves with it — the old
   * #F7F2E4 was a gold tint and would have left red ink on a yellow card.
   */
  absent: { label: "Absent", letter: "A", ink: "#A83226", wash: "#F9EDEC", edge: "#C4453A" },
  leave: { label: "Leave", letter: "L", ink: "#8F3F3B", wash: "#F8ECEB", edge: "#B2544F" },
  // Neither of these has a dark token: --weekoff and --holiday are mid-tones meant for
  // fills, and at 2.5:1 on white they are not text. Darkened here to clear 4.5:1.
  weekend: { label: "Week off", letter: "W", ink: "#4A5A66", wash: "#F1F4F6", edge: "#98A3AA" },
  holiday: { label: "Holiday", letter: "F", ink: "#574B85", wash: "#EFEDF7", edge: "#7C6FA8" },
};

/** An unknown status still renders, in plain ink rather than not at all. */
function inkFor(status: string): StatusInk {
  return (
    STATUS_INK[status] ?? {
      label: status,
      letter: "?",
      ink: "#101920",
      wash: "#F1F4F6",
      edge: "#c9d2d8",
    }
  );
}

function StatusChipPrint({ status }: { status: string }) {
  const tone = inkFor(status);
  return (
    /*
     * Inline styles, not Tailwind arbitrary values. The colours come out of a lookup, and
     * Tailwind only emits classes it can see as literal strings in the source — a
     * `text-[${tone.ink}]` would compile to nothing and print black.
     */
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap border px-1.5 py-0.5 text-[11px] font-semibold"
      style={{ color: tone.ink, backgroundColor: tone.wash, borderColor: tone.edge }}
    >
      <span aria-hidden="true">{tone.letter}</span>
      {tone.label}
    </span>
  );
}

function issuedToday(): string {
  return formatDate(new Date().toISOString());
}

export function AttendanceDocument({ data }: { data: AttendanceDocumentData }) {
  const { rows, formatTime, withEmployee } = data;

  const worked = rows.reduce((sum, row) => sum + row.workedMinutes, 0);
  /*
   * APPROVED MINUTES ONLY in the total, and every row's own figure still printed beside
   * it. A document that summed unapproved hours into a headline number would be quoting a
   * figure nobody has agreed to pay, on the sheet most likely to be handed to somebody as
   * though it were settled.
   */
  const overtime = rows.reduce(
    (sum, row) => sum + (row.overtimeApproved ? (row.overtimeMinutes ?? 0) : 0),
    0,
  );
  const anyOvertime = rows.some((row) => (row.overtimeMinutes ?? 0) > 0);

  /** See the count below: a row is a person's day, only "a day" on one person's sheet. */
  const countedUnit = rowUnit(rows);

  const counted = (status: string) => rows.filter((r) => r.dayStatus === status).length;

  /* One unlabelled section when nothing is grouped — the same shape the screen's table
     uses, so the printed layout cannot drift from the one it was printed from. */
  const sections: AttendanceGroup<ExportableAttendanceRow>[] = data.groups ?? [
    { key: "all", label: "", meta: "", rows: [...rows] },
  ];

  return (
    <div>
      {/*
       * `payslip` for the shared print scaffolding — full width, no clipping, colours
       * preserved — plus `attendance-sheet`, which is what lets the table BREAK across
       * pages. A month of a roster is longer than a sheet, and `.payslip table` says
       * never break; without the override the overflow is simply not printed. Same
       * problem the payroll register had, same shape of fix.
       */}
      <div className="attendance-sheet payslip bg-white p-10 text-[#101920]">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-[#101920] pb-4">
          <div className="flex items-start gap-3">
            {data.company.logoUrl && (
              <img
                src={data.company.logoUrl}
                alt=""
                className="h-12 w-auto max-w-[140px] shrink-0 object-contain"
              />
            )}
            <div>
              <h1 className="text-2xl font-bold uppercase tracking-wide">
                {data.company.name}
              </h1>
              <p className="mt-1 text-sm text-[#4a5a66]">
                Company code {data.company.companyCode}
              </p>
            </div>
          </div>
          <div className="text-right">
            <p className="text-lg font-semibold uppercase tracking-wide">
              Attendance
            </p>
            <p className="text-sm text-[#4a5a66]">
              {formatDate(data.period.from)} to {formatDate(data.period.to)}
            </p>
            <p className="text-sm text-[#4a5a66]">Issued {issuedToday()}</p>
          </div>
        </header>

        {/*
         * WHAT WAS FILTERED OUT, on the face of the document.
         *
         * A printed sheet outlives the screen that produced it. Somebody handed a page
         * of six rows has no way to know whether that was the month or one chip's worth
         * of it, and the difference is the difference between "you worked six days" and
         * "you were late six times".
         */}
        <section className="mt-5 flex flex-wrap items-baseline gap-x-6 gap-y-1 border-l-4 border-[#101920] bg-[#f1f4f6] px-3 py-2 text-sm">
          <span>
            {/*
             * "RECORDS" ONCE MORE THAN ONE PERSON IS ON THE SHEET.
             *
             * A row is one person's day. An owner's sheet covering the roster therefore
             * counted person-days and called them days — "71 days" across a three-week
             * range, a number matching neither the range nor anything printed below it.
             * On a sheet meant to outlive the screen, that is the figure somebody would
             * quote back later.
             *
             * One person's own sheet is unaffected: every row there IS a day of theirs,
             * which is why the word is derived here rather than fixed.
             */}
            <strong>{rows.length}</strong> {countedUnit}
          </span>
          <span>
            {/* hh:mm, matching the column below it and the screen this printed from. A
                document that totals differently from the table it came out of is one
                nobody can reconcile against anything. */}
            <strong>{formatWorkedHours(worked)}</strong> hours
          </span>
          {overtime > 0 && (
            <span>
              <strong>{formatWorkedHours(overtime)}</strong> overtime
            </span>
          )}
          {data.employeeName && (
            <span>
              {(data.employeeCount ?? 1) > 1 ? "Employees" : "Employee"}:{" "}
              <strong>{data.employeeName}</strong>
            </span>
          )}
          <span className="inline-flex flex-wrap items-center gap-1.5">
            Showing:{" "}
            {data.statuses.length > 0 ? (
              data.statuses.map((status) => (
                <StatusChipPrint key={status} status={status} />
              ))
            ) : (
              <strong>all days</strong>
            )}
          </span>
          <span className="text-[#4a5a66]">Times in {data.timezone}</span>
        </section>

        {/*
          The tally, in the same colours as the column below it, so the eye can go
          straight from "16 absent" to the rows that make it up. Only when nothing is
          filtered: with one chip ticked the counts are all zero but one, which is a row
          of noise restating the line above.
        */}
        {rows.length > 0 && data.statuses.length === 0 && (
          <section className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            {(["present", "half_day", "absent", "leave", "weekend", "holiday"] as const)
              .filter((status) => counted(status) > 0)
              .map((status) => (
                <span key={status} className="inline-flex items-center gap-1.5">
                  <StatusChipPrint status={status} />
                  <strong
                    className="text-sm"
                    style={{ color: inkFor(status).ink }}
                  >
                    {counted(status)}
                  </strong>
                </span>
              ))}
          </section>
        )}

        <div className="attendance-rows mt-5">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-y border-[#101920] text-left">
                <th className="py-2 pr-3 font-semibold">Date</th>
                {withEmployee && <th className="py-2 pr-3 font-semibold">Code</th>}
                {withEmployee && <th className="py-2 pr-3 font-semibold">Name</th>}
                <th className="py-2 pr-3 font-semibold">In</th>
                <th className="py-2 pr-3 font-semibold">Out</th>
                <th className="py-2 pr-3 text-right font-semibold">Hrs (h:m)</th>
                {/* Beside the hours it comes out of, and only on a document whose period
                    actually contains some — a column of dashes on every sheet is a column
                    that makes the one sheet that needs it harder to read. */}
                {anyOvertime && (
                  <th className="py-2 pr-3 text-right font-semibold">OT</th>
                )}
                <th className="py-2 pr-3 font-semibold">Day</th>
                <th className="py-2 font-semibold">Notes</th>
              </tr>
            </thead>
            {sections.map((section) => (
            <tbody key={section.key}>
              {section.label && (
                <tr>
                  <td colSpan={withEmployee ? 8 : 6} className="pt-4">
                    <span className="block border-b border-[#101920] pb-1 text-sm font-bold">
                      {section.label}
                      <span className="ml-2 font-normal text-[#4a5a66]">{section.meta}</span>
                    </span>
                  </td>
                </tr>
              )}
                {section.rows.map((row, index) => (
                  <tr
                    key={`${row.workDate}-${row.employeeCode ?? ""}-${index}`}
                    className="border-b border-[#c9d2d8] align-top"
                  >
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {formatDate(row.workDate)}
                      <span className="block text-[10px] text-[#4a5a66]">
                        {weekdayShort(row.workDate)}
                      </span>
                    </td>
                    {withEmployee && (
                      <td className="py-2 pr-3 font-mono text-xs">
                        {row.employeeCode ?? "—"}
                      </td>
                    )}
                    {withEmployee && <td className="py-2 pr-3">{row.name ?? "—"}</td>}
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {formatTime(row.firstIn) || "—"}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {formatTime(row.lastOut) || "—"}
                    </td>
                    <td className="py-2 pr-3 text-right">
                      {formatWorkedHours(row.workedMinutes)}
                    </td>
                    {anyOvertime && (
                      <td className="py-2 pr-3 text-right">
                        {row.overtimeMinutes ? (
                          <>
                            {formatWorkedHours(row.overtimeMinutes)}
                            {/*
                              A PRINTED SHEET IS THE ONE THAT GETS HANDED OVER, so an
                              unapproved figure has to say so on the paper itself. Without
                              the mark, hours nobody has agreed to and hours somebody has
                              are the same number in the same column, and the difference
                              only exists back inside the app.
                            */}
                            {row.overtimeApproved ? "" : " (unapproved)"}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                    )}
                    <td className="py-2 pr-3">
                      <StatusChipPrint status={row.dayStatus} />
                    </td>
                    {/*
                     * The corrections and the reasons, in the column that exists to make
                     * the sheet answerable. A printed row saying "half day" with nothing
                     * beside it is what starts the argument this document is meant to end.
                     */}
                    <td className="py-2 text-xs text-[#4a5a66]">
                      {row.edited && (
                        <span className="block">
                          Corrected by {row.edited.by ?? "employer"}
                          {row.edited.oldValue &&
                            row.edited.newValue &&
                            formatTime(row.edited.oldValue) !==
                              formatTime(row.edited.newValue) && (
                              <>
                                {" "}
                                ({formatTime(row.edited.oldValue)} →{" "}
                                {formatTime(row.edited.newValue)})
                              </>
                            )}
                          {row.edited.reason ? `: ${row.edited.reason}` : ""}
                        </span>
                      )}
                      {/*
                       * The chip one column to the left says what the day counts as,
                       * over times that may say otherwise. On paper there is no row to
                       * open and nobody to ask, so the sheet has to carry who decided
                       * that, what it was before, and why.
                       */}
                      {row.statusCorrection && (
                        <span className="block">
                          Status corrected by {row.statusCorrection.by ?? "employer"}
                          {row.statusCorrection.from &&
                            STATUS_INK[row.statusCorrection.from] &&
                            ` (was ${STATUS_INK[
                              row.statusCorrection.from
                            ]?.label.toLowerCase()})`}
                          {row.statusCorrection.reason
                            ? `: ${row.statusCorrection.reason}`
                            : ""}
                        </span>
                      )}
                      {row.reason && <span className="block">{row.reason.text}</span>}
                      {/*
                       * Attributed on the page, not merged with the line above it. This
                       * document gets handed to an accountant and filed; a claim the
                       * employee made and a finding the company recorded must still be
                       * distinguishable months later, on paper, with nobody around to ask.
                       */}
                      {row.lateReason && (
                        <span className="block">
                          Employee said: &ldquo;{row.lateReason.text}&rdquo;
                        </span>
                      )}
                      {!row.edited &&
                        !row.statusCorrection &&
                        !row.reason &&
                        !row.lateReason &&
                        "—"}
                    </td>
                  </tr>
                ))}
            </tbody>
            ))}
          </table>
        </div>

        {rows.length === 0 && (
          <p className="mt-6 text-sm text-[#4a5a66]">
            Nothing matched this period and filter.
          </p>
        )}

        <p className="mt-6 border-t border-[#c9d2d8] pt-3 text-[10px] text-[#4a5a66]">
          Generated from the attendance record on {issuedToday()}. Hours are counted
          between the first check-in and the last check-out of each day.
        </p>
      </div>
    </div>
  );
}

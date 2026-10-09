"use client";

import { CORRECTABLE_STATUSES, type DayStatus } from "@liveattendance/shared";
import { DAY_STATUS_LABEL, StatusChip } from "../ui/primitives";
import {
  formatDate,
  formatWorkedDuration,
  formatWorkedHours,
  weekdayName,
} from "../../lib/dates";
import { noPunchLine } from "../../lib/dayLine";
import type { AttendanceGroup } from "../../lib/attendanceGroups";

/**
 * DESIGN_PROMPT.md §4.4 — the attendance table.
 *
 * Two renderings of ONE row list: a real <table> from 768px up, and stacked cards
 * below it. Not a horizontally-scrolling table — an eight-column table on a 360px
 * screen means the reader scrolls right to see the check-out time and loses the name
 * off the left edge, which is exactly the column they needed to keep.
 *
 * Only one of the two is ever in the layout: `hidden` is display:none, so the hidden
 * copy leaves the accessibility tree entirely and nothing is announced twice.
 */

export interface AttendanceRow {
  id: string;
  /**
   * WHOSE day this is. Optional because the employee's own history has no use for it —
   * every row there is theirs — but the owner's table filters on it, and filtering on
   * `name` instead would quietly merge two people who share one.
   */
  userId?: string;
  employeeCode: string | null;
  name: string;
  department?: string | null;
  workDate: string;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  dayStatus: string;
  liveStatus?: string;
  editable?: boolean;
  /** Whether any punch that day left a photograph. Decides the eye's wording only. */
  hasPhoto?: boolean;
  /**
   * A punch outside the fence, or one the server could not check against a template.
   *
   * Surfaced as a mark on the row so an owner scanning a month can see which days are
   * worth opening. It is NOT an accusation and is never rendered as one — an offline
   * punch during a database outage sets it, and that is the system working.
   */
  needsReview?: boolean;
  /**
   * MINUTES WORKED BEYOND A FULL DAY, and whether anybody has agreed to them.
   *
   * Beside the status rather than folded into it: the day is still Present, and payroll
   * still counts days. Zero on any day nobody ended themselves — a shift the night sweep
   * had to close earns nothing however long the span looks, because its end was invented
   * rather than recorded.
   */
  overtimeMinutes?: number;
  overtimeApproved?: boolean;
  /**
   * Why this day is waiting on a person — 'no_checkout', 'off_site_checkout' or
   * 'overtime' — and null once it is not. The table shows only a mark; the queue above it
   * is where the words and the buttons are.
   */
  reviewReason?: string | null;
  resolved?: { by: string; at: string } | null;
  /** True when the night sweep ended a day nobody ended themselves. */
  autoClosed?: boolean;
  edited?: {
    by: string;
    at: string;
    reason: string;
    /** 'first_in' or 'last_out' — which of the two times was moved. */
    field?: string | null;
    /** ISO instants. `oldValue` is null when the time was set rather than changed. */
    oldValue?: string | null;
    newValue?: string | null;
  } | null;
  /**
   * WHICH KIND OF LEAVE, on a leave day — 'paid', 'unpaid' or 'sick' — and null on any
   * other. The Correct drawer needs it to know which leave button would change nothing.
   */
  leaveType?: string | null;
  /**
   * THE OWNER CORRECTED WHAT THIS DAY COUNTS AS, overruling the clock or a leave request.
   *
   * Beside `edited` rather than inside it: that one says a TIME moved, and this says the
   * times were left alone and the conclusion was changed. `from` is what the day said
   * the moment before, so the row can show what changed and not only what it became.
   */
  statusCorrection?: {
    /** 'present' | 'half_day' | 'absent' | 'leave'. */
    to: string;
    /** 'paid' | 'unpaid' when `to` is leave. */
    leaveType?: string | null;
    from: string;
    by: string | null;
    at: string;
    reason: string;
  } | null;
  /**
   * Why the day looks the way it does — the owner's account of a half day, an absence
   * or a leave, written whenever they get to it.
   *
   * NOT `edited.reason`, which justifies a CORRECTION to a punch time and can only be
   * written on the day itself. This explains the day rather than the change to it, and
   * it is what the payroll register prints beside each deduction.
   */
  reason?: { text: string; by: string; at: string } | null;
  /**
   * WHAT THE EMPLOYEE SAID, at the moment they checked in late.
   *
   * The third reason a row can carry, and the only one written by the person the row is
   * about. It is read-only here however the table is rendered: an employer who could
   * edit it would be able to put words in somebody's mouth, and the whole worth of a
   * sentence given at the door is that it is theirs. Disagreeing with it is what
   * `reason` above is for — beside it, signed, and clearly the company's.
   */
  lateReason?: { text: string; at: string } | null;
}

function isDayStatus(v: string): v is DayStatus {
  return [
    "present",
    "half_day",
    "absent",
    "leave",
    "weekend",
    "holiday",
  ].includes(v);
}

/**
 * The HRS column, as hours and minutes.
 *
 * It printed one decimal place — 8.7 — which is a number nobody works. The reader has
 * to divide by ten and multiply by six to find out it means 8:42, and the two people
 * this column exists for (somebody checking their own day, somebody checking a month of
 * everybody's) both think in minutes.
 */
function hours(minutes: number): string {
  return formatWorkedHours(minutes);
}

/**
 * WHAT THE CORRECTION ACTUALLY DID — "check-in 12:18 → 12:14".
 *
 * The row used to say only that somebody had corrected it and why. That names the
 * author of a change whose content is invisible: the new time is in the column, the old
 * one is nowhere, and the reader cannot tell a four-minute fix from a four-hour one. It
 * is the difference an owner is checking for when they open a corrected day at all, and
 * both halves have been on the wire the whole time.
 *
 * Renders nothing when the API did not send the pair — older rows corrected before the
 * columns were populated, rather than a case worth an em dash.
 */
function CorrectionChange({
  edited,
  formatTime,
}: {
  edited: NonNullable<AttendanceRow["edited"]>;
  formatTime: (iso: string | null) => string;
}) {
  if (!edited.newValue) return null;

  const what = edited.field === "last_out" ? "check-out" : "check-in";
  const from = edited.oldValue ? formatTime(edited.oldValue) : null;
  const to = formatTime(edited.newValue);

  /*
   * NOTHING TO SHOW WHEN THE CLOCK DID NOT MOVE.
   *
   * The drawer now opens pre-filled, so saving it unchanged — to record a reason, or
   * after thinking better of the edit — is an ordinary thing to do, and it produced
   * "check-in 12:11 PM → 12:11 PM". That is not a change, it is a sentence shaped like
   * one, and a reader scanning corrections has to stop and compare two identical times
   * to find that out.
   *
   * Compared as RENDERED, not as instants. The stored values differ — the original
   * punch carries seconds and the correction is to the minute — so `oldValue !==
   * newValue` is true for a pair that displays identically, which is the only
   * comparison that matters to somebody reading the row.
   */
  if (from === to) return null;

  return (
    <span className="block">
      {what}{" "}
      {/* No old value means the time was FILLED IN, not moved — somebody who never
          checked out being given a check-out. "— → 18:00" reads as a missing value;
          "set to 18:00" says what happened. */}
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
 * Why the correction was made — the owner's own words, on the row.
 *
 * IT WAS A TOOLTIP. `title` on the desktop cell and nothing else, so the reason an
 * owner is required to type, that is stamped permanently on the record and promised to
 * the employee, was visible only to somebody holding a mouse still over the right four
 * words. On a phone it was unreachable entirely.
 */
function CorrectionReason({ reason }: { reason: string | null | undefined }) {
  if (!reason) return null;
  return <span className="block italic">&ldquo;{reason}&rdquo;</span>;
}

/** "Leave (paid)" where the kind is known, the chip's own word everywhere else. */
function statusWords(status: string, leaveType?: string | null): string {
  const word = isDayStatus(status) ? DAY_STATUS_LABEL[status] : status;
  return status === "leave" && leaveType ? `${word} (${leaveType})` : word;
}

/**
 * "status corrected by Ravi · Absent → Present", and why.
 *
 * WHAT IT WAS is on the row because the chip no longer says it. A green Present beside a
 * 01:50 PM check-in is a contradiction to anybody who knows the cutoff, and this line is
 * the explanation: the clock said absent, a person said otherwise, and here is who.
 *
 * "STATUS corrected", not just "corrected" — the time correction above it already opens
 * with that word, and a row can carry both.
 */
function StatusCorrectionNote({
  correction,
  lead,
}: {
  correction: NonNullable<AttendanceRow["statusCorrection"]>;
  /** "status" in the table cell, "Status" where it starts a line of its own. */
  lead: string;
}) {
  return (
    <>
      {lead} corrected{correction.by ? ` by ${correction.by}` : ""}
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

/** The heading above a group of cards, on the phone layout. */
function GroupHeading({ label, meta }: { label: string; meta: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-line pb-1.5 pt-2">
      <h3 className="text-body font-semibold text-brand-ink">{label}</h3>
      <span className="text-label text-ink3">{meta}</span>
    </div>
  );
}

export function AttendanceTable({
  rows,
  groups,
  formatTime,
  onCorrect,
  onInspect,
  onReason,
  emptyMessage = "No attendance in this range.",
}: {
  rows: readonly AttendanceRow[];
  /**
   * The same rows, arranged. Null when nothing is grouped, which is the ordinary case
   * and renders one unlabelled section — so there is a single code path rather than a
   * grouped renderer and a flat one drifting apart.
   *
   * `rows` is still required alongside it: it decides emptiness and whether the Reason
   * column is drawn, and both of those are questions about the whole set.
   */
  groups?: AttendanceGroup<AttendanceRow>[] | null;
  /** Injected so the caller's company timezone decides the clock, never the browser. */
  formatTime: (iso: string | null) => string;
  /** Opens the status-correction drawer, on the rows that can be corrected. */
  onCorrect?: (row: AttendanceRow) => void;
  /** Opens the EyeDialog — the punch photo and where it was taken. */
  onInspect?: (row: AttendanceRow) => void;
  /**
   * Opens the reason editor. Optional, so the employee's own read-only history can
   * render this same table and simply show the text without a way to change it.
   */
  onReason?: (row: AttendanceRow) => void;
  emptyMessage?: string;
}) {
  if (rows.length === 0) {
    return (
      <div className="rounded-card border border-line/60 bg-surface p-8 text-center">
        <p className="text-body text-ink2">{emptyMessage}</p>
      </div>
    );
  }

  /*
   * The column earns its place or it is not drawn.
   *
   * The Live board renders this same table to answer "who is in right now" and passes
   * no editor — there, a Reason column would be a header over a column of dashes,
   * taking width from the times that ARE the question. It appears where reasons can be
   * written, and anywhere one already has been.
   *
   * `lateReason` counts too, and on the Live board it is the case that matters most:
   * that table is read at 09:40 while people are still arriving, which is the exact
   * moment "why is Anoop late" has an answer worth having on screen.
   */
  const showReason =
    Boolean(onReason) || rows.some((row) => row.reason || row.lateReason);

  /*
   * One unlabelled section when nothing is grouped. `label: ""` is what suppresses the
   * heading, so the ungrouped table renders exactly as it always did.
   */
  const sections: AttendanceGroup<AttendanceRow>[] = groups ?? [
    { key: "all", label: "", meta: "", rows: [...rows] },
  ];

  /*
   * Counted, not written down: Date, ID, Name, In, Out, Day, Hrs, then the optional
   * Reason, then Actions. A group heading spans the table, and a colSpan that has
   * drifted from the header row leaves a ragged edge nobody thinks to check.
   */
  const columnCount = showReason ? 10 : 9;

  return (
    <>
      {/* ── Desktop: a real table ── */}
      {/*
       * `overflow-x-auto`, WHERE IT USED TO BE `overflow-hidden`.
       *
       * Both keep the card's rounded corners off the header row, which is what the
       * hidden was there for. The difference is what happens to a table wider than the
       * card — nine columns at 768px, or any width with the browser's text scaled up.
       * Hidden CUT the last columns off, taking Correct and the eye with them and
       * leaving no way to reach them; auto scrolls them into view inside the card.
       *
       * It is also the other half of the root's `overflow-x: clip` (globals.css): the
       * page may refuse to scroll sideways only because the one thing that is genuinely
       * wide scrolls on its own.
       *
       * NO BAR IS DRAWN FOR IT, and that is deliberate rather than an oversight — see
       * the blanket rule in globals.css. A zero-width bar also takes no layout, which is
       * what stops this card doing what it did the first time it was made scrollable:
       * the horizontal bar ate 15px of an auto-height box, which overflowed it
       * vertically, which drew a second bar beside the page's own.
       */}
      <div className="hidden overflow-x-auto rounded-card border border-line/60 bg-surface md:block">
        <table className="w-full text-body">
          <thead className="bg-raised text-left text-label uppercase tracking-[0.04em] text-ink3">
            <tr>
              <th scope="col" className="px-4 py-3 font-medium">
                Date
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                ID
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Name
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                In
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Out
              </th>
              <th scope="col" className="px-4 py-3 font-medium">
                Day
              </th>
              {/* Right-aligned so the colons line up down the column — with .tnum and
                  zero-padded hours that makes 08:05 and 11:30 comparable at a glance. */}
              <th scope="col" className="px-4 py-3 text-right font-medium">
                {/* HH:MM in the heading, so nobody reads 08:30 as half past eight. */}
                Hrs (h:m)
              </th>
              {/* Beside the hours it is derived from, not at the far end of the row: the
                  two are read together or not at all.

                  SPELLED OUT rather than "OT". The abbreviation is obvious to whoever
                  built the screen and to nobody reading it for the first time, and this
                  column decides money. */}
              <th scope="col" className="px-4 py-3 text-right font-medium">
                OverTime
              </th>
              {showReason && (
                <th scope="col" className="px-4 py-3 font-medium">
                  Reason
                </th>
              )}
              <th scope="col" className="px-4 py-3">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          {sections.map((section) => (
            <tbody key={section.key} className="divide-y divide-line">
              {section.label && (
                <tr className="bg-raised/70">
                  <th
                    scope="colgroup"
                    colSpan={columnCount}
                    className="px-4 py-2 text-left"
                  >
                    <span className="text-body font-semibold text-ink">
                      {section.label}
                    </span>
                    <span className="ml-2 text-label font-normal text-ink3">
                      {section.meta}
                    </span>
                  </th>
                </tr>
              )}
              {section.rows.map((row) => (
                <tr
                  key={row.id}
                  // A corrected row is tinted, not badged: the owner is scanning for the
                  // ones somebody touched, and a tint reads down a column faster. A day
                  // whose status was corrected is one of those, as much as a moved time.
                  className={`transition-colors duration-micro hover:bg-raised ${
                    row.edited || row.statusCorrection ? "bg-warn-soft/12" : ""
                  }`}
                >
                  <td className="tnum whitespace-nowrap px-4 py-3 text-ink2">
                    {formatDate(row.workDate)}
                    {/* The weekday under the date. An owner reading a month of rows is
                        usually looking for a pattern — the late Mondays, who works
                        Saturdays — and that is unreadable from the number alone. */}
                    <span className="block font-sans text-label text-ink3">
                      {weekdayName(row.workDate)}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-mono text-ink3">
                    {row.employeeCode ?? "—"}
                  </td>
                  <td className="px-4 py-3">
                    <span className="font-medium text-ink">{row.name}</span>
                    {/* Each part on its own line: the author, what moved, and why. They
                        each want the column's full width, and no `title` any more — the
                        text is on the row, so a tooltip would only say it twice. */}
                    {row.edited && (
                      <span className="block text-label text-ink3">
                        corrected by {row.edited.by}
                        <CorrectionChange
                          edited={row.edited}
                          formatTime={formatTime}
                        />
                        <CorrectionReason reason={row.edited.reason} />
                      </span>
                    )}
                    {row.statusCorrection && (
                      <span className="block text-label text-ink3">
                        <StatusCorrectionNote correction={row.statusCorrection} lead="status" />
                      </span>
                    )}
                  </td>
                  <td className="tnum px-4 py-3 text-ink2">
                    {formatTime(row.firstIn)}
                  </td>
                  <td className="tnum px-4 py-3 text-ink2">
                    {formatTime(row.lastOut)}
                    {/*
                      A CHECK-OUT NOBODY MADE SAYS SO, and until this it did not.
                      `autoClosed` was carried on the row and rendered nowhere, so a time
                      the night sweep invented sat in this column looking exactly like one
                      a person recorded — 08:04 PM, tidy, and never pressed by anybody.
                      "This time came from a job" is precisely the provenance somebody
                      disputing a payslip is entitled to, and the column it belongs in is
                      the one holding the time.
                    */}
                    {row.autoClosed && (
                      <span
                        className="block font-sans text-label font-normal text-warn"
                        title="Nobody checked out. The night sweep ended this day."
                      >
                        auto
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {isDayStatus(row.dayStatus) ? (
                      <StatusChip status={row.dayStatus} />
                    ) : (
                      <span className="text-ink3">{row.dayStatus}</span>
                    )}
                  </td>
                  <td className="tnum px-4 py-3 text-right text-ink">
                    {hours(row.workedMinutes)}
                  </td>
                  {/*
                    A DASH FOR ZERO, not 00:00. Almost every row is zero, and a column of
                    identical zeroes is noise the eye has to read past to find the one
                    number that matters. Unapproved minutes are dimmed rather than hidden:
                    they are recorded, they are just not agreed to yet.
                  */}
                  <td className="tnum whitespace-nowrap px-4 py-3 text-right">
                    {row.overtimeMinutes ? (
                      <span
                        className={row.overtimeApproved ? "text-ink" : "text-ink3"}
                        title={
                          row.overtimeApproved
                            ? "Approved overtime"
                            : "Recorded, not approved yet"
                        }
                      >
                        {hours(row.overtimeMinutes)}
                        {row.overtimeApproved ? "" : "?"}
                      </span>
                    ) : (
                      <span className="text-ink3">—</span>
                    )}
                  </td>
                  {showReason && (
                    <td className="max-w-[16rem] px-4 py-3">
                      <ReasonCell row={row} onReason={onReason} />
                    </td>
                  )}
                  <td className="px-4 py-3 text-right">
                    <RowActions
                      row={row}
                      onCorrect={onCorrect}
                      onInspect={onInspect}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>

      {/* ── Mobile: the same rows, stacked ── */}
      {/*
        A <div> per group wrapping its own <ul>, not one <ul> with headings loose inside
        it: a heading is not a list item, and a <div> as a direct child of <ul> is
        invalid markup that a screen reader resolves however it likes.
      */}
      <div className="space-y-5 md:hidden">
        {sections.map((section) => (
          <div key={section.key}>
            {section.label && (
              <GroupHeading label={section.label} meta={section.meta} />
            )}
            <ul className="mt-3 space-y-3">
              {section.rows.map((row) => (
            <li
              key={row.id}
              className={`rounded-card border border-line/60 bg-surface p-4 ${
                row.edited || row.statusCorrection ? "bg-warn-soft/12" : ""
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-body font-medium text-ink">
                    {row.name}
                  </p>
                  <p className="tnum text-label text-ink3">
                    {weekdayName(row.workDate).slice(0, 3)} {formatDate(row.workDate)}
                    {row.employeeCode ? ` · ${row.employeeCode}` : ""}
                  </p>
                </div>
                {isDayStatus(row.dayStatus) && (
                  <StatusChip status={row.dayStatus} showLabel={false} />
                )}
              </div>

              {/*
               * THE DAY ON ONE LINE — the same change the employee's own list got, and
               * for the same reason: this was a three-cell grid whose IN / OUT / HOURS
               * headings were reprinted on every card, captioning six numbers with
               * ninety-three words over a month of rows.
               *
               * Here it matters twice over. An owner's card already carries a name, a
               * code, a correction note, a reason and two buttons; the labelled grid was
               * the third block of a card that has to stay readable at 360px, and it was
               * the only one saying nothing the line beneath it could not.
               */}
              <p className="tnum mt-2 text-body text-ink2">
                {row.firstIn ? (
                  <>
                    {formatTime(row.firstIn)}
                    {" – "}
                    {row.lastOut ? (
                      /* The same marker as the desktop column — see the note there. */
                      <>
                        {formatTime(row.lastOut)}
                        {row.autoClosed && (
                          <span className="ml-1 text-label text-warn">auto</span>
                        )}
                      </>
                    ) : (
                      <span className="text-ink3">still in</span>
                    )}
                    {row.workedMinutes > 0 && (
                      <span className="text-ink3">
                        {" · "}
                        {formatWorkedDuration(row.workedMinutes)}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-ink3">{noPunchLine(row.dayStatus)}</span>
                )}
              </p>

              {row.edited && (
                <p className="mt-2 text-label text-ink3">
                  Corrected by {row.edited.by}
                  <CorrectionChange edited={row.edited} formatTime={formatTime} />
                  <CorrectionReason reason={row.edited.reason} />
                </p>
              )}

              {row.statusCorrection && (
                <p className="mt-2 text-label text-ink3">
                  <StatusCorrectionNote correction={row.statusCorrection} lead="Status" />
                </p>
              )}

              {/* On a phone the reason is a line of its own rather than a column: it is
                  prose, and prose is the one thing that will not survive being squeezed
                  into a third of a 360px row. */}
              {showReason && (
                <div className="mt-3">
                  <ReasonCell row={row} onReason={onReason} />
                </div>
              )}

              <div className="mt-3 flex justify-end gap-2">
                <RowActions
                  row={row}
                  onCorrect={onCorrect}
                  onInspect={onInspect}
                />
              </div>
            </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </>
  );
}

/**
 * The reason column — the text if somebody wrote one, the way to write one if not.
 *
 * ONE CONTROL, TWO STATES, rather than a button in one column and the text in another.
 * The reason IS the button: pressing what is written is how you change it, which is the
 * behaviour a table cell full of editable prose already implies.
 *
 * IT IS OFFERED ON EVERY DAY, not only on half days and absences. The obvious version
 * of this feature shows the control only where a deduction happened — and then there is
 * no way to record that Tuesday's late start was a client visit, which is exactly the
 * kind of thing that gets queried at the end of the month. What the register PRINTS is
 * still only the days that cost money; what an owner may annotate is any day at all.
 */
function ReasonCell({
  row,
  onReason,
}: {
  row: AttendanceRow;
  onReason?: ((row: AttendanceRow) => void) | undefined;
}) {
  const said = row.lateReason ? <EmployeeLateReason text={row.lateReason.text} /> : null;
  const note = <OwnerNote row={row} onReason={onReason} hasOther={said !== null} />;

  // Stacked, employee first, because that is the order the day happened in: they
  // explained it at the door, and the company answered later if it answered at all.
  return said ? (
    <div className="space-y-1.5">
      {said}
      {note}
    </div>
  ) : (
    note
  );
}

/**
 * The employee's own words, LABELLED AS THEIRS.
 *
 * The label is not decoration. Two sentences in one cell with no attribution is how
 * "stuck behind an accident on the bypass" ends up read as the company's finding rather
 * than as the account it was given — and this one is unverified by construction. Saying
 * who said it, every time, is what keeps the column honest.
 */
function EmployeeLateReason({ text }: { text: string }) {
  return (
    <p className="text-body text-ink2">
      <span className="mr-1 inline-block rounded-pill bg-raised px-1.5 py-0.5 align-middle text-label uppercase tracking-[0.04em] text-ink3">
        Said at check-in
      </span>
      <span className="italic">&ldquo;{text}&rdquo;</span>
    </p>
  );
}

/** The owner's own note, and the control for writing one. */
function OwnerNote({
  row,
  onReason,
  hasOther,
}: {
  row: AttendanceRow;
  onReason?: ((row: AttendanceRow) => void) | undefined;
  /** True when the employee's reason is already filling this cell. */
  hasOther: boolean;
}) {
  if (!onReason) {
    if (row.reason) return <span className="text-body text-ink2">{row.reason.text}</span>;
    // The em dash means "nothing here". With the employee's sentence directly above it
    // that is not true, and printing one anyway reads as a second, empty reason.
    return hasOther ? null : <span className="text-label text-ink3">—</span>;
  }

  if (row.reason) {
    return (
      <button
        type="button"
        onClick={() => onReason(row)}
        className="w-full text-left text-body text-ink2 underline-offset-2 hover:text-ink hover:underline"
        title={`Written by ${row.reason.by}. Press to change it.`}
      >
        {row.reason.text}
        <span className="block text-label text-ink3">— {row.reason.by}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onReason(row)}
      className="btn btn-ghost btn-sm"
      // The row alone does not say which day or whose it is once a screen reader has
      // left the first two cells, so the accessible name carries both.
      aria-label={`Add a reason for ${row.name} on ${formatDate(row.workDate)}`}
    >
      Reason
    </button>
  );
}

function RowActions({
  row,
  onCorrect,
  onInspect,
}: {
  row: AttendanceRow;
  onCorrect?: ((row: AttendanceRow) => void) | undefined;
  onInspect?: ((row: AttendanceRow) => void) | undefined;
}) {
  return (
    <span className="inline-flex gap-1">
      {onInspect && (
        <button
          type="button"
          onClick={() => onInspect(row)}
          // 44px tap target even in a 44px table row — §9 does not exempt tables.
          className="btn btn-ghost btn-icon relative"
          aria-label={`View the punch photo and location for ${row.name} on ${formatDate(row.workDate)}`}
          title={
            row.hasPhoto
              ? "See the check-in photo and where it was taken"
              : "See where this punch was taken"
          }
        >
          <span aria-hidden="true">◉</span>
          {/*
           * A dot, not a badge with a count. It means "there is something here worth
           * a look", which is all the row can honestly claim — what it actually is
           * takes the drawer to say, and a red number would read as a verdict.
           */}
          {row.needsReview && (
            <span
              aria-hidden="true"
              className="absolute right-1 top-1 h-1.5 w-1.5 rounded-pill bg-warn"
            />
          )}
        </button>
      )}
      {/*
       * `editable` only decides whether the control is SHOWN. The edit_recent_only RLS
       * policy is what actually refuses an old row — hiding the button is a courtesy,
       * not the control.
       *
       * NOT ON A WEEK-OFF OR A HOLIDAY. Those are the calendar, set for everybody on the
       * Rules and Holidays screens, and the server refuses a per-person correction of
       * one — so the button would only open a drawer whose every choice is an error.
       */}
      {onCorrect &&
        row.editable &&
        (CORRECTABLE_STATUSES as readonly string[]).includes(row.dayStatus) && (
          <button
            type="button"
            onClick={() => onCorrect(row)}
            className="btn btn-secondary btn-sm"
            // "Correct" alone is the same word on every row of the table.
            aria-label={`Correct the status of ${row.name} on ${formatDate(row.workDate)}`}
          >
            Correct
          </button>
        )}
    </span>
  );
}

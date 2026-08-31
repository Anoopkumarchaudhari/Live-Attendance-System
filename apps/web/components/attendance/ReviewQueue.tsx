"use client";

import { useState } from "react";
import { Drawer } from "../ui/Drawer";
import { useAlert } from "../ui/AlertDialog";
import { authedFetch, formatTime } from "../../lib/useApi";
/*
 * `formatTime` for anything DISPLAYED and `instantFromLocalTime` for what is typed in.
 *
 * It was `timeInZone`, which renders 24-hour with no suffix — so this panel printed
 * "Checked in 12:43" beside a table reading "12:04 PM", and 12:43 could as easily have
 * been twenty to one in the morning. useApi.ts explains why every other column in the
 * product is 12-hour: these are read by staff, and "16:15" is a subtraction before it is
 * a time. A panel whose entire subject is WHAT TIME SOMEBODY LEFT is the last place to
 * use the ambiguous one.
 */
import { formatDate, instantFromLocalTime, weekdayName } from "../../lib/dates";
import type { AttendanceRow } from "./AttendanceTable";

/**
 * §8.8 — the days that are waiting on the owner.
 *
 * THE PROBLEM, ONCE MORE, BECAUSE THIS SCREEN IS THE ANSWER TO IT. A day with a
 * check-in and no check-out is the same data whether somebody worked until 01:00 or
 * left at 18:00 and forgot the button. Nothing in the record can separate them. So the
 * product does not try: the night sweep parks the day somewhere that harms nobody — a
 * full attendance day, zero overtime — and puts it here for a person to settle.
 *
 * THREE BUTTONS, AND THE THIRD IS THE ONE THAT MATTERS. An owner mostly does not know
 * when somebody left; they were not there at 01:00 and the employee was. "Ask them"
 * sends the question to the only person who can answer it and brings back a claim to
 * approve, which is both faster than guessing and the only version of this that leaves
 * a record either party would accept.
 *
 * ABOVE THE TABLE, NOT INSIDE IT. These rows are not a filtered view of attendance —
 * they are work, and work belongs at the top of the screen with a count on it. It
 * disappears entirely when the count is zero, which is most days.
 */

export interface ReviewRow extends AttendanceRow {
  reviewReason?: string | null;
  resolved?: { by: string; at: string } | null;
  autoClosed?: boolean;
  overtimeMinutes?: number;
  overtimeApproved?: boolean;
  claim?: {
    id?: string;
    status: string;
    lastOut: string | null;
    note: string | null;
  } | null;
}

/** What each reason means, in the words somebody would use about it out loud. */
const REASON_LABEL: Record<string, { title: string; detail: string }> = {
  no_checkout: {
    title: "No check-out",
    detail:
      "Nobody ended this day. It is recorded as a normal full day and earns no overtime until you say otherwise.",
  },
  off_site_checkout: {
    title: "Checked out away from work",
    detail:
      "There is a check-out, but it was made away from the workplace on a long day — the shape of somebody remembering hours later. It earns no overtime until you confirm it.",
  },
  overtime: {
    title: "Overtime to approve",
    detail: "A full day plus extra hours, all recorded at the workplace.",
  },
};

/** 2:30 — hours and minutes, never a bare minute count. */
function duration(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

export function ReviewQueue({
  rows,
  timezone,
  onDone,
}: {
  /** Every row in the current period; this picks its own out of them. */
  rows: ReviewRow[];
  timezone: string;
  onDone: () => void;
}) {
  const [asking, setAsking] = useState<ReviewRow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /**
   * COLLAPSED UNTIL ASKED FOR.
   *
   * Expanded, this sat above the table at four or five lines PER DAY — on a Monday after
   * a long weekend that is the whole first screen, and the attendance table this page
   * exists for was pushed off the bottom. The count is the part that has to be seen; the
   * rows are what somebody opens when they have a minute to answer them.
   *
   * It does not persist. A queue that remembered it was collapsed would be a queue that
   * quietly stopped being seen after the first time somebody closed it, which is the one
   * failure mode a work list may not have.
   */
  const [open, setOpen] = useState(false);
  const alert = useAlert();

  /*
   * UNRESOLVED ONLY. A day keeps its `reviewReason` after it is settled — the row can
   * still say why somebody had to look at it — and `resolved` is what takes it out of
   * the queue. Filtering on the reason alone would show every answered day for ever.
   */
  const pending = rows.filter((row) => row.reviewReason && !row.resolved);
  if (pending.length === 0) return null;

  const resolve = async (row: ReviewRow, decision: string) => {
    setBusy(row.id);
    await alert.run(async () => {
      await authedFetch(`/owner/attendance/${row.id}/resolve`, {
        method: "POST",
        body: { decision },
      });
      onDone();
    });
    setBusy(null);
  };

  const decideClaim = async (row: ReviewRow, decision: "approve" | "reject") => {
    if (!row.claim?.id) return;
    setBusy(row.id);
    await alert.run(async () => {
      await authedFetch(`/owner/checkout-claims/${row.claim?.id}/decide`, {
        method: "POST",
        body: { decision },
      });
      onDone();
    });
    setBusy(null);
  };

  return (
    <>
      <section
        aria-label="Days needing a decision"
        className="rounded-card border border-warn/40 bg-warn-soft/12"
      >
        {/*
          THE WHOLE HEADER IS THE BUTTON, not a chevron at the end of it. The count is the
          thing somebody is reaching for, and a control whose hit area is smaller than the
          sentence describing it is one people miss on a phone.
        */}
        <button
          type="button"
          onClick={() => setOpen((was) => !was)}
          aria-expanded={open}
          aria-controls="review-queue"
          className="flex w-full flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-left"
        >
          <span className="flex items-baseline gap-2">
            <span aria-hidden="true" className="text-label text-warn">
              {open ? "▾" : "▸"}
            </span>
            <span className="font-display text-h1 font-bold uppercase tracking-[0.04em] text-brand-ink">
              {pending.length === 1
                ? "1 day needs a decision"
                : `${pending.length} days need a decision`}
            </span>
          </span>
          {/*
            Said once, at the top, rather than beside every row: it is the same sentence
            for all of them and it is the thing that makes the queue safe to leave alone
            for a day. Nobody is losing pay while it sits here.

            It stays visible while COLLAPSED, deliberately — it is the sentence that makes
            an unopened queue safe to leave, so hiding it behind the very control somebody
            has not pressed would defeat it.
          */}
          <span className="text-label text-ink2">
            {open
              ? "Everyone keeps a full day meanwhile. Nothing extra is paid until you say so."
              : "Nobody is losing pay meanwhile. Open to answer."}
          </span>
        </button>

        <ul
          id="review-queue"
          className={`divide-y divide-warn/20 border-t border-warn/25 ${open ? "" : "hidden"}`}
        >
          {pending.map((row) => {
            const reason = REASON_LABEL[row.reviewReason ?? ""] ?? {
              title: "Needs a look",
              detail: "",
            };
            const claimed = row.claim?.status === "pending" && row.claim.lastOut;
            const waiting = row.claim?.status === "pending" && !row.claim.lastOut;
            const working = busy === row.id;

            return (
              <li key={row.id} className="px-4 py-4">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="text-body font-medium text-ink">{row.name}</span>
                  <span className="tnum text-label text-ink2">
                    {formatDate(row.workDate)} {weekdayName(row.workDate)}
                  </span>
                  <span className="text-label font-medium text-warn">{reason.title}</span>
                </div>

                <p className="mt-1 text-label text-ink2">
                  {row.firstIn ? (
                    <>
                      Checked in{" "}
                      <span className="tnum">{formatTime(row.firstIn, timezone)}</span>.{" "}
                    </>
                  ) : null}
                  {reason.detail}
                </p>

                {/*
                  THEIR OWN ANSWER, where one has been given. It is quoted rather than
                  summarised, and shown as a claim rather than as a fact, because that is
                  exactly what it is until the owner presses Accept.
                */}
                {claimed && (
                  <p className="mt-2 rounded-ctl border border-line bg-surface px-3 py-2 text-label text-ink2">
                    They say they left at{" "}
                    <span className="tnum font-medium text-ink">
                      {formatTime(row.claim?.lastOut ?? null, timezone)}
                    </span>
                    {row.claim?.note ? <> — “{row.claim.note}”</> : null}
                  </p>
                )}
                {waiting && (
                  <p className="mt-2 text-label text-ink3">
                    Asked. Waiting for them to say what time they left.
                  </p>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  {claimed ? (
                    <>
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => void decideClaim(row, "approve")}
                        className="btn btn-primary btn-sm"
                      >
                        Accept that time
                      </button>
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => void decideClaim(row, "reject")}
                        className="btn btn-secondary btn-sm"
                      >
                        No, that is wrong
                      </button>
                    </>
                  ) : row.reviewReason === "overtime" ? (
                    <>
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => void resolve(row, "approve_overtime")}
                        className="btn btn-primary btn-sm"
                      >
                        Approve {duration(row.overtimeMinutes ?? 0)} overtime
                      </button>
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => void resolve(row, "reject_overtime")}
                        className="btn btn-secondary btn-sm"
                      >
                        Do not count it
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => void resolve(row, "normal")}
                        className="btn btn-primary btn-sm"
                      >
                        Left at the usual time
                      </button>
                      <button
                        type="button"
                        disabled={working}
                        onClick={() => setAsking(row)}
                        className="btn btn-secondary btn-sm"
                      >
                        Worked until…
                      </button>
                      {/*
                        The one an owner should reach for most, and the reason the whole
                        queue works: they do not know, and the person who does is one tap
                        away. Disabled once asked, so nobody is nudged twice for the same
                        day.
                      */}
                      <button
                        type="button"
                        disabled={working || waiting}
                        onClick={() => void resolve(row, "ask")}
                        className="btn btn-ghost btn-sm"
                      >
                        {waiting ? "Asked" : "Ask them"}
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <WorkedUntilDrawer
        row={asking}
        timezone={timezone}
        onClose={() => setAsking(null)}
        onSaved={() => {
          setAsking(null);
          onDone();
        }}
      />
    </>
  );
}

/**
 * "They worked until ___".
 *
 * A WALL-CLOCK BOX AND A DAY TOGGLE, not a datetime picker. The answer is almost always
 * "01:30, the next morning", and a datetime field makes somebody read a date, work out
 * that it is the day AFTER the one the row is about, and type it correctly — three
 * chances to be wrong about the single most common case this feature exists for.
 *
 * The two are combined into an instant IN THE COMPANY'S ZONE, never the browser's, by
 * the same helper the correction drawer uses. An owner travelling must not be able to
 * shift somebody's evening by hours by opening a laptop in a different country.
 */
function WorkedUntilDrawer({
  row,
  timezone,
  onClose,
  onSaved,
}: {
  row: ReviewRow | null;
  timezone: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [time, setTime] = useState("");
  const [nextDay, setNextDay] = useState(false);
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!row || !time) return;
    setSaving(true);
    await alert.run(async () => {
      const date = nextDay ? nextIsoDate(row.workDate) : row.workDate;
      await authedFetch(`/owner/attendance/${row.id}/resolve`, {
        method: "POST",
        body: {
          decision: "worked_until",
          lastOut: instantFromLocalTime(date, time, timezone),
        },
      });
      onSaved();
    });
    setSaving(false);
  };

  return (
    <Drawer
      open={row !== null}
      onClose={onClose}
      title={row ? `${row.name} — ${formatDate(row.workDate)}` : ""}
      footer={
        <button
          type="submit"
          form="worked-until"
          disabled={saving || !time}
          className="btn btn-primary w-full"
        >
          {saving ? "Saving…" : "Save"}
        </button>
      }
    >
      <form id="worked-until" onSubmit={(event) => void submit(event)} className="space-y-4">
        <p className="text-body text-ink2">
          {row?.firstIn ? (
            <>
              Checked in at{" "}
              <span className="tnum">{formatTime(row.firstIn, timezone)}</span>. What time
              did they finish?
            </>
          ) : (
            "What time did they finish?"
          )}
        </p>

        <label className="block text-body">
          <span className="block text-label font-medium text-ink2">Finished at</span>
          <input
            type="time"
            value={time}
            onChange={(event) => setTime(event.target.value)}
            required
            className="mt-1.5 h-11 w-full border border-line bg-raised px-3 text-body text-ink"
          />
        </label>

        {/*
          THE WHOLE REASON THIS DRAWER EXISTS. Every case that lands here is somebody who
          worked late, and past midnight the finishing time belongs to the NEXT date while
          the day belongs to this one. Left to a date field, that is the mistake everybody
          makes; as a checkbox it is one tap and it is obvious which way round it goes.
        */}
        <label className="flex items-start gap-2 text-body">
          <input
            type="checkbox"
            checked={nextDay}
            onChange={(event) => setNextDay(event.target.checked)}
            className="mt-1"
          />
          <span>
            After midnight
            <span className="block text-label text-ink3">
              Tick this if they finished on {row ? formatDate(nextIsoDate(row.workDate)) : ""} —
              a shift that ran into the next morning.
            </span>
          </span>
        </label>

        <p className="text-label text-ink3">
          This is recorded as a correction: it is attributed to you, and the employee can
          see it on their own attendance.
        </p>
      </form>
    </Drawer>
  );
}

/** The calendar day after this one. UTC arithmetic — a date is not an instant. */
function nextIsoDate(date: string): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + 1);
  return at.toISOString().slice(0, 10);
}

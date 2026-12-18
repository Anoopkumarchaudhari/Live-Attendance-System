"use client";

import { useState } from "react";
import Link from "next/link";
import { authedFetch } from "../../lib/useApi";
import { formatDate, weekdayName } from "../../lib/dates";
import { useOptionalAlert } from "../ui/AlertDialog";

/**
 * The one strip across the top of both consoles.
 *
 * AT MOST ONE THING, EVER. Every banner added to a page devalues the ones already on
 * it: two strips stacked above every screen and people learn to scroll past both,
 * including the one that was working. So the slot is single, the ranking is decided by
 * the server (`/me/notices`) rather than by two components racing, and this file only
 * renders whichever won.
 *
 *   urgent unread announcement   the office is shut, the shift moved, a pipe burst
 *   upcoming holiday             within two days, until the end of the day itself
 *   nothing                      most of the year, and it renders no node at all
 *
 * IT FETCHES NOTHING. The payload arrives as a prop from whichever console shell
 * mounted it, because that shell is already reading /me/notices every minute for the
 * bell's count. Fetching here as well made the same request twice per navigation and —
 * worse — let the strip and the badge disagree for up to a minute, since the two copies
 * refreshed on different schedules. One fetch, one source, both surfaces in step.
 *
 * DISMISSING IS READING. The button on a notice posts the receipt — the same one the
 * owner's "seen by 7 of 12" counts — so getting the strip out of the way and telling
 * your employer you saw it are one action rather than two. That is the only way a
 * receipt gets written honestly: nobody performs an acknowledgement they have no reason
 * to perform, but everybody clears a banner in their way.
 */

/**
 * Fired on `window` by a screen that has just changed what the BELL counts — today, the
 * owner marking an alert read on the Notifications screen.
 *
 * An event rather than a prop for the reason SESSION_CHANGED_EVENT is one: the page is
 * rendered through the shell's `children` and has no handle on it. Without this the
 * list would empty at once and the number on the bell would sit there for up to a
 * minute, until the shell's own poll — two parts of one screen disagreeing about
 * whether there is anything left to read.
 *
 * Declared here because this file is the one thing both the shell and that screen
 * already import for what is waiting.
 */
export const NOTICES_CHANGED_EVENT = "liveattendance:notices-changed";

export interface Notices {
  today: string;
  timezone: string;
  announcement: {
    id: string;
    title: string;
    body: string;
    writtenBy: string;
  } | null;
  holidays: {
    id: string;
    date: string;
    name: string;
    isPaid: boolean;
    /** 0 today, 1 tomorrow, 2 the day after. Counted in the company's calendar. */
    daysAway: number;
  }[];
  /**
   * "What time did you leave?" — a question this person's employer has asked and they
   * have not answered. Null for everybody else, which is almost always.
   */
  checkoutAsk?: {
    attendanceId: string;
    workDate: string;
    firstIn: string | null;
  } | null;
  /** Answers waiting on the OWNER's decision. 0 for an employee. */
  checkoutAnswers?: number;
}

/**
 * "Today", "Tomorrow", "In 2 days" — never a bare date twice over.
 *
 * The date is already printed beside this; what a reader wants from the second half is
 * how soon, which is the one thing a date makes them work out for themselves.
 */
function whenLabel(daysAway: number): string {
  if (daysAway <= 0) return "Today";
  if (daysAway === 1) return "Tomorrow";
  return `In ${daysAway} days`;
}

export function NoticeBanner({
  data,
  onRead,
}: {
  /** Null while the shell's first read is in flight. Renders nothing until it lands. */
  data: Notices | null;
  /** Re-reads the payload, so the strip and the bell both settle on one answer. */
  onRead: () => void;
}) {
  const [dismissing, setDismissing] = useState(false);

  const announcement = data?.announcement ?? null;
  const holidays = data?.holidays ?? [];
  const asked = data?.checkoutAsk ?? null;
  const answers = data?.checkoutAnswers ?? 0;

  const alert = useOptionalAlert();
  const markRead = async () => {
    if (!announcement) return;
    setDismissing(true);
    try {
      await authedFetch(`/me/announcements/${announcement.id}/read`, { method: "POST" });
      // The shell re-reads, which drops this strip AND the number on the bell together.
      onRead();
    } catch (err) {
      /*
       * The strip stays, and the failure is SAID. A failed receipt must not look like a
       * success: hiding the banner anyway would tell this person they are done with it
       * while their employer's screen still reads "not seen". But a button that quietly
       * springs back to "Got it" reads as a button that does nothing — so the dialog
       * says what went wrong and offers the retry.
       */
      alert?.showError(err);
    } finally {
      setDismissing(false);
    }
  };

  /**
   * A QUESTION ADDRESSED TO THIS PERSON OUTRANKS EVERYTHING ELSE ON THE STRIP.
   *
   * The other two are broadcasts — a notice to the company, a holiday everybody shares.
   * This one names one person, somebody is waiting on their answer, and it is the only
   * thing here that stops being true because THEY did something. A festival on Friday can
   * wait a page.
   *
   * It is also the reliable half of the notification: the ask sends a push, and a push
   * reaches a device that granted permission, was installed on iOS, and had signal. This
   * is the copy that cannot be missed.
   */
  if (asked) {
    return (
      <aside
        role="status"
        aria-label="A question about your attendance"
        className="mb-5 border-y-2 border-warn bg-warn-soft/12 print:hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="font-display text-body font-bold uppercase tracking-[0.08em] text-warn">
              What time did you leave?
            </p>
            <p className="mt-1 text-body text-ink2">
              Your employer has asked about{" "}
              <span className="tnum font-medium text-ink">
                {formatDate(asked.workDate)}, {weekdayName(asked.workDate)}
              </span>
              . Nothing changes on your record until you answer.
            </p>
          </div>
          {/*
            A LINK, NOT A FORM. The form is on the attendance screen where the day itself
            is, and a second copy of it here would be a second place for the same answer to
            be typed differently.
          */}
          <Link href="/employee/attendance" className="btn btn-primary btn-sm shrink-0">
            Answer
          </Link>
        </div>
      </aside>
    );
  }

  /**
   * AND THE OTHER DIRECTION. Somebody answered; the owner has to accept or reject it, and
   * until they do the employee's record still says what the night sweep guessed.
   */
  if (answers > 0) {
    return (
      <aside
        role="status"
        aria-label="Leaving times waiting on you"
        className="mb-5 border-y-2 border-warn bg-warn-soft/12 print:hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="font-display text-body font-bold uppercase tracking-[0.08em] text-warn">
              {answers === 1 ? "Somebody said when they left" : `${answers} people said when they left`}
            </p>
            <p className="mt-1 text-body text-ink2">
              Their record stays as it is until you accept or reject the time.
            </p>
          </div>
          <Link href="/owner/attendance" className="btn btn-primary btn-sm shrink-0">
            Review
          </Link>
        </div>
      </aside>
    );
  }

  if (announcement) {
    return (
      <aside
        role="status"
        aria-label="Announcement"
        className="mb-5 border-y-2 border-leave bg-leave-soft/12 print:hidden"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="font-display text-body font-bold uppercase tracking-[0.08em] text-leave">
              Announcement
            </p>
            <p className="mt-1 font-display text-h1 font-bold text-ink">
              {announcement.title}
            </p>
            {/* `whitespace-pre-line`, because an owner writing three short lines meant
                three lines. Collapsing them is how a notice becomes a wall. */}
            <p className="mt-1 whitespace-pre-line text-body text-ink2">
              {announcement.body}
            </p>
            <p className="mt-2 text-label text-ink3">— {announcement.writtenBy}</p>
          </div>

          {/*
           * "Got it", not "×". A cross reads as "hide this", and what the button
           * actually does is tell the person's employer they have seen it — a control
           * whose consequence is invisible is one people feel tricked by afterwards.
           */}
          <button
            type="button"
            onClick={() => void markRead()}
            disabled={dismissing}
            className="btn btn-secondary btn-sm shrink-0"
            title="Marks this as read, and tells your employer you have seen it."
          >
            {dismissing ? "Saving…" : "Got it"}
          </button>
        </div>
      </aside>
    );
  }

  if (holidays.length === 0) return null;

  return (
    <aside
      /*
       * `status`, not `alert`. A holiday is news, not an emergency — `alert` interrupts
       * a screen reader mid-sentence, which is the wrong register for "the office is
       * shut on Friday" and the reason people switch announcements off.
       */
      role="status"
      aria-label="Upcoming holidays"
      className="mb-5 border-y border-line bg-surface print:hidden"
    >
      {holidays.map((holiday, index) => (
        <div
          key={holiday.id}
          // The rule between two holidays only — the strip's own top and bottom edges
          // are the border-y above, so three lines never stack into a double edge.
          className={`px-4 py-3 ${index > 0 ? "border-t border-line" : ""}`}
        >
          {/*
           * The header line: what this is, then when. Red for the label because it is
           * the one word that has to be read from across a room; green for the day and
           * date, smaller, because they are the detail under it.
           */}
          <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="font-display text-body font-bold uppercase tracking-[0.08em] text-leave">
              Holiday
            </span>
            <span className="tnum text-label font-medium text-present">
              {weekdayName(holiday.date)}, {formatDate(holiday.date)}
            </span>
            <span className="text-label text-ink3">
              · {whenLabel(holiday.daysAway)}
              {/*
               * An unpaid shutdown is a different fact from a festival, and it is the
               * kind of thing somebody should not discover on their payslip.
               */}
              {holiday.isPaid ? "" : " · unpaid"}
            </span>
          </p>

          {/*
           * The name, gold, on its own line under a rule: a coloured strip tells nobody
           * whether the 14th is Diwali or the annual stocktake, and the name is the
           * whole point.
           */}
          <p className="mt-2 border-t border-line pt-2 font-display text-h1 font-bold text-gold">
            {holiday.name}
          </p>
        </div>
      ))}
    </aside>
  );
}

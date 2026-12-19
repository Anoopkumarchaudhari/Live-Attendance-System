"use client";

import { useState } from "react";
import Link from "next/link";
import { authedFetch, formatTime, useApi } from "../../lib/useApi";
import { useLiveReload } from "../../lib/live";
import { formatDate } from "../../lib/dates";
import { Button, Card } from "../ui/primitives";
import { NOTICES_CHANGED_EVENT } from "./NoticeBanner";

/**
 * The alerts at the top of the owner's Notifications screen — migration 0032.
 *
 * WHAT IS LISTED HERE is what the system noticed by itself, as opposed to the board
 * below it, which is what the owner wrote. Two things so far: one phone used for several
 * staff accounts (signing in, or recording attendance), and a subscription about to run
 * out.
 *
 * WHY IT EXISTS AS A LIST AT ALL. The same alert goes out as a push, and a push reaches
 * a device that granted permission, was installed and had signal — and then it is gone.
 * This is the copy that is still there on Monday, and the only one an owner who never
 * allowed notifications will ever see.
 *
 * THE WORDING IS NOT AN ACCUSATION, and that is deliberate rather than polite. One phone
 * and two accounts is what fraud looks like and also what a worker with no smartphone
 * borrowing a colleague's looks like. The system cannot tell which, so it says what it
 * saw and leaves the judgement to the one person who knows those two people.
 *
 * RENDERS NOTHING when there is nothing to show — and for a delegate, whose request is
 * refused: these are addressed to the owner (0032's `recipient_or_sender`), so the
 * query is `silent` and a refusal is simply an empty section.
 */

/** The nightly look at what is running out writes these; every other kind is about a phone. */
const SUBSCRIPTION_KIND = "subscription_expiry";

interface AlertPerson {
  userId: string;
  name: string;
  employeeCode: string | null;
  /** Punch alerts: what this person recorded from the phone that day. */
  punches?: { type: "in" | "out"; at: string }[];
  /** Sign-in alerts: when this account was last active on the phone. */
  seenAt?: string;
}

interface StoredNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  data: {
    workDate?: string;
    device?: string;
    people?: AlertPerson[];
  } | null;
  readAt: string | null;
  updatedAt: string;
}

interface Payload {
  /** The COMPANY's zone. Punch times are drawn in it, never in the browser's. */
  timezone: string;
  notifications: StoredNotification[];
}

/** "In 09:02 AM · Out 06:14 PM", or when the account was last on the phone. */
function activity(person: AlertPerson, timezone: string): string {
  if (person.punches && person.punches.length > 0) {
    return person.punches
      .map((punch) => `${punch.type === "in" ? "In" : "Out"} ${formatTime(punch.at, timezone)}`)
      .join(" · ");
  }
  if (person.seenAt) return `Active ${formatTime(person.seenAt, timezone)}`;
  return "—";
}

export function DeviceAlerts() {
  const { data, reload } = useApi<Payload>("/me/notifications", { silent: true });

  /**
   * AN ALERT APPEARS WHILE THE SCREEN IS OPEN. This is the list the alert's own push
   * sends an owner to — so one that needed a reload to show what the push had just
   * announced would be a notification pointing at a page that does not have it yet.
   */
  useLiveReload(reload, ["notices"]);
  /** The id being marked, or "all". One at a time; the list is short. */
  const [marking, setMarking] = useState<string | null>(null);

  const notifications = data?.notifications ?? [];
  if (notifications.length === 0) return null;

  const timezone = data?.timezone ?? "UTC";
  const unread = notifications.filter((item) => !item.readAt).length;
  const aboutPhones = notifications.some((item) => item.kind !== SUBSCRIPTION_KIND);

  const markRead = async (id: string | "all") => {
    setMarking(id);
    try {
      await authedFetch(
        id === "all" ? "/me/notifications/read" : `/me/notifications/${id}/read`,
        { method: "POST" },
      );
      reload();
      // The shell re-reads its count, so the number on the bell drops with this list
      // instead of a minute later on its own poll.
      window.dispatchEvent(new Event(NOTICES_CHANGED_EVENT));
    } catch {
      /*
       * Swallowed, and the row stays unread. Nothing is lost by a failed receipt — the
       * alert is still listed and the button is still there — whereas a dialog about it
       * would interrupt somebody in the middle of reading what the alert says.
       */
    } finally {
      setMarking(null);
    }
  };

  return (
    <Card
      title="Alerts"
      {...(unread > 0 ? { meta: `${unread} new` } : {})}
    >
      {/* Only beside an alert it explains: over a lapsed domain it would be nonsense. */}
      {aboutPhones && (
        <p className="max-w-3xl text-body text-ink2">
          Where the same phone was used for more than one account, that can be two people
          sharing a handset, or one person recording attendance for others — the app cannot
          tell which, so nothing was blocked. Ask the people named. If it keeps happening,
          turn on the face check in Rules.
        </p>
      )}

      {unread > 1 && (
        <div className="mt-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void markRead("all")}
            disabled={marking !== null}
            disabledReason="Saving…"
          >
            {marking === "all" ? "Saving…" : "Mark all as read"}
          </Button>
        </div>
      )}

      <ul className="mt-4 space-y-3">
        {notifications.map((item) => {
          const people = item.data?.people ?? [];
          return (
            <li
              key={item.id}
              className={`rounded-card border p-4 ${
                // Read alerts are dimmed, not hidden: this is the record that the owner
                // was told, and one that vanished on being read could not be gone back to.
                item.readAt ? "border-line/60 opacity-70" : "border-warn bg-warn-soft/12"
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    {!item.readAt && (
                      <span className="rounded-pill bg-warn-soft/30 px-2 py-0.5 text-label font-semibold uppercase tracking-[0.04em] text-warn">
                        New
                      </span>
                    )}
                    <h3 className="font-display text-body font-bold uppercase tracking-wide text-brand-ink">
                      {item.title}
                    </h3>
                  </div>
                  <p className="mt-1 text-body text-ink2">{item.body}</p>
                  <p className="tnum mt-1 text-label text-ink3">
                    {formatDate(item.data?.workDate ?? item.updatedAt, timezone)}
                    {item.data?.device ? ` · phone ${item.data.device}` : ""}
                  </p>
                  {item.kind === SUBSCRIPTION_KIND && (
                    <Link
                      href="/owner/subscriptions"
                      className="mt-1 inline-flex min-h-[44px] items-center text-label text-brand-ink hover:underline"
                    >
                      Open Subscriptions
                      <span aria-hidden="true">&nbsp;›</span>
                    </Link>
                  )}
                </div>

                {!item.readAt && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="shrink-0"
                    onClick={() => void markRead(item.id)}
                    disabled={marking !== null}
                    disabledReason="Saving…"
                  >
                    {marking === item.id ? "Saving…" : "Mark as read"}
                  </Button>
                )}
              </div>

              {people.length > 0 && (
                <ul className="mt-3 divide-y divide-line/60 border-t border-line/60">
                  {people.map((person) => (
                    <li
                      key={person.userId}
                      className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2"
                    >
                      <span className="text-body text-ink">
                        {person.name}
                        {person.employeeCode && (
                          <span className="ml-2 font-mono text-label text-ink3">
                            {person.employeeCode}
                          </span>
                        )}
                      </span>
                      <span className="tnum text-label text-ink2">
                        {activity(person, timezone)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

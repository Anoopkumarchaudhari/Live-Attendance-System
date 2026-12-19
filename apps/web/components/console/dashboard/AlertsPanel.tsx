"use client";

import { useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import type { AlertLevel, DashAlert } from "../../../lib/alerts";
import { NAV_ICONS } from "../NavIcons";
import { Card } from "../../ui/primitives";

/**
 * What is waiting, running out or coming up — on both dashboards.
 *
 * The order and the wording are decided in lib/alerts.ts, where they are tested; this
 * draws the list. Every row is a link to the screen that settles it.
 *
 * THE LEVEL IS A WORD AS WELL AS A COLOUR (§4.3): "Urgent" is printed on an urgent row,
 * and the rest are told apart by their place in the list and their icon.
 *
 * FOUR, THEN A BUTTON. A short list is read; twelve rows push the calendar off the
 * screen on the one morning everything happens at once.
 */

const SHOWN = 4;

const BADGE: Record<AlertLevel, string> = {
  urgent: "bg-absent-soft/18 text-absent",
  soon: "bg-warn-soft/18 text-warn",
  info: "bg-brand-wash text-brand-ink",
};

export function AlertsPanel({
  alerts,
  className,
  /** What to say when there is nothing. "You" on both, about different things. */
  empty = "Nothing is waiting on you.",
}: {
  alerts: readonly DashAlert[];
  className?: string;
  empty?: string;
}) {
  const [all, setAll] = useState(false);
  // A button that reveals ONE more row takes the room of the row.
  const long = alerts.length > SHOWN + 1;
  const shown = all || !long ? alerts : alerts.slice(0, SHOWN);
  const urgent = alerts.filter((alert) => alert.level === "urgent").length;

  return (
    <Card
      title="Alerts"
      className={className ?? ""}
      actions={
        alerts.length > 0 ? (
          <span
            className={`tnum shrink-0 rounded-pill px-2 py-0.5 text-label font-semibold ${
              urgent > 0 ? BADGE.urgent : BADGE.info
            }`}
          >
            {urgent > 0 ? `${urgent} urgent` : alerts.length}
          </span>
        ) : undefined
      }
    >
      {alerts.length === 0 ? (
        <p className="flex items-center gap-2 py-2 text-body text-ink2">
          <span aria-hidden="true" className="h-2 w-2 rounded-pill bg-present" />
          {empty}
        </p>
      ) : (
        <ul className="-mx-2 space-y-1">
          {shown.map((alert) => {
            const Icon = NAV_ICONS[alert.icon];
            return (
              <li key={alert.key}>
                <Link
                  href={alert.href as Route}
                  className="flex min-h-[52px] items-center gap-3 rounded-ctl px-2 py-2 transition-colors duration-micro hover:bg-raised"
                >
                  <span
                    aria-hidden="true"
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-ctl ${BADGE[alert.level]}`}
                  >
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 text-body font-medium leading-snug text-ink">
                      {alert.title}
                      {alert.level === "urgent" && (
                        <span className="rounded-pill bg-absent-soft/18 px-1.5 text-[10px] font-semibold uppercase tracking-[0.06em] text-absent">
                          Urgent
                        </span>
                      )}
                    </span>
                    <span className="tnum block text-label font-normal text-ink3">{alert.detail}</span>
                  </span>
                  <span className="hidden shrink-0 text-label text-brand-ink sm:inline">
                    {alert.action}
                    <span aria-hidden="true"> ›</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      {long && (
        <button
          type="button"
          onClick={() => setAll((was) => !was)}
          aria-expanded={all}
          className="btn btn-ghost btn-sm mt-2"
        >
          {all ? "Show fewer" : `Show all ${alerts.length}`}
        </button>
      )}
    </Card>
  );
}

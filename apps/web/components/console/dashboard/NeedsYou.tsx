"use client";

import Link from "next/link";
import type { Route } from "next";
import { compact } from "../../../lib/monthCalendar";

/**
 * What is waiting on the owner, as a short list: a count, what it is, and where it is
 * dealt with.
 *
 * NOT A FEED. Everything here is a queue with a page of its own, and the row is a door
 * to that page — the number is the whole message. Rows at zero do not render: a list of
 * "0 leave requests, 0 alerts, 0 unset salaries" is a list that trains people to stop
 * reading it. When nothing is waiting the panel says so in one calm line and stops.
 */

export interface NeedsYouData {
  pendingJoins: number;
  pendingLeave: number;
  lateNoReason: number;
  deviceAlerts: number;
  /** Null when the caller may not see money. */
  unsetSalary: number | null;
}

interface Row {
  key: string;
  count: number;
  /** "leave request" — pluralised here. */
  noun: [singular: string, plural: string];
  /** The rest of the sentence. */
  tail: string;
  href: Route;
  where: string;
}

function rowsOf(needs: NeedsYouData): Row[] {
  const rows: Row[] = [
    {
      key: "joins",
      count: needs.pendingJoins,
      noun: ["person", "people"],
      tail: "waiting to be approved",
      href: "/owner/requests",
      where: "Requests",
    },
    {
      key: "leave",
      count: needs.pendingLeave,
      noun: ["leave request", "leave requests"],
      tail: "awaiting a decision",
      href: "/owner/requests",
      where: "Requests",
    },
    {
      key: "late",
      count: needs.lateNoReason,
      noun: ["late arrival", "late arrivals"],
      tail: "today with no reason given",
      href: "/owner/attendance",
      where: "Attendance",
    },
    {
      key: "device",
      count: needs.deviceAlerts,
      noun: ["device alert", "device alerts"],
      tail: "one phone, several accounts",
      href: "/owner/announcements",
      where: "Notifications",
    },
  ];
  if (needs.unsetSalary !== null) {
    rows.push({
      key: "salary",
      count: needs.unsetSalary,
      noun: ["employee", "employees"],
      tail: "with no salary set, so payroll cannot run for them",
      href: "/owner/employees",
      where: "Employees",
    });
  }
  // At most six rows, and never a scrollbar: this is a glance, not a page.
  return rows.filter((row) => row.count > 0).slice(0, 6);
}

export function NeedsYou({ needs }: { needs: NeedsYouData }) {
  const rows = rowsOf(needs);

  if (rows.length === 0) {
    return (
      <p className="flex items-center gap-2 py-2 text-body text-ink2">
        <span aria-hidden="true" className="h-2 w-2 rounded-pill bg-present" />
        Nothing waiting on you.
      </p>
    );
  }

  return (
    <ul className="-mx-2 divide-y divide-line">
      {rows.map((row) => (
        <li key={row.key}>
          <Link
            href={row.href}
            className="flex items-center gap-3 rounded-ctl px-2 py-2.5 transition-colors duration-micro hover:bg-raised"
          >
            <span className="tnum inline-flex min-w-[2rem] shrink-0 items-center justify-center rounded-pill bg-brand-wash px-2 py-0.5 text-label font-semibold text-brand-ink">
              {compact(row.count)}
            </span>
            <span className="min-w-0 flex-1 text-body text-ink">
              {row.count === 1 ? row.noun[0] : row.noun[1]}{" "}
              <span className="text-ink2">{row.tail}</span>
            </span>
            <span className="shrink-0 text-label text-ink3">
              {row.where}
              <span aria-hidden="true"> ›</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

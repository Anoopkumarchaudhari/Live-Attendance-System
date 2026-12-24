"use client";

import { useEffect, useState } from "react";
import { authedFetch, formatMoney, formatTime } from "../../../lib/useApi";
import { groupDaySheet } from "../../../lib/dashboard";
import { Skeleton } from "../../ui/primitives";
import { SplitBar, chipFor, type DayDetail } from "../MonthCalendar";

/**
 * One day, as a sheet rather than a grid.
 *
 * With the period set to a single day there is no month to draw, and the drawer a cell
 * used to open is the whole page now: the day's rate over its bar, the four counts, and
 * everybody on the roster in the group their day put them in. Late arrivals are their
 * own group between the people who were there and the people who were not — see
 * `groupOf` for why.
 *
 * Fetched on its own rather than carried in the dashboard response: the response is
 * what refreshes every thirty seconds, and a roster of a hundred thousand rows has no
 * business riding on that.
 */

export function DaySheet({
  date,
  timezone,
  money,
  /** Pre-fetched detail, for the gallery; the page lets the sheet fetch its own. */
  detail: given,
  /** Bumped by the page's refresh so the sheet re-reads with the rest. */
  reloadKey = 0,
}: {
  date: string;
  timezone: string;
  money: boolean;
  detail?: DayDetail;
  reloadKey?: number;
}) {
  const [detail, setDetail] = useState<DayDetail | null>(given ?? null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (given) return;
    let cancelled = false;
    setError(null);
    void authedFetch<DayDetail>(`/owner/dashboard/day/${date}`)
      .then((result) => {
        if (!cancelled) setDetail(result);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load that day.");
      });
    return () => {
      cancelled = true;
    };
  }, [date, given, reloadKey]);

  if (error) {
    return (
      <p role="alert" className="mt-4 text-body text-absent">
        {error}
      </p>
    );
  }

  if (!detail || detail.date !== date) {
    return (
      <div className="mt-4 space-y-3" aria-busy="true">
        <Skeleton className="h-20" />
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
        <span role="status" className="sr-only">
          Loading the day…
        </span>
      </div>
    );
  }

  const { summary } = detail;
  const attended = summary.present + summary.halfDay;
  const expected = attended + summary.absent;
  const rate = expected > 0 ? Math.round((attended / expected) * 100) : null;
  const groups = groupDaySheet(detail.members);

  return (
    <div className="mt-4">
      {(detail.holidayName || detail.isWeekOff) && (
        <p
          className={`mb-4 inline-flex items-center gap-1.5 rounded-pill border border-line px-2 py-0.5 text-label font-medium ${
            detail.holidayName ? "bg-holiday/18 text-holiday" : "bg-weekoff/18 text-ink2"
          }`}
        >
          <span aria-hidden="true">{detail.holidayName ? "F" : "W"}</span>
          {detail.holidayName ?? "Week off"}
        </p>
      )}

      {/* The headline, in the calendar's own terms: the rate over the split. */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="rounded-card border border-line bg-raised p-4">
          <div className="flex items-baseline justify-between gap-3">
            <span className="tnum text-kpi text-ink">{rate === null ? "—" : `${rate}%`}</span>
            <span className="tnum text-body text-ink2">
              <span className="font-semibold text-ink">{attended}</span> of {expected} came in
            </span>
          </div>
          <div className="mt-3">
            <SplitBar
              tall
              day={{
                date: detail.date,
                present: summary.present,
                halfDay: summary.halfDay,
                absent: summary.absent,
                leave: summary.leave,
                isWeekOff: false,
                holidayName: null,
              }}
            />
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line/60 sm:grid-cols-4">
          <Cell label="Present" value={summary.present} ink="text-present" />
          <Cell label="Half day" value={summary.halfDay} ink="text-half" />
          <Cell label="Absent" value={summary.absent} ink="text-absent" />
          <Cell label="Leave" value={summary.leave} ink="text-leave" />
          {money && (
            <div className="col-span-2 bg-surface p-3 sm:col-span-4">
              <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">
                Payable for the day
              </dt>
              <dd className="tnum mt-1 text-h1 font-semibold text-ink">
                {formatMoney(summary.payable)}
              </dd>
            </div>
          )}
        </dl>
      </div>

      {/* The people, in the group their day put them in. */}
      {groups.length === 0 ? (
        <p className="mt-5 text-body text-ink2">Nobody is on the roster yet.</p>
      ) : (
        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          {groups.map((group) => (
            <section key={group.key} aria-labelledby={`day-group-${group.key}`}>
              <h3
                id={`day-group-${group.key}`}
                className="flex items-baseline justify-between border-b border-line pb-2 font-display text-body font-semibold uppercase tracking-wide text-brand-ink"
              >
                {group.label}
                <span className="tnum font-mono text-label font-medium text-ink3">
                  {group.members.length}
                </span>
              </h3>
              <MemberList
                members={group.members}
                detail={detail}
                timezone={timezone}
                money={money}
              />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

/** How many people a group lists before it folds; the rest unfold a page at a time. */
const GROUP_PAGE = 50;

/**
 * One group's people, folded past fifty.
 *
 * The day endpoint returns every member of the company — the file's own header notes
 * "a roster of a hundred thousand rows" — and this used to draw all of them. Nobody
 * reads that far down; the heading already carries the count, and the button unfolds
 * the list for whoever wants it.
 */
function MemberList({
  members,
  detail,
  timezone,
  money,
}: {
  members: DayDetail["members"];
  detail: DayDetail;
  timezone: string;
  money: boolean;
}) {
  const [shown, setShown] = useState(GROUP_PAGE);
  const visible = members.slice(0, shown);
  return (
    <>
      <ul className="divide-y divide-line">
        {visible.map((member) => {
          const chip = chipFor(member, detail);
          return (
            <li key={member.id} className="flex items-center justify-between gap-4 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-body font-medium text-ink">{member.name}</p>
                <p className="text-label text-ink3">
                  {member.employeeCode ?? "—"}
                  {member.department ? ` · ${member.department}` : ""}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-pill px-2 py-0.5 text-label font-medium ${chip.tone}`}
                >
                  <span aria-hidden="true" className="font-semibold">
                    {chip.letter}
                  </span>
                  {chip.label}
                </span>
                {(member.firstIn || (money && member.earned)) && (
                  <p className="tnum mt-1 text-label text-ink3">
                    {member.firstIn ? formatTime(member.firstIn, timezone) : ""}
                    {member.lastOut ? ` → ${formatTime(member.lastOut, timezone)}` : ""}
                    {money && member.earned
                      ? `${member.firstIn ? " · " : ""}${formatMoney(member.earned)}`
                      : ""}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {members.length > shown && (
        <button
          type="button"
          onClick={() => setShown((n) => n + GROUP_PAGE)}
          className="btn btn-secondary btn-sm mt-3"
        >
          Show {Math.min(GROUP_PAGE, members.length - shown)} more
        </button>
      )}
    </>
  );
}

function Cell({ label, value, ink }: { label: string; value: number; ink: string }) {
  return (
    <div className="bg-surface p-3">
      <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">{label}</dt>
      <dd className={`tnum mt-1 text-h1 font-semibold ${ink}`}>{value}</dd>
    </div>
  );
}

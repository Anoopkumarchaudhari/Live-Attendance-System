"use client";

import Link from "next/link";
import { useApi, formatTime } from "../../../lib/useApi";
import { Skeleton } from "../../ui/primitives";

/**
 * The two short lists of people on the owner's dashboard: who has just arrived, and who
 * is doing best this month. Each ends in the screen that holds the whole list.
 */

export interface LatestArrival {
  id: string;
  name: string;
  department: string | null;
  firstIn: string;
  isLate: boolean;
}

/** "Priya Nair" → "PN". The first and last word, as the rest of the console does it. */
function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = words[0]?.[0] ?? "";
  const last = words.length > 1 ? (words[words.length - 1]?.[0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

function Avatar({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-pill bg-brand-wash text-label font-semibold text-brand-ink"
    >
      {initials(name)}
    </span>
  );
}

function More({ href, children }: { href: "/owner/live" | "/owner/leaderboard"; children: string }) {
  return (
    <Link
      href={href}
      className="mt-3 inline-flex min-h-[44px] items-center text-label text-brand-ink hover:underline"
    >
      {children}
      <span aria-hidden="true">&nbsp;›</span>
    </Link>
  );
}

/** The last few check-ins, newest first, each marked on time or late. */
export function LatestArrivals({
  people,
  timezone,
  canOpenLive,
}: {
  people: readonly LatestArrival[];
  timezone: string;
  canOpenLive: boolean;
}) {
  return (
    <>
      {people.length === 0 ? (
        <p className="py-2 text-body text-ink3">Nobody has checked in yet today.</p>
      ) : (
        <ul className="divide-y divide-line/60">
          {people.map((person) => (
            <li key={person.id} className="flex items-center gap-3 py-2">
              <Avatar name={person.name} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium text-ink">
                  {person.name}
                </span>
                <span className="block truncate text-label font-normal text-ink3">
                  {person.department ?? "No department"}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="tnum block text-label text-ink2">
                  {formatTime(person.firstIn, timezone)}
                </span>
                <span
                  className={`inline-block rounded-pill px-2 text-[11px] font-medium ${
                    person.isLate
                      ? "bg-half-soft/18 text-half"
                      : "bg-present-soft/18 text-present"
                  }`}
                >
                  {person.isLate ? "Late" : "On time"}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {canOpenLive && <More href="/owner/live">See everyone on Live</More>}
    </>
  );
}

interface Ranked {
  userId: string;
  name: string;
  department: string | null;
  score: number | null;
  ranked: boolean;
}

/**
 * The first five on the leaderboard for the month on screen.
 *
 * ITS OWN REQUEST, AND ONCE. The ranking reads a month of the whole roster, so it is
 * asked for when the month is opened and not on the thirty-second refresh beside it; and
 * it is the Leaderboard's own answer, cut short by the server, so the two screens cannot
 * name different people.
 */
export function TopFive({ month }: { month: string }) {
  const { data, error } = useApi<{ rows: Ranked[] }>(
    `/owner/leaderboard?month=${month}&top=5`,
    { silent: true },
  );

  if (error && !data) {
    return <p className="py-2 text-body text-ink3">The ranking could not be loaded just now.</p>;
  }
  if (!data) {
    return (
      <div className="space-y-3" aria-busy="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-10" />
        ))}
        <span role="status" className="sr-only">
          Loading the ranking…
        </span>
      </div>
    );
  }
  return <TopList rows={data.rows} />;
}

/** The list on its own, so the gallery can draw it without a server. */
export function TopList({ rows }: { rows: readonly Ranked[] }) {
  const ranked = rows.filter((row) => row.ranked && row.score !== null);
  return (
    <>
      {ranked.length === 0 ? (
        <p className="py-2 text-body text-ink3">
          Nobody is ranked yet. The list starts once staff have a few days on record.
        </p>
      ) : (
        <ol className="space-y-3">
          {ranked.map((row, index) => (
            <li key={row.userId} className="flex items-center gap-3">
              <span className="tnum w-4 shrink-0 text-right text-label text-ink3">
                {index + 1}
              </span>
              <Avatar name={row.name} />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-body font-medium text-ink">{row.name}</span>
                  <span className="tnum shrink-0 text-label font-semibold text-ink">
                    {Math.round(row.score ?? 0)}
                    <span className="font-normal text-ink3"> / 100</span>
                  </span>
                </span>
                <span
                  aria-hidden="true"
                  className="mt-1 block h-2 overflow-hidden rounded-pill bg-line/40"
                >
                  <span
                    className="block h-full rounded-pill bg-brand"
                    style={{ width: `${Math.min(100, Math.max(0, row.score ?? 0))}%` }}
                  />
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
      <More href="/owner/leaderboard">Open the leaderboard</More>
    </>
  );
}

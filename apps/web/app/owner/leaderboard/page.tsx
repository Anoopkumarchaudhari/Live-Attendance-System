'use client';

import { useState } from 'react';
import { Avatar } from '../../../components/console/Avatar';
import { Drawer } from '../../../components/ui/Drawer';
import { Button } from '../../../components/ui/primitives';
import { useAlert } from '../../../components/ui/AlertDialog';
import { authedFetch, useApi } from '../../../lib/useApi';
import { formatDate, formatWorkedHours } from '../../../lib/dates';

/**
 * §8 Leaderboard — the month, ranked, and the record of who was recognised for it.
 *
 * A PODIUM AND THREE COLUMNS. The table this replaced showed the score, its three
 * components, the average day and four day-counts on every row — nine numbers per person,
 * which is a spreadsheet rather than a result. Nobody reads a leaderboard to audit it;
 * they read it to see who won, and the audit is what they want SECOND, about one person,
 * once they have a reason to ask.
 *
 * So: the top three on a podium, everyone else as rank, ID, name, score — and the whole
 * working behind a click on any row. Nothing was removed, it moved.
 *
 * THE PODIUM IS 2-1-3, tallest in the middle, because that is what a podium is. Reading
 * order and visual weight disagree there on purpose: the eye goes to the middle first,
 * which is the answer to the question the page was opened with.
 *
 * THE RANKING IS LIVE; THE AWARD IS A RECORD. Attendance for July can still change in
 * August, so the table recomputes each time it is opened, while an award keeps the score
 * it was given with. See 0020.
 */

interface Row {
  userId: string;
  name: string;
  employeeCode: string | null;
  department: string | null;
  expectedDays: number;
  presentDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  lateDays: number;
  workedMinutes: number;
  averageMinutes: number;
  score: number | null;
  parts: { attendance: number; punctuality: number; hours: number };
  rank: number | null;
  ranked: boolean;
  /**
   * A short-lived signed link, and only for the three on the podium — the server signs
   * nothing for the rest, because a list of IDs and scores has nowhere to show a face.
   * Null for everybody else, and for anyone with no photo on file.
   */
  photoUrl: string | null;
}

interface Award {
  id: string;
  month: string;
  title: string;
  note: string | null;
  score: number | null;
  userId: string;
  name: string;
  awardedAt: string;
  awardedBy: string;
}

interface Payload {
  month: string;
  period: { from: string; to: string };
  fullDayMinutes: number;
  minRankedDays: number;
  weights: { attendance: number; punctuality: number; hours: number };
  rows: Row[];
  awards: Award[];
}

/** '2026-08' -> 'August 2026'. The heading of a monthly thing should read as a month. */
function monthLabel(month: string): string {
  const [year, index] = month.split('-');
  const names = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  return `${names[Number(index) - 1] ?? month} ${year}`;
}

export default function LeaderboardPage() {
  const [month, setMonth] = useState<string | null>(null);
  const { data, error, loading, reload } = useApi<Payload>(
    month ? `/owner/leaderboard?month=${month}` : '/owner/leaderboard',
  );
  /** Whose overview is open. One person at a time — it is a detail view, not a filter. */
  const [inspecting, setInspecting] = useState<Row | null>(null);

  if (loading && !data) return <p className="text-body text-ink3">Loading…</p>;
  if (error)
    return (
      <p role="alert" className="text-body text-leave">
        {error}
      </p>
    );
  if (!data) return null;

  const shown = month ?? data.month;
  const awardsThisMonth = data.awards.filter((a) => a.month === shown);

  const ranked = data.rows.filter((row) => row.ranked);
  const podium = ranked.slice(0, 3);
  const rest = data.rows.filter((row) => !podium.includes(row));

  return (
    /*
     * `relative` so the page-wide celebration below can be `absolute inset-0 -z-10`
     * against THIS box rather than the viewport — it should span the page and scroll with
     * it, not sit still behind a moving page.
     */
    <div className="relative space-y-6">
      {/* Behind everything, including the cards. See Celebration for why not on top. */}
      <Celebration spread="page" />

      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-ink">
            Leaderboard
          </h1>
          <p className="mt-1 text-body text-ink2">
            {monthLabel(shown)} · press anybody to see how their score was made up.
          </p>
        </div>

        <label className="block w-[11rem]">
          <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
            Month
          </span>
          <input
            type="month"
            value={shown}
            onChange={(event) => setMonth(event.target.value)}
            className="mt-1 h-11 w-full border border-line bg-surface px-3 text-body text-ink"
          />
        </label>
      </header>

      {podium.length > 0 && <Podium rows={podium} onPick={setInspecting} />}

      {awardsThisMonth.length > 0 && (
        <section className="border-l-4 border-gold bg-surface p-4">
          <h2 className="font-display text-body font-semibold uppercase tracking-wide text-ink">
            Awarded this month
          </h2>
          <ul className="mt-2 space-y-2">
            {awardsThisMonth.map((award) => (
              <li key={award.id} className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-display text-h1 font-bold text-gold">{award.name}</span>
                <span className="text-body text-ink2">{award.title}</span>
                {award.score !== null && (
                  <span className="tnum text-label text-ink3">
                    scored {award.score} at the time
                  </span>
                )}
                {award.note && (
                  <span className="block w-full text-label italic text-ink3">{award.note}</span>
                )}
                <WithdrawButton id={award.id} onDone={reload} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {/*
        THREE COLUMNS. Rank, who, score — the whole of what a list like this is for. Every
        other figure is one press away, which is where it belongs: it answers a question
        about ONE person that nobody has asked yet.
      */}
      <div className="overflow-hidden rounded-card border border-line bg-surface">
        <table className="w-full text-body">
          <thead className="bg-raised text-left text-label uppercase tracking-[0.04em] text-ink3">
            <tr>
              <th scope="col" className="w-16 px-4 py-3 font-medium">#</th>
              <th scope="col" className="w-32 px-4 py-3 font-medium">ID</th>
              <th scope="col" className="px-4 py-3 font-medium">Name</th>
              <th scope="col" className="px-4 py-3 text-right font-medium">Score</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rest.map((row) => (
              <tr
                key={row.userId}
                /*
                 * The whole ROW is the control, not a button in a fourth column: the
                 * target is then the full width of the table on a phone, and there is
                 * nothing to hunt for. `cursor-pointer` because a <tr> gives no hint by
                 * itself that it can be pressed.
                 */
                onClick={() => setInspecting(row)}
                className={`cursor-pointer transition-colors duration-micro hover:bg-raised ${
                  row.ranked ? '' : 'opacity-60'
                }`}
              >
                <td className="tnum px-4 py-3 text-ink3">{row.rank ?? '—'}</td>
                <td className="px-4 py-3 font-mono text-mono text-ink3">
                  {row.employeeCode ?? '—'}
                </td>
                <td className="px-4 py-3">
                  <span className="font-medium text-ink">{row.name}</span>
                  {!row.ranked && (
                    <span className="block text-label text-ink3">
                      {/* Listed rather than hidden: an owner hunting for a new joiner
                          who is missing entirely concludes the page is broken. */}
                      Too few working days this month to rank fairly (needs{' '}
                      {data.minRankedDays})
                    </span>
                  )}
                </td>
                <td className="tnum px-4 py-3 text-right text-h2 font-semibold text-ink">
                  {row.score ?? '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {data.rows.length === 0 && (
          <p className="px-4 py-6 text-body text-ink3">
            Nothing recorded for {monthLabel(shown)} yet.
          </p>
        )}
      </div>

      {data.awards.length > awardsThisMonth.length && (
        <section>
          <h2 className="font-display text-body font-semibold uppercase tracking-wide text-ink">
            Previous months
          </h2>
          <ul className="mt-2 divide-y divide-line border-y border-line">
            {data.awards
              .filter((a) => a.month !== shown)
              .map((award) => (
                <li key={award.id} className="flex flex-wrap items-baseline gap-x-3 py-2">
                  <span className="tnum text-label text-ink3">{monthLabel(award.month)}</span>
                  <span className="font-medium text-gold">{award.name}</span>
                  <span className="text-label text-ink3">{award.title}</span>
                  <span className="ml-auto text-label text-ink3">
                    given by {award.awardedBy} on {formatDate(award.awardedAt)}
                  </span>
                </li>
              ))}
          </ul>
        </section>
      )}

      <OverviewDrawer
        // Keyed so the award form reseeds per person — a useState initialiser runs once
        // per mount, and without this the second person opened holds the first's title.
        key={inspecting?.userId ?? 'none'}
        row={inspecting}
        month={shown}
        weights={data.weights}
        fullDayMinutes={data.fullDayMinutes}
        onClose={() => setInspecting(null)}
        onSaved={() => {
          setInspecting(null);
          reload();
        }}
      />
    </div>
  );
}

/**
 * The top three, on a podium.
 *
 * 2 · 1 · 3, TALLEST IN THE MIDDLE, because that is what a podium is — and because it is
 * what the note at the top of this file has always said this section was. It stopped
 * being true when the three were given a drift: an ambient physics loop bounced them
 * around the box, so within a second of loading, first place could be anywhere and the
 * arrangement said nothing about rank at all. A viewer's own screenshot showed 1, 2 and
 * 3 strung left to right at three unrelated heights, which is the arrangement of nothing.
 *
 * THE DRIFT IS GONE, with its collision solver and its rAF loop. It was careful work —
 * clamped deltas, overlap separation, elastic exchange along the normal — and none of
 * that mattered next to the fact that it was actively destroying the one thing the
 * section exists to communicate. A layout that encodes rank cannot also be random.
 *
 * WHAT STILL CARRIES RANK, so the height is reinforcement rather than the only signal:
 * the medal, the ring colour, the order left to right, and the accessible name on each
 * button. Height alone would be invisible to a screen reader and to anyone who cannot
 * tell gold from bronze.
 *
 * FEWER THAN THREE still works. A company with two ranked employees gets 2 · 1, one gets
 * a single centred portrait — the order is built by pulling ranks out of a sorted list
 * rather than by assuming three of them exist.
 */
function Podium({ rows, onPick }: { rows: Row[]; onPick: (row: Row) => void }) {
  const RING: Record<number, string> = {
    1: 'ring-gold',
    2: 'ring-silver',
    3: 'ring-bronze',
  };
  const MEDAL: Record<number, string> = {
    1: 'bg-gold text-canvas',
    2: 'bg-silver text-canvas',
    3: 'bg-bronze text-canvas',
  };

  /**
   * How far each place stands above the baseline. First is highest; the gap between
   * second and third is smaller than the gap to first, which is how a real podium is
   * built — the step up to the winner is the one worth seeing across a room.
   */
  const LIFT: Record<number, string> = {
    1: 'mb-10 sm:mb-12',
    2: 'mb-4 sm:mb-5',
    3: 'mb-0',
  };

  /*
   * Sorted by rank first, because `rows` arrives in whatever order the server ranked it
   * and the arrangement below indexes into places rather than into positions. Then
   * second, first, third — the podium order — with anything missing dropped.
   */
  const byRank = [...rows].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
  const arranged = [byRank[1], byRank[0], byRank[2]].filter(
    (row): row is Row => Boolean(row),
  );

  return (
    <section
      aria-label="Top three"
      className="relative overflow-hidden rounded-card border border-line bg-gradient-to-b from-brand-wash to-surface"
    >
      <Celebration />

      {/*
        `items-end` is what makes the lifts above read as a podium: every column sits on
        one baseline and the bottom margin is how far it stands off it. Aligned any other
        way, three different margins would just be three different gaps.
      */}
      <div className="relative flex h-52 items-end justify-center gap-2 px-4 pb-6 sm:h-60 sm:gap-6">
        {arranged.map((row, index) => {
          const place = row.rank ?? index + 1;
          return (
            <button
              key={row.userId}
              type="button"
              onClick={() => onPick(row)}
              className={`flex w-24 flex-col items-center gap-1 sm:w-28 ${LIFT[place] ?? ''}`}
              aria-label={`${row.name}, rank ${place}, scored ${row.score}. Press for details.`}
            >
              <span className="relative">
                <span
                  className={`inline-flex rounded-pill ring-4 ring-offset-2 ring-offset-surface transition-transform duration-base ease-out hover:scale-105 ${RING[place]}`}
                >
                  <span className="overflow-hidden rounded-pill">
                    <Avatar src={row.photoUrl} name={row.name} size="lg" />
                  </span>
                </span>

                <span
                  className={`tnum absolute -bottom-1 -right-1 flex h-7 w-7 items-center justify-center rounded-pill font-display text-body font-bold shadow-card ${MEDAL[place]}`}
                >
                  {place}
                </span>
              </span>

              <span className="w-full truncate text-center text-label font-medium text-ink">
                {row.name}
              </span>
              <span className="tnum font-display text-body font-bold text-ink">
                {row.score}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/**
 * Falling petals and rising balloons.
 *
 * TWO PLACES, ONE COMPONENT. `box` is the dense burst inside the podium; `page` is a
 * thinner scattering across the whole screen behind everything else. The counts and the
 * speeds differ, the shapes do not — two components drawing petals would be two petals to
 * keep in step.
 *
 * THE PAGE LAYER SITS BEHIND THE CONTENT, at `-z-10` under a `relative` page wrapper.
 * That is deliberate and it is the whole trick: a full-page layer painted ON TOP would
 * put drifting shapes over a table of names and scores, which is unreadable and, worse,
 * looks like a rendering fault. Behind the cards, the petals show through the gutters and
 * the gaps between sections — present everywhere, in the way nowhere.
 *
 * FIXED ARRAYS, NOT RANDOM. `Math.random()` would place them differently on the server
 * and the client and hydrate as a mismatch, which React resolves by throwing the markup
 * away. These offsets are chosen to look unpatterned rather than being unpatterned.
 *
 * Every element is `aria-hidden` and `pointer-events-none` — decoration must never be in
 * the way of the thing it decorates, nor in a screen reader's path through it — and the
 * whole layer is `print:hidden` and `motion-reduce:hidden`.
 */
function Celebration({ spread = 'box' }: { spread?: 'box' | 'page' }) {
  const page = spread === 'page';

  /*
   * The page layer is slower and fainter as well as wider. At the box's speed and
   * opacity, twenty petals crossing a whole screen stop being ambient and start being
   * the thing you are looking at while trying to read a table.
   */
  const petals = page
    ? [
        { left: '2%', delay: '0s', duration: '17s', tint: 'bg-leave-soft' },
        { left: '9%', delay: '5.2s', duration: '21s', tint: 'bg-gold' },
        { left: '17%', delay: '2.1s', duration: '19s', tint: 'bg-holiday' },
        { left: '24%', delay: '8.4s', duration: '23s', tint: 'bg-present-soft' },
        { left: '33%', delay: '1.3s', duration: '18s', tint: 'bg-gold' },
        { left: '41%', delay: '6.7s', duration: '22s', tint: 'bg-leave-soft' },
        { left: '49%', delay: '3.4s', duration: '20s', tint: 'bg-holiday' },
        { left: '58%', delay: '9.1s', duration: '17.5s', tint: 'bg-gold' },
        { left: '66%', delay: '4.6s', duration: '21.5s', tint: 'bg-present-soft' },
        { left: '74%', delay: '0.8s', duration: '19.5s', tint: 'bg-leave-soft' },
        { left: '83%', delay: '7.3s', duration: '23.5s', tint: 'bg-holiday' },
        { left: '91%', delay: '2.8s', duration: '18.5s', tint: 'bg-gold' },
        { left: '97%', delay: '10.2s', duration: '20.5s', tint: 'bg-leave-soft' },
      ]
    : [
        { left: '4%', delay: '0s', duration: '9s', tint: 'bg-leave-soft' },
        { left: '13%', delay: '2.4s', duration: '11s', tint: 'bg-gold' },
        { left: '25%', delay: '1.1s', duration: '10s', tint: 'bg-holiday' },
        { left: '36%', delay: '3.6s', duration: '12s', tint: 'bg-leave-soft' },
        { left: '47%', delay: '0.6s', duration: '9.5s', tint: 'bg-gold' },
        { left: '58%', delay: '4.2s', duration: '11.5s', tint: 'bg-present-soft' },
        { left: '69%', delay: '2.9s', duration: '10.5s', tint: 'bg-holiday' },
        { left: '80%', delay: '1.7s', duration: '12.5s', tint: 'bg-gold' },
        { left: '90%', delay: '5.1s', duration: '9.8s', tint: 'bg-leave-soft' },
        { left: '96%', delay: '3.1s', duration: '11.2s', tint: 'bg-present-soft' },
      ];

  const balloons = page
    ? [
        { left: '5%', delay: '0s', duration: '26s', tint: 'bg-leave-soft' },
        { left: '21%', delay: '9s', duration: '31s', tint: 'bg-brand' },
        { left: '38%', delay: '4s', duration: '28s', tint: 'bg-gold' },
        { left: '55%', delay: '14s', duration: '33s', tint: 'bg-present-soft' },
        { left: '71%', delay: '6s', duration: '29s', tint: 'bg-holiday' },
        { left: '88%', delay: '18s', duration: '35s', tint: 'bg-brand' },
        { left: '96%', delay: '11s', duration: '30s', tint: 'bg-leave-soft' },
      ]
    : [
        { left: '3%', delay: '0s', duration: '14s', tint: 'bg-leave-soft' },
        { left: '16%', delay: '5s', duration: '17s', tint: 'bg-brand' },
        { left: '30%', delay: '9s', duration: '16s', tint: 'bg-holiday' },
        { left: '70%', delay: '3s', duration: '18s', tint: 'bg-gold' },
        { left: '84%', delay: '2s', duration: '15s', tint: 'bg-present-soft' },
        { left: '95%', delay: '7s', duration: '19s', tint: 'bg-brand' },
      ];

  const petalSize = page ? 'h-3 w-3' : 'h-2.5 w-2.5';
  const balloonSize = page ? 'h-8 w-6' : 'h-6 w-5';
  const fade = page ? 'opacity-45' : '';

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none overflow-hidden print:hidden ${
        page ? 'absolute inset-0 -z-10' : 'absolute inset-0'
      } ${fade}`}
    >
      {petals.map((petal) => (
        <span
          key={`petal-${petal.left}`}
          /*
           * Two opposite corners rounded and two square: that reads as a leaf at this
           * size, where a circle reads as a dot and a square reads as a glitch.
           */
          className={`absolute top-0 rounded-[50%_0_50%_0] opacity-0 motion-reduce:hidden ${petalSize} ${petal.tint}`}
          style={{
            left: petal.left,
            animation: `petal-fall ${petal.duration} linear ${petal.delay} infinite`,
          }}
        />
      ))}

      {balloons.map((balloon) => (
        <span
          key={`balloon-${balloon.left}`}
          className="absolute bottom-0 opacity-0 motion-reduce:hidden"
          style={{
            left: balloon.left,
            animation: `balloon-rise ${balloon.duration} ease-in-out ${balloon.delay} infinite`,
          }}
        >
          {/* An egg rather than a circle, and the string is what stops a rounded blob
              from reading as a bubble. */}
          <span
            className={`block rounded-[50%_50%_50%_50%/60%_60%_40%_40%] ${balloonSize} ${balloon.tint}`}
          />
          <span className="mx-auto block h-6 w-px bg-line" />
        </span>
      ))}
    </div>
  );
}

/**
 * One person's month, and the button that turns it into an award.
 *
 * THIS IS WHERE THE WORKING LIVES now that the table is three columns. It is the same
 * numbers as before, on the screen where somebody has actually asked about this person —
 * which is the only moment they mean anything.
 */
function OverviewDrawer({
  row,
  month,
  weights,
  fullDayMinutes,
  onClose,
  onSaved,
}: {
  row: Row | null;
  month: string;
  weights: { attendance: number; punctuality: number; hours: number };
  fullDayMinutes: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState('Employee of the month');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const give = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!row) return;
    setSaving(true);
    await alert.run(async () => {
      await authedFetch('/owner/leaderboard/awards', {
        method: 'POST',
        body: {
          month,
          userId: row.userId,
          title,
          ...(note ? { note } : {}),
          // Stored WITH the award and never recomputed — the figure that was on screen
          // when the decision was made, so it reads in context a year later.
          ...(row.score !== null ? { score: row.score } : {}),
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
      title={row ? row.name : ''}
      footer={
        row?.ranked ? (
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={onClose}>
              Close
            </Button>
            <Button
              type="submit"
              form="award-form"
              className="flex-1"
              disabled={saving || title.trim().length < 2}
              disabledReason={saving ? 'Saving…' : 'Give the award a name.'}
            >
              {saving ? 'Saving…' : 'Give the award'}
            </Button>
          </div>
        ) : (
          <Button variant="secondary" className="w-full" onClick={onClose}>
            Close
          </Button>
        )
      }
    >
      {row && (
        <div className="space-y-5">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-body text-ink2">
              {row.employeeCode ?? 'No ID'}
              {row.department ? ` · ${row.department}` : ''}
            </p>
            <p className="tnum font-display text-3xl font-bold text-ink">
              {row.score ?? '—'}
            </p>
          </div>

          {/*
            THE WORKING, stated as a sum. Each part is out of 100 and carries the weight
            it was multiplied by, so the total above can be checked by hand — which is the
            difference between a score somebody accepts and one they argue with.
          */}
          <section>
            <h3 className="font-display text-body font-semibold uppercase tracking-wide text-ink">
              How the score was made up
            </h3>
            <dl className="mt-2 divide-y divide-line border-y border-line">
              {(
                [
                  ['Attendance', row.parts.attendance, weights.attendance,
                   'Days worked against days expected. A half day counts as half.'],
                  ['Punctuality', row.parts.punctuality, weights.punctuality,
                   'Days that started before the half-day cutoff, out of days worked.'],
                  ['Hours', row.parts.hours, weights.hours,
                   `Average day against a full day (${formatWorkedHours(fullDayMinutes)}). Capped, so overtime does not add.`],
                ] as const
              ).map(([label, value, weight, why]) => (
                <div key={label} className="py-2">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-body text-ink">
                      {label}{' '}
                      <span className="text-label text-ink3">× {weight}%</span>
                    </dt>
                    <dd className="tnum text-body font-medium text-ink">{value}</dd>
                  </div>
                  <p className="text-label text-ink3">{why}</p>
                </div>
              ))}
            </dl>
          </section>

          <section>
            <h3 className="font-display text-body font-semibold uppercase tracking-wide text-ink">
              The month
            </h3>
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-body sm:grid-cols-3">
              <Stat label="Expected" value={String(row.expectedDays)} />
              <Stat label="Present" value={String(row.presentDays)} />
              <Stat label="Half days" value={String(row.halfDays)} />
              <Stat label="Absent" value={String(row.absentDays)} />
              <Stat label="Leave" value={String(row.leaveDays)} />
              <Stat label="Late starts" value={String(row.lateDays)} />
              <Stat label="Average day" value={formatWorkedHours(row.averageMinutes)} />
              <Stat label="Total worked" value={formatWorkedHours(row.workedMinutes)} />
            </dl>
            <p className="mt-2 text-label text-ink3">
              {/* The fairness rules, on the screen where somebody is deciding — not in a
                  help page nobody opens while holding an award in their head. */}
              Approved leave is taken out of the expected days rather than counted
              against them.
            </p>
          </section>

          {row.ranked ? (
            <form id="award-form" onSubmit={give} className="space-y-3 border-t border-line pt-4">
              <label className="block">
                <span className="mb-1 block text-label font-medium text-ink2">Award</span>
                <input
                  required
                  minLength={2}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  className="h-11 w-full border border-line bg-raised px-3 text-body text-ink"
                />
                <span className="mt-1 block text-label text-ink3">
                  One winner per award per month. Change the name to run a second one
                  alongside it.
                </span>
              </label>

              <label className="block">
                <span className="mb-1 block text-label font-medium text-ink2">
                  Note (optional)
                </span>
                <textarea
                  rows={3}
                  maxLength={500}
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder="Covered two shifts during the shutdown."
                  className="w-full border border-line bg-raised px-3 py-2 text-body text-ink"
                />
              </label>
            </form>
          ) : (
            <p className="border-t border-line pt-4 text-body text-ink3">
              Not ranked this month — too few working days for a score to mean anything,
              so there is nothing to award against.
            </p>
          )}
        </div>
      )}
    </Drawer>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-label uppercase tracking-[0.04em] text-ink3">{label}</dt>
      <dd className="tnum text-body text-ink">{value}</dd>
    </div>
  );
}

function WithdrawButton({ id, onDone }: { id: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const alert = useAlert();

  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      disabled={busy}
      onClick={() => {
        void (async () => {
          setBusy(true);
          await alert.run(async () => {
            await authedFetch(`/owner/leaderboard/awards/${id}`, { method: 'DELETE' });
            onDone();
          });
          setBusy(false);
        })();
      }}
    >
      {busy ? 'Removing…' : 'Withdraw'}
    </button>
  );
}

'use client';

import { useState } from 'react';
import { Avatar } from '../../../components/console/Avatar';
import { Drawer } from '../../../components/ui/Drawer';
import { Button, ErrorNote, ListSkeleton } from '../../../components/ui/primitives';
import { CONTROL, CONTROL_BARE } from '../../../components/ui/Form';
import { isMonthValue } from '../../../components/console/PeriodFilter';
import { useAlert } from '../../../components/ui/AlertDialog';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import { authedFetch, useApi } from '../../../lib/useApi';
import { formatDate, formatWorkedHours } from '../../../lib/dates';
import {
  countUp,
  easeOutBack,
  easeOutCubic,
  progress,
  useRevealClock,
} from '../../../lib/reveal';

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

/**
 * HOW FAST THE WHOLE THING PLAYS. 1 is the tuned default; 2 is twice as fast, 0.5 half.
 *
 * One number rather than a pass over every duration below, which is the entire reason
 * the reveal is driven by a clock instead of by timers. The schedule is written in
 * seconds of TIMELINE time; the clock multiplies wall-clock seconds by this on the way
 * in, so nothing in `SCHEDULE` moves when it changes.
 */
const SPEED = 1;

/**
 * The reveal, as times rather than as steps.
 *
 * THE ORDER IS LAST PLACE FIRST, which is the whole idea: a leaderboard that paints top
 * to bottom has told you the answer in its first frame and the remaining eighteen
 * seconds are decoration. Counting up from the bottom means the one name everybody
 * opened the page for is the last thing to arrive.
 *
 * THE PODIUM IS DELIBERATELY SLOWER than the table — three seconds a place against one
 * and a half a row. The gap is the drama; the table is the queue leading up to it.
 *
 * Every number is a second of timeline time. Nothing here reads the wall clock.
 */
const SCHEDULE = {
  /** Title in, panels in — empty ones, so the shape of the page is settled before it fills. */
  headerIn: 1.5,

  /** The last table row (rank 4) lands here; the ones below it work backwards from it. */
  tableLast: 6.5,
  /** Gap between consecutive rows, compressed on a long list. See `rowRevealAt`. */
  tableStep: 1.5,
  rowSlide: 0.55,
  rowCount: 0.9,
  /** How far a row travels on its way in, in pixels. Up, so the list builds upward. */
  rowRise: 26,

  /** Rank 3, then 2, then 1 — three seconds apart. Keyed by PLACE, not by index. */
  podium: { 3: 8, 2: 11, 1: 14 } as Record<number, number>,
  podiumPop: 0.6,
  podiumBar: 1,
  podiumCount: 1.2,

  winner: 15.7,
  confetti: 3,

  /** The clock stops here. Winner label + confetti + a beat = 19s. */
  total: 19,
} as const;

/**
 * When row `index` of the table appears, counting from rank 4 at index 0.
 *
 * BACKWARDS FROM `tableLast`, not forwards from the start, so that whatever the size of
 * the company the row immediately below the podium always lands in the same place — with
 * a beat of silence before rank 3 begins. Forwards, a four-person list would finish early
 * and leave a hole, and a forty-person one would run straight into the podium.
 *
 * THE STEP COMPRESSES ON A LONG LIST for the same reason. At a fixed 1.5s, a company of
 * eighty would take two minutes to reach the podium, which is not suspense, it is a
 * screensaver. The whole table is fitted into the window between the header settling and
 * `tableLast`; at four rows that works out to exactly the 1.5s the design asks for, and
 * past about five it becomes a cascade instead of a queue.
 */
function rowRevealAt(index: number, count: number): number {
  const window = SCHEDULE.tableLast - SCHEDULE.headerIn;
  const step = count > 1 ? Math.min(SCHEDULE.tableStep, window / (count - 1)) : 0;
  // Clamped so a very long list piles up at the start rather than running before the
  // table header it is supposed to be filling.
  return Math.max(SCHEDULE.headerIn, SCHEDULE.tableLast - index * step);
}

export default function LeaderboardPage() {
  const [month, setMonth] = useState<string | null>(null);
  const { data, error, loading, reload } = useApi<Payload>(
    month ? `/owner/leaderboard?month=${month}` : '/owner/leaderboard',
  );
  /** Whose overview is open. One person at a time — it is a detail view, not a filter. */
  const [inspecting, setInspecting] = useState<Row | null>(null);

  /**
   * KEYED ON THE MONTH, AND ONLY ONCE ITS DATA HAS LANDED.
   *
   * A `null` key HOLDS the clock wherever it is rather than resetting it, and both ends
   * of that matter. On first load it holds at zero, so nothing is revealed to an empty
   * page. On a month change it holds the previous month's finished frame while the new
   * request is in flight — start the run on the picker's change event instead and a slow
   * network reveals the OLD month's ranks one at a time under the NEW month's heading.
   *
   * `reload()` after giving an award deliberately does NOT replay: the month has not
   * changed, and nineteen seconds of ceremony after a form submit is a punishment rather
   * than a flourish. That is what the Replay button is for.
   */
  const { t, replay, finish } = useRevealClock(
    data && !loading ? (month ?? data.month) : null,
    SCHEDULE.total,
    SPEED,
  );

  if (loading && !data) {
    return <ListSkeleton rows={4} rowClassName="h-24" label="Loading the leaderboard…" />;
  }
  if (error && !data) return <ErrorNote message={error} onRetry={reload} retrying={loading} />;
  if (!data) return null;

  const shown = month ?? data.month;
  const awardsThisMonth = data.awards.filter((a) => a.month === shown);

  const ranked = data.rows.filter((row) => row.ranked);
  const podium = ranked.slice(0, 3);
  const rest = data.rows.filter((row) => !podium.includes(row));

  /** 0 → 1 over the opening beat. The title, the empty podium panel, the empty table. */
  const opening = easeOutCubic(progress(t, 0, SCHEDULE.headerIn));
  /** The awards note names the winner, so it waits for the winner. */
  const awardsIn = easeOutCubic(progress(t, SCHEDULE.winner, 0.5));

  return (
    /*
     * `relative` so the page-wide celebration below can be `absolute inset-0 -z-10`
     * against THIS box rather than the viewport — it should span the page and scroll with
     * it, not sit still behind a moving page.
     */
    <div className="relative space-y-6">
      {error && <ErrorNote message={error} onRetry={reload} retrying={loading} />}

      {/* Behind everything, including the cards. See Celebration for why not on top —
          and only when there is somebody to celebrate: petals falling over an empty
          month read as the page having broken. */}
      {ranked.length > 0 && <Celebration spread="page" />}

      <header className="flex flex-wrap items-end justify-between gap-3">
        {/* The controls do not fade with the rest of the opening: Replay in particular
            has to be reachable at the one moment somebody most wants it, which is while
            the run they want to restart is still going. */}
        <div className="flex items-end gap-3">
          <label className="block w-[11rem]">
            <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
              Month
            </span>
            <input
              type="month"
              value={shown}
              // A free text box on desktop Firefox and Safari — see PeriodFilter.
              onChange={(event) => {
                if (isMonthValue(event.target.value)) setMonth(event.target.value);
              }}
              className={CONTROL}
            />
          </label>

          {/*
           * SKIP while the reveal is running, REPLAY once it has finished. The run is
           * nineteen seconds long and started again on every month change; an owner who
           * came for a number, not a ceremony, had no way past it except an OS setting
           * for reduced motion that this audience will never find.
           */}
          {t < SCHEDULE.total ? (
            <Button variant="secondary" onClick={finish}>
              Skip to the result
            </Button>
          ) : (
            <Button variant="secondary" onClick={replay}>
              Replay
            </Button>
          )}
        </div>
      </header>

      {podium.length > 0 && <Podium rows={podium} onPick={setInspecting} t={t} />}

      {/*
       * NOBODY RANKED YET — said in a sentence rather than shown as an empty stage.
       * Early in a month, or in a company whose staff all joined this week, nobody has
       * enough working days to rank; the podium used to render as a blank panel with
       * confetti falling over it, and the table underneath as headings over nothing.
       */}
      {ranked.length === 0 && (
        <section
          className="rounded-card border border-line bg-surface p-5"
          style={{ opacity: opening }}
        >
          <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
            No ranking yet for {monthLabel(shown)}
          </h2>
          <p className="mt-2 text-body text-ink2">
            {data.rows.length === 0
              ? 'Nothing has been recorded this month. The podium fills in as attendance comes in.'
              : `Nobody has the ${data.minRankedDays} working days needed to rank fairly yet. Everyone on the roster is listed below, and the podium appears as soon as someone qualifies.`}
          </p>
        </section>
      )}

      {awardsThisMonth.length > 0 && (
        <section
          className="border-l-4 border-gold bg-surface p-4"
          /*
            Held back until the winner is on the podium. It prints the winner's NAME —
            revealed at the top of the page, it answers the question the countdown below
            it is still building towards.
          */
          style={{ opacity: awardsIn, pointerEvents: awardsIn < 1 ? 'none' : undefined }}
        >
          <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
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
      <div
        className="overflow-hidden rounded-card border border-line bg-surface"
        // The empty box and its column headings arrive with the title; the rows inside
        // it are on their own clock below. A table that draws itself row by row with no
        // frame around it reads as a page still loading, not as a countdown.
        style={{ opacity: opening }}
      >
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
            {rest.map((row, index) => {
              const at = rowRevealAt(index, rest.length);
              const enter = easeOutCubic(progress(t, at, SCHEDULE.rowSlide));
              const counting = progress(t, at, SCHEDULE.rowCount);

              return (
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
                  style={{
                    /*
                     * The row keeps its space in the flow the whole time — it is
                     * transparent, not absent — so the table never reflows as it fills
                     * and the rows above do not jump down onto the pointer.
                     *
                     * `opacity-60` on an unranked row is a CLASS, and this multiplies
                     * into it rather than replacing it: inline opacity on the element
                     * and the class on the same element would fight, so the class is
                     * left to lose deliberately and the 0.6 is folded in here.
                     */
                    opacity: row.ranked ? enter : enter * 0.6,
                    transform: `translateY(${(1 - enter) * SCHEDULE.rowRise}px)`,
                    // A fully transparent row is still a click target. Without this,
                    // pressing empty space during the reveal opens somebody's drawer.
                    pointerEvents: enter < 1 ? 'none' : undefined,
                  }}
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
                    {row.score === null ? '—' : countUp(row.score, counting)}
                  </td>
                </tr>
              );
            })}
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
          <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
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
function Podium({
  rows,
  onPick,
  t,
}: {
  rows: Row[];
  onPick: (row: Row) => void;
  t: number;
}) {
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
   *
   * THIS IS THE BAR, and it used to be a bottom margin. Same pixels, same final layout —
   * 40/48px, 16/20px, 0 are exactly what `mb-10 sm:mb-12`, `mb-4 sm:mb-5` and `mb-0`
   * resolved to — but a margin cannot be animated from a number computed per frame
   * without either fighting a class or hard-coding the breakpoint in JavaScript. As a
   * real element scaled by a custom property, the responsive pair stays in CSS where it
   * belongs and the growth is one multiplication.
   */
  const BAR: Record<number, string> = {
    1: 'h-[calc(40px*var(--grow))] sm:h-[calc(48px*var(--grow))]',
    2: 'h-[calc(16px*var(--grow))] sm:h-[calc(20px*var(--grow))]',
    3: 'h-0',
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

  /** The empty panel, with the title. It is a stage; it is set before anyone walks on. */
  const opening = easeOutCubic(progress(t, 0, SCHEDULE.headerIn));

  /** The label under first place, and the only new thing on this podium. */
  const crownAt = progress(t, SCHEDULE.winner, 0.6);
  const crown = easeOutBack(crownAt);
  const crownFade = easeOutCubic(progress(t, SCHEDULE.winner, 0.3));

  return (
    <section
      aria-label="Top three"
      className="relative overflow-hidden rounded-card border border-line bg-gradient-to-b from-brand-wash to-surface"
      style={{ opacity: opening }}
    >
      <Celebration />

      {/*
        `items-end` is what makes the lifts above read as a podium: every column sits on
        one baseline and the bar is how far it stands off it. Aligned any other way,
        three different bars would just be three different gaps.
      */}
      <div className="relative flex h-52 items-end justify-center gap-2 px-4 pb-6 sm:h-60 sm:gap-6">
        {arranged.map((row, index) => {
          const place = row.rank ?? index + 1;
          // Fewer than three ranked employees still works: a place with no time of its
          // own falls back to third's, so a two-person podium plays 3 then 2 rather than
          // waiting for a slot nobody is standing in.
          const at = SCHEDULE.podium[place] ?? SCHEDULE.podium[3] ?? 8;

          /*
           * Three curves off one start time. The pop overshoots (back), the bar and the
           * counter settle (cubic) — a bar that overshot would rise past its own height
           * and drop back, which reads as a mistake rather than as energy.
           */
          const pop = easeOutBack(progress(t, at, SCHEDULE.podiumPop));
          const fade = easeOutCubic(progress(t, at, SCHEDULE.podiumPop * 0.75));
          const grow = easeOutCubic(progress(t, at, SCHEDULE.podiumBar));
          const counting = progress(t, at, SCHEDULE.podiumCount);

          return (
            <div
              key={row.userId}
              className="relative flex w-24 flex-col items-center sm:w-28"
              // Consumed by BAR's calc(). A bare number, because calc multiplies by a
              // scalar — a value with a unit here produces px² and the rule is dropped.
              style={{ '--grow': String(grow) } as React.CSSProperties}
            >
              <button
                type="button"
                onClick={() => onPick(row)}
                className="flex w-full flex-col items-center gap-1"
                aria-label={`${row.name}, rank ${place}, scored ${row.score}. Press for details.`}
                style={{
                  opacity: fade,
                  // From the bar, not from the middle: the person rises off the podium
                  // they are standing on. `scale` only — transforms do not reflow, so
                  // the column keeps its width and the row keeps its baseline.
                  transform: `scale(${0.6 + 0.4 * pop})`,
                  transformOrigin: 'bottom center',
                  pointerEvents: fade < 1 ? 'none' : undefined,
                  visibility: fade <= 0 ? 'hidden' : undefined,
                }}
                // Not in the tab order until it is on screen. A button nobody can see
                // taking focus is the reveal handing the keyboard somewhere blank.
                tabIndex={fade < 1 ? -1 : undefined}
              >
                <span className="relative">
                  <span
                    className={`inline-flex rounded-pill ring-4 ring-offset-2 ring-offset-surface transition-[filter] duration-base ease-out hover:brightness-110 ${RING[place]}`}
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
                  {row.score === null ? '—' : countUp(row.score, counting)}
                </span>
              </button>

              {/* The bar. Grows from nothing; at rest it is the lift it always was. */}
              <span aria-hidden="true" className={`block w-full ${BAR[place] ?? 'h-0'}`} />

              {place === 1 && (
                /*
                 * ABSOLUTE, sitting in the space the bar has just made. In the flow it
                 * would make the middle column taller than the other two by a line and
                 * push the whole arrangement up against the panel's fixed height — a
                 * label that changes the podium is a label that has changed the layout.
                 */
                <span
                  className="absolute inset-x-0 bottom-0 text-center font-display text-label font-bold uppercase tracking-[0.12em] text-gold"
                  style={{
                    opacity: crownFade,
                    transform: `scale(${0.6 + 0.4 * crown})`,
                    visibility: crownAt <= 0 ? 'hidden' : undefined,
                  }}
                >
                  Winner
                </span>
              )}
            </div>
          );
        })}
      </div>

      <PodiumConfetti t={t} />
    </section>
  );
}

/**
 * The burst that lands with the winner.
 *
 * NOT THE `Celebration` ABOVE, and it was worth checking before adding a second thing
 * that throws shapes around: `Celebration` is an AMBIENT loop — petals and balloons on
 * infinite CSS animations, running the whole time the page is open, deliberately faint
 * and deliberately behind everything. This is a one-off, three seconds long, on top, and
 * it has to start on a specific frame of a timeline a CSS animation knows nothing about.
 * Reusing it would have meant giving an infinite decorative loop a start time, which is
 * the opposite of what it is for.
 *
 * DETERMINISTIC, NOT RANDOM, for the same reason `Celebration` is: `Math.random()` places
 * a piece differently on the server and the client, and React resolves that mismatch by
 * throwing the markup away. The hash below is a fixed function of the index — unpatterned
 * to look at, identical on both sides of the wire.
 *
 * EVERY PIECE IS A PURE FUNCTION OF `t`. There is no per-piece state and nothing to reset:
 * Replay rewinds the clock and the confetti is simply back in the air.
 */
function PodiumConfetti({ t }: { t: number }) {
  const life = progress(t, SCHEDULE.winner, SCHEDULE.confetti);
  // Nothing in the DOM before it starts or after it has finished — the panel is not
  // carrying two dozen invisible spans for the rest of the session.
  if (life <= 0 || life >= 1) return null;

  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 print:hidden">
      {CONFETTI.map((piece, index) => {
        /*
         * Staggered emission. Without it all twenty-four leave the same line on the same
         * frame, which is a curtain; with it, the panel keeps producing them for the
         * first third of a second and it reads as a burst.
         */
        const q = progress(t, SCHEDULE.winner + piece.delay, SCHEDULE.confetti - piece.delay);
        if (q <= 0) return null;

        // Out fast, then down under gravity — the horizontal spread decelerates while
        // the fall accelerates, which is what separates a burst from a snowfall.
        const x = piece.drift * easeOutCubic(q);
        const y = piece.rise + piece.fall * (0.25 * q + 0.75 * q * q);

        return (
          <span
            key={index}
            className={`absolute block ${piece.size} ${piece.tint}`}
            style={{
              left: `${piece.origin}%`,
              top: 0,
              transform: `translate3d(${x}px, ${y}px, 0) rotate(${piece.spin * q}deg)`,
              // Full brightness until the last third, then out. Confetti that vanishes
              // mid-air at full opacity reads as a dropped frame.
              opacity: q < 0.65 ? 1 : 1 - (q - 0.65) / 0.35,
            }}
          />
        );
      })}
    </div>
  );
}

/**
 * Twenty-four squares, placed by a hash of their own index.
 *
 * The tints are the existing palette — the two medals, the brand, and the three status
 * fills the ambient petals already use. No colour is introduced by this feature.
 */
const CONFETTI = Array.from({ length: 24 }, (_, i) => {
  /** A fixed, portable hash. Same bits in Node and in the browser, so no hydration gap. */
  const hash = (salt: number) => {
    const x = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453;
    return x - Math.floor(x);
  };

  const tints = [
    'bg-gold',
    'bg-silver',
    'bg-bronze',
    'bg-brand',
    'bg-present-soft',
    'bg-leave-soft',
    'bg-holiday',
  ];

  return {
    /** Emitted from the middle third, which is where the winner is standing. */
    origin: 34 + hash(1) * 32,
    /** Signed, so the spread is outward from that middle rather than a lean. */
    drift: (hash(2) - 0.5) * 260,
    /** A little above the panel, so nothing is seen appearing out of nowhere. */
    rise: -12 - hash(3) * 24,
    /** Past the tall breakpoint's 240px; `overflow-hidden` on the panel does the rest. */
    fall: 250 + hash(4) * 90,
    spin: (hash(5) - 0.5) * 1080,
    delay: hash(6) * 0.35,
    size: hash(7) > 0.5 ? 'h-2 w-2' : 'h-1.5 w-1.5',
    tint: tints[Math.floor(hash(8) * tints.length)],
  };
});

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
            <h3 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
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
            <h3 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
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
                  className={CONTROL_BARE}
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
  /**
   * Withdrawing asks first, because it is seen by more people than the person doing it.
   *
   * An award is public inside the company — it is on the leaderboard and on the
   * recipient's record — so taking one back is not an edit, it is a reversal somebody
   * else already read. A single tap on a small ghost button is far too little friction
   * between "well done" and "never mind".
   */
  const [confirming, setConfirming] = useState(false);
  const alert = useAlert();

  const withdraw = async () => {
    setConfirming(false);
    setBusy(true);
    await alert.run(async () => {
      await authedFetch(`/owner/leaderboard/awards/${id}`, { method: 'DELETE' });
      onDone();
    });
    setBusy(false);
  };

  return (
    <>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        disabled={busy}
        onClick={() => setConfirming(true)}
      >
        {busy ? 'Removing…' : 'Withdraw'}
      </button>

      <ConfirmDialog
        open={confirming}
        destructive
        title="Withdraw this award?"
        message={
          'It comes off the leaderboard and off their record.\n\nAnyone who has already ' +
          'seen it will simply find it gone, and nothing is left to say it was given.'
        }
        confirmLabel="Withdraw"
        busy={busy}
        busyLabel="Withdrawing…"
        onConfirm={() => void withdraw()}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}

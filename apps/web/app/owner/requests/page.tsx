'use client';

import { useId, useState } from 'react';
import { useAlert } from '../../../components/ui/AlertDialog';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import { Drawer } from '../../../components/ui/Drawer';
import { CONTROL } from '../../../components/ui/Form';
import { authedFetch, useApi } from '../../../lib/useApi';
import { useLiveReload } from '../../../lib/live';
import { formatDate } from '../../../lib/dates';
import {
  Button,
  Card,
  ErrorNote,
  KpiTile,
  ListSkeleton,
} from '../../../components/ui/primitives';
import { Segmented } from '../../../components/ui/Segmented';

/**
 * §8.4 / §9 — the one place an owner answers people.
 *
 * Two queues that used to live apart: staff waiting to JOIN the company, and approved
 * staff asking for LEAVE. Both are the same job — somebody is blocked until the owner
 * decides — so they share a screen, and the counts are on the page rather than
 * discovered by visiting two others.
 *
 * Deciding leave is not just a status change: approving writes the attendance rows so
 * the day flips to `leave` on both calendars, which is why the API reports back how
 * many days it marked (week-offs and holidays are skipped, so it can be fewer than
 * the range).
 *
 * EVERY QUEUE KEEPS ITS HISTORY, under the people still waiting. A request used to
 * leave the screen the moment it was answered — entirely, for a join request — so there
 * was no way to see who had been let in last week or to check that the person turned
 * away on Monday was the one meant. See DecidedHistory.
 */

interface Pending {
  id: string;
  name: string;
  email: string;
  requestedAt: string;
  addressState: string | null;
  addressDistrict: string | null;
  addressFull: string | null;
}

/** A join request that has been answered — see /owner/employees/decisions. */
interface JoinDecision {
  id: string;
  name: string;
  email: string;
  /** Issued on approval, so null on every rejection. */
  employeeCode: string | null;
  status: 'approved' | 'rejected';
  requestedAt: string;
  decidedAt: string;
  decidedByName: string | null;
  /** Why, for a rejection. */
  reason: string | null;
}

interface LeaveRequest {
  id: string;
  userId: string;
  name: string;
  fromDate: string;
  toDate: string;
  leaveType: string;
  status: string;
  reason: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  decisionNote: string | null;
  createdAt: string;
}

/** Inclusive, so a single-day request reads "1 day" rather than "0". */
function dayCount(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.max(1, Math.round(ms / 86_400_000) + 1);
}


interface PhotoRequest {
  id: string;
  userId: string;
  name: string;
  employeeCode: string | null;
  department: string | null;
  photoUrl: string | null;
  /** The photo the employee uploaded, while it is undecided (0043). */
  proposedPhotoUrl?: string | null;
  /** 'upload' — approving puts that photo on file; 'live' — it lets them take one. */
  kind?: 'upload' | 'live';
  status: 'pending' | 'approved' | 'rejected' | 'used';
  reason: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  usedAt: string | null;
  createdAt: string;
}

/** What a leave type is called on screen. The API's word is the enum's. */
const LEAVE_TYPE: Record<string, string> = {
  paid: 'Paid leave',
  unpaid: 'Unpaid leave',
  sick: 'Sick leave',
};

/** The day part of an instant, for formatDate — these lists are read by date, not minute. */
const dayOf = (iso: string) => formatDate(iso.slice(0, 10));

type Verdict = 'approved' | 'rejected';
type HistoryFilter = 'all' | Verdict;

/**
 * A rejection the owner has pressed but not yet confirmed.
 *
 * Reject sat eight pixels from Approve and fired on one tap, with no way back on this
 * screen — and for leave the employee sees the answer. One stray thumb on a phone turned
 * somebody's leave down. Every rejection now asks once; approvals still go straight
 * through, because an approval given by mistake is a correction, not an apology.
 */
type Rejecting =
  | { kind: 'join'; person: Pending }
  | { kind: 'leave'; request: LeaveRequest }
  | { kind: 'photo'; request: PhotoRequest };

/** What a rejected join request is marked with when the owner types nothing. */
const DEFAULT_JOIN_REASON = 'Not recognised as staff';

/** How many answered requests a history shows before it folds away. */
const HISTORY_PREVIEW = 5;

/**
 * "Already decided" — the answered half of a queue, under the half still waiting.
 *
 * ONE COMPONENT FOR ALL THREE QUEUES, because the three histories are the same list
 * with different rows: who, what they asked for, what the answer was and who gave it.
 * Written three times they had already drifted — leave and photos had a history, joins
 * had none, and neither of the two showed what the employee had actually said.
 *
 * ALWAYS DRAWN, even when empty. A heading that only appears once something has been
 * decided cannot be looked FOR: an owner who has never rejected a photo has no way to
 * know this is where one would be. An empty history says so in a sentence instead.
 *
 * ALL / APPROVED / REJECTED, with the counts on the control. "Who have I turned away"
 * and "who did I let in" are two different questions asked of the same list, and the
 * counts answer the commonest one — how many — without pressing anything.
 *
 * IT FOLDS AT FIVE. This screen is for the people waiting; the history is underneath
 * so it can be consulted, not so it can push the next queue off the bottom of the
 * window. A company's whole roster was "approved" at some point.
 */
function DecidedHistory<T extends { id: string }>({
  rows,
  verdictOf,
  empty,
  cap,
  children,
}: {
  rows: readonly T[];
  verdictOf: (row: T) => Verdict;
  /** What to say when nothing has been decided yet. */
  empty: string;
  /** The most rows the server sends, where it limits them — so the list can say so. */
  cap?: number;
  children: (row: T) => React.ReactNode;
}) {
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [expanded, setExpanded] = useState(false);

  const approved = rows.filter((row) => verdictOf(row) === 'approved').length;
  const rejected = rows.length - approved;
  const matching = filter === 'all' ? rows : rows.filter((row) => verdictOf(row) === filter);
  const visible = expanded ? matching : matching.slice(0, HISTORY_PREVIEW);

  return (
    <section className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-2">
        <h3 className="font-display text-label font-semibold uppercase tracking-wide text-ink2">
          Already decided
        </h3>
        {rows.length > 0 && (
          <Segmented<HistoryFilter>
            label="Which decisions to show"
            value={filter}
            onChange={(next) => {
              setFilter(next);
              // A fresh filter starts folded: "Show all 40" was an answer about the
              // list that was on screen, not the one that has just replaced it.
              setExpanded(false);
            }}
            options={[
              { value: 'all', label: `All ${rows.length}` },
              { value: 'approved', label: `Approved ${approved}` },
              { value: 'rejected', label: `Rejected ${rejected}` },
            ]}
          />
        )}
      </div>

      {rows.length === 0 ? (
        <p className="py-3 text-body text-ink3">{empty}</p>
      ) : matching.length === 0 ? (
        <p className="py-3 text-body text-ink3">
          None {filter === 'approved' ? 'approved' : 'rejected'} yet.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {visible.map((row) => (
            <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
              {children(row)}
            </li>
          ))}
        </ul>
      )}

      {matching.length > HISTORY_PREVIEW && (
        <button
          type="button"
          onClick={() => setExpanded((was) => !was)}
          aria-expanded={expanded}
          className="btn btn-ghost btn-sm mt-1"
        >
          {expanded ? 'Show fewer' : `Show all ${matching.length}`}
        </button>
      )}

      {cap !== undefined && rows.length >= cap && (
        <p className="mt-2 text-label text-ink3">
          The newest {cap} decisions are listed here.
        </p>
      )}
    </section>
  );
}

/** The answer, and who gave it. Green or red WITH a mark, per §4's accessibility rule. */
function VerdictPill({
  verdict,
  label,
  by,
}: {
  verdict: Verdict;
  /** The word on the pill, where it is not simply the verdict — "photo taken". */
  label?: string;
  by: string | null;
}) {
  return (
    <span
      className={`shrink-0 rounded-pill border border-line px-2 py-0.5 text-label font-medium ${
        verdict === 'approved' ? 'bg-present-soft/18 text-present' : 'bg-absent-soft/18 text-absent'
      }`}
    >
      <span aria-hidden="true">{verdict === 'approved' ? '✓' : '✕'}</span> {label ?? verdict}
      {by ? ` · ${by}` : ''}
    </span>
  );
}

/**
 * One sentence on a history row, LABELLED WITH WHOSE IT IS.
 *
 * A decided request can carry two: what the employee wrote when they asked, and what
 * they were told when it was answered. The leave history used to print only the second,
 * bare — so "ok" and "no you need to come to the office" read as the request rather
 * than the reply, and the reason the person had actually given was nowhere on the page.
 * With both on the row, saying who said which is what keeps them from being read as one
 * voice.
 */
function Said({
  who,
  quoted = false,
  children,
}: {
  who: string;
  /** The employee's own words are quoted; a reply is the company's and is not. */
  quoted?: boolean;
  children: string;
}) {
  return (
    <p className="mt-1 text-label text-ink2">
      <span className="mr-1.5 inline-block rounded-pill bg-raised px-1.5 py-0.5 align-middle uppercase tracking-[0.04em] text-ink3">
        {who}
      </span>
      {quoted ? <span className="italic">&ldquo;{children}&rdquo;</span> : children}
    </p>
  );
}

export default function RequestsPage() {
  const joins = useApi<{ pending: Pending[] }>('/owner/employees/pending');
  const joinHistory = useApi<{ decided: JoinDecision[] }>('/owner/employees/decisions');
  const leave = useApi<{ requests: LeaveRequest[] }>('/owner/leave');
  const photos = useApi<{ requests: PhotoRequest[] }>('/owner/photo-requests');

  /**
   * THE QUEUE FILLS IN BY ITSELF. Somebody asking to join, for leave or for a new photo
   * used to reach the badge in the navigation within a minute and this list not at all,
   * until the page was reloaded — so the number said three and the screen showed two.
   * All three lists, because one topic covers the whole queue (see LiveTopic).
   */
  useLiveReload(() => {
    joins.reload();
    joinHistory.reload();
    leave.reload();
    photos.reload();
  }, ['requests']);

  /** Which request is being decided, and which way — so the button can say so. */
  const [busy, setBusy] = useState<{ id: string; action: 'approve' | 'reject' } | null>(null);
  const [rejecting, setRejecting] = useState<Rejecting | null>(null);
  /** The rejection note being typed, keyed by leave id. */
  const [notes, setNotes] = useState<Record<string, string>>({});
  const alert = useAlert();
  const isBusy = (id: string) => busy?.id === id;
  const label = (id: string, action: 'approve' | 'reject', idle: string, working: string) =>
    busy?.id === id && busy.action === action ? working : idle;

  const waiting = joins.data?.pending ?? [];
  const requests = leave.data?.requests ?? [];
  const pendingLeave = requests.filter((r) => r.status === 'pending');
  const decidedLeave = requests.filter((r) => r.status !== 'pending');
  const photoRequests = photos.data?.requests ?? [];
  const pendingPhotos = photoRequests.filter((r) => r.status === 'pending');
  const decidedPhotos = photoRequests.filter((r) => r.status !== 'pending');

  /*
   * Every decision on this page goes through here, so every decision reports the same
   * way: the alert dialog, carrying whatever the server actually said. Deciding a
   * request that somebody else already decided returns a 409 with a specific sentence,
   * and that sentence is the whole value of the response.
   */
  const guard = async (
    id: string,
    action: 'approve' | 'reject',
    work: () => Promise<void>,
  ) => {
    setBusy({ id, action });
    await alert.run(work);
    setBusy(null);
  };

  const confirm = (message: string) =>
    alert.show({ tone: 'success', title: 'Done', message });

  const decideJoin = (person: Pending, action: 'approve' | 'reject', reason?: string) =>
    void guard(person.id, action, async () => {
      // The reason is the owner's own words now, from the sheet that asks for them; the
      // old fixed sentence was written under every rejected person as if typed.
      const body = action === 'reject' ? { reason: reason?.trim() || DEFAULT_JOIN_REASON } : {};
      await authedFetch(`/owner/employees/${person.id}/${action}`, { method: 'POST', body });
      confirm(
        action === 'approve'
          ? `${person.name} can now record attendance.`
          : `${person.name}’s request was rejected.`,
      );
      joins.reload();
      // The person has just moved from one list to the other.
      joinHistory.reload();
    });

  const decideLeave = (request: LeaveRequest, status: 'approved' | 'rejected') =>
    void guard(request.id, status === 'approved' ? 'approve' : 'reject', async () => {
      const note = notes[request.id]?.trim();
      const result = await authedFetch<{ daysMarked: number }>(
        `/owner/leave/${request.id}/decision`,
        { method: 'POST', body: { status, ...(note ? { note } : {}) } },
      );
      confirm(
        status === 'approved'
          ? `Approved. ${result.daysMarked} day${result.daysMarked === 1 ? '' : 's'} marked as leave — week-offs and holidays are skipped.`
          : `${request.name}’s leave was rejected.`,
      );
      setNotes((current) => {
        const next = { ...current };
        delete next[request.id];
        return next;
      });
      leave.reload();
    });

  const decidePhoto = (request: PhotoRequest, status: 'approved' | 'rejected') =>
    void guard(request.id, status === 'approved' ? 'approve' : 'reject', async () => {
      const note = notes[request.id]?.trim();
      await authedFetch(`/owner/photo-requests/${request.id}/decision`, {
        method: 'POST',
        body: { status, ...(note ? { note } : {}) },
      });
      confirm(
        status === 'approved'
          ? request.kind === 'upload'
            ? `${request.name}’s uploaded photo is now on file. Attendance matches against it from now on.`
            : `${request.name} can now take one new photo. The approval is used up as soon as they do.`
          : `${request.name}’s photo update was rejected.`,
      );
      setNotes((current) => {
        const next = { ...current };
        delete next[request.id];
        return next;
      });
      photos.reload();
    });

  return (
    <div className="space-y-6">
      {/* Decisions report through the alert dialog, so a failure interrupts rather
          than appearing in a banner above a list the owner has already scrolled past. */}

      {/* The three counts — the same tiles as Live and the dashboard, in the same grid:
          separate cards on a phone, one joined sheet from lg up. Three across on a phone
          too: three numbers are glanced at together, and stacked they pushed the first
          queue a screen down. The labels wrap; the tiles have the height for it. */}
      <ul className="grid grid-cols-3 gap-2 sm:gap-3 lg:gap-px lg:overflow-hidden lg:rounded-card lg:border lg:border-line lg:bg-line/60">
        <li>
          <KpiTile label="Staff to approve" value={waiting.length} />
        </li>
        <li>
          <KpiTile label="Leave to decide" value={pendingLeave.length} />
        </li>
        <li>
          <KpiTile label="Photo updates" value={pendingPhotos.length} />
        </li>
      </ul>

      {/* ---- staff approvals -------------------------------------------- */}
      <Card title="Staff approvals" meta="Sheet 01">
        <p className="text-body text-ink3">
          Somebody has to recognise them. Nobody can record attendance until you
          approve them.
        </p>

        {joins.loading && !joins.data && (
          <ListSkeleton rows={2} className="mt-4" label="Loading join requests…" />
        )}
        {/* Reported here: the queue's own failure used to leave this card with neither a
            list nor a message, as though nobody had ever asked. */}
        {joins.error && (
          <ErrorNote className="mt-4" message={joins.error} onRetry={joins.reload} />
        )}

        {joins.data && waiting.length === 0 && (
          <p className="mt-4 text-body text-ink2">Nobody is waiting to join.</p>
        )}

        {waiting.length > 0 && (
          <ul className="mt-4 divide-y divide-line overflow-hidden rounded-ctl border border-line">
            {waiting.map((person) => (
              <li key={person.id} className="flex flex-wrap items-start justify-between gap-4 p-4">
                <div className="min-w-0">
                  <p className="font-medium text-ink">{person.name}</p>
                  <p className="text-body text-ink3">{person.email}</p>
                  <p className="mt-1 text-label text-ink3">
                    Requested {formatDate(person.requestedAt.slice(0, 10))}
                    {person.addressDistrict ? ` · ${person.addressDistrict}` : ''}
                    {person.addressState ? `, ${person.addressState}` : ''}
                  </p>
                  {person.addressFull && (
                    <p className="mt-1 text-label text-ink3">{person.addressFull}</p>
                  )}
                </div>
                {/*
                  GREEN AND RED, so a queue can be worked without reading every button.
                  Reject was the neutral pill, which made the pair "one coloured button
                  and one that looks like Cancel" — and the two decisions here are equal
                  and opposite, not an action and a way out of it. The preview gallery
                  has labelled the danger variant "Reject" since it was written.
                */}
                <div className="flex gap-2">
                  <Button
                    variant="success"
                    size="sm"
                    disabled={isBusy(person.id)}
                    disabledReason="Working on this request…"
                    onClick={() => decideJoin(person, 'approve')}
                  >
                    {label(person.id, 'approve', 'Approve', 'Approving…')}
                  </Button>
                  <Button
                    variant="leave"
                    size="sm"
                    disabled={isBusy(person.id)}
                    disabledReason="Working on this request…"
                    onClick={() => setRejecting({ kind: 'join', person })}
                  >
                    {label(person.id, 'reject', 'Reject', 'Rejecting…')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {/*
          WHO WAS LET IN, AND WHO WAS TURNED AWAY. This card had no history at all: an
          answered request simply left the screen, and the only record that somebody
          had been rejected was a row in the audit trail.
        */}
        {joinHistory.error && (
          <p role="alert" className="mt-4 text-body text-absent">
            {joinHistory.error}
          </p>
        )}
        {joinHistory.data && (
          <DecidedHistory
            rows={joinHistory.data.decided}
            verdictOf={(person) => person.status}
            empty="Nobody has been approved or rejected yet."
            cap={200}
          >
            {(person) => (
              <>
                <div className="min-w-0">
                  <p>
                    <span className="text-body font-medium text-ink">{person.name}</span>
                    {person.employeeCode && (
                      <span className="ml-2 font-mono text-mono text-ink3">
                        {person.employeeCode}
                      </span>
                    )}
                  </p>
                  <p className="break-all text-label text-ink3">{person.email}</p>
                  <p className="tnum mt-1 text-label text-ink3">
                    Asked {dayOf(person.requestedAt)} · {person.status}{' '}
                    {dayOf(person.decidedAt)}
                  </p>
                  {person.reason && <Said who="Reason">{person.reason}</Said>}
                </div>
                <VerdictPill verdict={person.status} by={person.decidedByName} />
              </>
            )}
          </DecidedHistory>
        )}
      </Card>

      {/* ---- leave ------------------------------------------------------ */}
      <Card title="Leave requests" meta="Sheet 02">
        <p className="text-body text-ink3">
          Approving marks those days as leave on the employee’s calendar and yours.
          Week-offs and holidays inside the range are skipped, so they do not use up
          paid-leave days.
        </p>

        {leave.loading && !leave.data && (
          <ListSkeleton rows={2} className="mt-4" label="Loading leave requests…" />
        )}
        {leave.error && (
          <ErrorNote className="mt-4" message={leave.error} onRetry={leave.reload} />
        )}

        {leave.data && pendingLeave.length === 0 && (
          <p className="mt-4 text-body text-ink2">No leave is waiting on a decision.</p>
        )}

        {pendingLeave.length > 0 && (
          <ul className="mt-4 space-y-3">
            {pendingLeave.map((request) => {
              const days = dayCount(request.fromDate, request.toDate);
              return (
                <li key={request.id} className="rounded-ctl border border-line p-4">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{request.name}</p>
                      <p className="tnum mt-0.5 text-body text-ink2">
                        {formatDate(request.fromDate)} → {formatDate(request.toDate)}
                        <span className="text-ink3">
                          {' '}
                          · {days} day{days === 1 ? '' : 's'}
                        </span>
                      </p>
                      <p className="mt-1 font-mono text-label uppercase tracking-[0.08em] text-ink3">
                        {request.leaveType} leave · filed{' '}
                        {formatDate(request.createdAt.slice(0, 10))}
                      </p>
                      {request.reason && (
                        <p className="mt-2 border-l-2 border-line pl-3 text-body text-ink2">
                          {request.reason}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 gap-2">
                      <Button
                        variant="success"
                        size="sm"
                        disabled={isBusy(request.id)}
                        disabledReason="Working on this request…"
                        onClick={() => decideLeave(request, 'approved')}
                      >
                        {label(request.id, 'approve', 'Approve', 'Approving…')}
                      </Button>
                      <Button
                        variant="leave"
                        size="sm"
                        disabled={isBusy(request.id)}
                        disabledReason="Working on this request…"
                        onClick={() => setRejecting({ kind: 'leave', request })}
                      >
                        {label(request.id, 'reject', 'Reject', 'Rejecting…')}
                      </Button>
                    </div>
                  </div>

                  {/* Optional, and the employee sees it — which is the whole reason to
                      offer it rather than rejecting silently. */}
                  <label className="mt-3 block">
                    <span className="block text-label font-medium text-ink2">
                      Note <span className="font-normal text-ink3">optional</span>
                    </span>
                    <input
                      value={notes[request.id] ?? ''}
                      onChange={(event) =>
                        setNotes((current) => ({ ...current, [request.id]: event.target.value }))
                      }
                      maxLength={500}
                      placeholder="Visible to the employee with your decision"
                      className={CONTROL}
                    />
                  </label>
                </li>
              );
            })}
          </ul>
        )}

        {leave.data && (
          <DecidedHistory
            rows={decidedLeave}
            verdictOf={(request) => (request.status === 'approved' ? 'approved' : 'rejected')}
            empty="No leave has been approved or rejected yet."
          >
            {(request) => {
              const days = dayCount(request.fromDate, request.toDate);
              return (
                <>
                  <div className="min-w-0">
                    <p>
                      <span className="text-body font-medium text-ink">{request.name}</span>
                      <span className="tnum ml-2 text-body text-ink3">
                        {formatDate(request.fromDate)} → {formatDate(request.toDate)} ·{' '}
                        {days} day{days === 1 ? '' : 's'}
                      </span>
                    </p>
                    {/*
                      PAID OR UNPAID, on the row. It is the one fact about a leave day
                      that reaches the payslip, and the history used to leave it out —
                      so "was that Thursday paid?" meant opening Payroll to find out.
                    */}
                    <p className="mt-1 font-mono text-label uppercase tracking-[0.08em] text-ink3">
                      {LEAVE_TYPE[request.leaveType] ?? `${request.leaveType} leave`}
                      {request.decidedAt ? ` · decided ${dayOf(request.decidedAt)}` : ''}
                    </p>
                    {request.reason ? (
                      <Said who="Employee said" quoted>
                        {request.reason}
                      </Said>
                    ) : (
                      // Said, rather than left blank: an empty line under a name reads
                      // as the reason having failed to load.
                      <p className="mt-1 text-label text-ink3">No reason was given.</p>
                    )}
                    {request.decisionNote && <Said who="Reply">{request.decisionNote}</Said>}
                  </div>
                  <VerdictPill
                    verdict={request.status === 'approved' ? 'approved' : 'rejected'}
                    by={request.decidedByName}
                  />
                </>
              );
            }}
          </DecidedHistory>
        )}
      </Card>

      {/* ---- photo updates ---------------------------------------------- */}
      <Card title="Photo updates" meta="Sheet 03">
        <p className="text-body text-ink3">
          Attendance is matched against the photo on file, so replacing it is your
          decision rather than theirs. Approving does not accept an image — it lets that
          person take ONE new photo, live on their own device, and the approval is used
          up the moment they do.
        </p>

        {photos.loading && !photos.data && (
          <ListSkeleton rows={2} className="mt-4" label="Loading photo requests…" />
        )}
        {photos.error && (
          <ErrorNote className="mt-4" message={photos.error} onRetry={photos.reload} />
        )}

        {photos.data && pendingPhotos.length === 0 && (
          <p className="mt-4 text-body text-ink2">
            Nobody is waiting to change their photo.
          </p>
        )}

        {pendingPhotos.length > 0 && (
          <ul className="mt-4 space-y-3">
            {pendingPhotos.map((request) => (
              <li key={request.id} className="rounded-ctl border border-line p-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex min-w-0 gap-3">
                    {/*
                     * THE PHOTO BEING REPLACED — and, for an upload, the one that would
                     * replace it, side by side. "Does this still look like Priya?" and
                     * "is this new one really her?" are the questions, and neither can
                     * be answered without seeing the pictures.
                     *
                     * A plain <img>: the source is a short-lived signed link to private
                     * storage, which next/image has no permanent host to fetch from.
                     */}
                    <div className="flex shrink-0 items-start gap-2">
                      <figure>
                        <span className="block h-14 w-14 overflow-hidden rounded-card border border-line bg-raised">
                          {request.photoUrl ? (
                            <img
                              src={request.photoUrl}
                              alt={`Current photo of ${request.name}`}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <span className="flex h-full w-full items-center justify-center text-label text-ink3">
                              none
                            </span>
                          )}
                        </span>
                        {request.kind === 'upload' && (
                          <figcaption className="mt-1 text-center text-label text-ink3">
                            Now
                          </figcaption>
                        )}
                      </figure>
                      {request.kind === 'upload' && (
                        <figure>
                          <span className="block h-14 w-14 overflow-hidden rounded-card border-2 border-brand bg-raised">
                            {request.proposedPhotoUrl ? (
                              <img
                                src={request.proposedPhotoUrl}
                                alt={`Photo ${request.name} uploaded`}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <span className="flex h-full w-full items-center justify-center text-label text-ink3">
                                —
                              </span>
                            )}
                          </span>
                          <figcaption className="mt-1 text-center text-label font-medium text-brand-ink">
                            New
                          </figcaption>
                        </figure>
                      )}
                    </div>

                    <div className="min-w-0">
                      <p className="font-medium text-ink">{request.name}</p>
                      <p className="mt-0.5 font-mono text-label uppercase tracking-[0.08em] text-ink3">
                        {request.employeeCode ?? '—'}
                        {request.department ? ` · ${request.department}` : ''}
                      </p>
                      <p className="mt-1 text-label text-ink3">
                        Asked {formatDate(request.createdAt.slice(0, 10))}
                      </p>
                      <p className="mt-1 text-label text-ink2">
                        {request.kind === 'upload'
                          ? 'Uploaded a photo from their gallery. Approving puts it on file — check it is really them.'
                          : 'Wants to take a new photo with the camera.'}
                      </p>
                      {request.reason && (
                        <p className="mt-2 border-l-2 border-line pl-3 text-body text-ink2">
                          {request.reason}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 gap-2">
                    <Button
                      variant="success"
                      size="sm"
                      disabled={isBusy(request.id)}
                      disabledReason="Working on this request…"
                      onClick={() => decidePhoto(request, 'approved')}
                    >
                      {label(request.id, 'approve', 'Approve', 'Approving…')}
                    </Button>
                    <Button
                      variant="leave"
                      size="sm"
                      disabled={isBusy(request.id)}
                      disabledReason="Working on this request…"
                      onClick={() => setRejecting({ kind: 'photo', request })}
                    >
                      {label(request.id, 'reject', 'Reject', 'Rejecting…')}
                    </Button>
                  </div>
                </div>

                <label className="mt-3 block">
                  <span className="block text-label font-medium text-ink2">
                    Note <span className="font-normal text-ink3">optional</span>
                  </span>
                  <input
                    value={notes[request.id] ?? ''}
                    onChange={(event) =>
                      setNotes((current) => ({
                        ...current,
                        [request.id]: event.target.value,
                      }))
                    }
                    maxLength={500}
                    placeholder="Visible to the employee with your decision"
                    className={CONTROL}
                  />
                </label>
              </li>
            ))}
          </ul>
        )}

        {/*
          The history was here already, but only once something had been decided — so
          with nothing decided yet there was no sign that this is where a rejection or
          an approval would be kept. It is always drawn now, and says so when empty.
        */}
        {photos.data && (
          <DecidedHistory
            rows={decidedPhotos}
            // 'used' is an approval that has been spent — the photo was taken — so it
            // counts with the approvals, and the pill says which of the two it is.
            verdictOf={(request) => (request.status === 'rejected' ? 'rejected' : 'approved')}
            empty="No photo update has been approved or rejected yet."
            cap={200}
          >
            {(request) => (
              <>
                <div className="min-w-0">
                  <p>
                    <span className="text-body font-medium text-ink">{request.name}</span>
                    {request.employeeCode && (
                      <span className="ml-2 font-mono text-mono text-ink3">
                        {request.employeeCode}
                      </span>
                    )}
                  </p>
                  <p className="tnum mt-1 text-label text-ink3">
                    Asked {dayOf(request.createdAt)}
                    {request.decidedAt ? ` · decided ${dayOf(request.decidedAt)}` : ''}
                    {request.usedAt ? ` · new photo taken ${dayOf(request.usedAt)}` : ''}
                  </p>
                  {request.reason && (
                    <Said who="Employee said" quoted>
                      {request.reason}
                    </Said>
                  )}
                  {request.decisionNote && <Said who="Reply">{request.decisionNote}</Said>}
                </div>
                <VerdictPill
                  verdict={request.status === 'rejected' ? 'rejected' : 'approved'}
                  {...(request.status === 'used' ? { label: 'approved · photo taken' } : {})}
                  by={request.decidedByName}
                />
              </>
            )}
          </DecidedHistory>
        )}
      </Card>

      {/* ---- the second look before a rejection ----------------------------- */}
      {rejecting?.kind === 'join' && (
        <RejectJoinSheet
          person={rejecting.person}
          onCancel={() => setRejecting(null)}
          onConfirm={(reason) => {
            const { person } = rejecting;
            setRejecting(null);
            decideJoin(person, 'reject', reason);
          }}
        />
      )}
      {rejecting && rejecting.kind !== 'join' && (
        <ConfirmDialog
          open
          destructive
          title={
            rejecting.kind === 'leave'
              ? `Reject ${rejecting.request.name}’s leave?`
              : `Reject ${rejecting.request.name}’s photo update?`
          }
          message={
            rejecting.kind === 'leave'
              ? `${formatDate(rejecting.request.fromDate)} → ${formatDate(rejecting.request.toDate)}. ` +
                `They will see the decision${notes[rejecting.request.id]?.trim() ? ' and your note' : ''}, and can ask again.`
              : `They keep the photo on file and will see the decision${
                  notes[rejecting.request.id]?.trim() ? ' and your note' : ''
                }. They can ask again.`
          }
          confirmLabel="Reject"
          onConfirm={() => {
            const current = rejecting;
            setRejecting(null);
            if (current.kind === 'leave') decideLeave(current.request, 'rejected');
            else decidePhoto(current.request, 'rejected');
          }}
          onCancel={() => setRejecting(null)}
        />
      )}
    </div>
  );
}

/**
 * The reason a join request is turned down, in the owner's words.
 *
 * A sheet rather than a yes/no dialog because it collects a sentence — and the sentence
 * is the point: it is what the history shows under the person's name, so "why did we
 * turn Ramesh away in March" has an answer. Left blank, the record says they were not
 * recognised as staff, which is what the one fixed reason always said.
 */
function RejectJoinSheet({
  person,
  onCancel,
  onConfirm,
}: {
  person: Pending;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  const formId = useId();
  return (
    <Drawer
      open
      onClose={onCancel}
      title="Turn this request down?"
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="leave" className="flex-1">
            Reject
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          onConfirm(reason);
        }}
      >
        <p className="text-body text-ink2">
          <span className="font-medium text-ink">{person.name}</span> ({person.email}) will
          not be able to record attendance. The reason is kept with the decision, and they
          can ask to join again.
        </p>
        <label className="block">
          <span className="block text-label font-medium text-ink2">
            Reason <span className="font-normal text-ink3">optional</span>
          </span>
          <textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={200}
            rows={3}
            placeholder={DEFAULT_JOIN_REASON}
            className={`${CONTROL} h-auto min-h-[88px] py-2.5`}
          />
        </label>
      </form>
    </Drawer>
  );
}

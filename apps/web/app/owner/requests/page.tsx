'use client';

import { useState } from 'react';
import { useAlert } from '../../../components/ui/AlertDialog';
import { authedFetch, useApi } from '../../../lib/useApi';
import { useLiveReload } from '../../../lib/live';
import { formatDate } from '../../../lib/dates';
import { Card } from '../../../components/ui/primitives';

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
  status: 'pending' | 'approved' | 'rejected' | 'used';
  reason: string | null;
  decidedByName: string | null;
  decisionNote: string | null;
  usedAt: string | null;
  createdAt: string;
}

export default function RequestsPage() {
  const joins = useApi<{ pending: Pending[] }>('/owner/employees/pending');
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
    leave.reload();
    photos.reload();
  }, ['requests']);

  const [busy, setBusy] = useState<string | null>(null);
  /** The rejection note being typed, keyed by leave id. */
  const [notes, setNotes] = useState<Record<string, string>>({});
  const alert = useAlert();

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
  const guard = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    await alert.run(action);
    setBusy(null);
  };

  const confirm = (message: string) =>
    alert.show({ tone: 'success', title: 'Done', message });

  const decideJoin = (person: Pending, action: 'approve' | 'reject') =>
    void guard(person.id, async () => {
      const body = action === 'reject' ? { reason: 'Not recognised as staff' } : {};
      await authedFetch(`/owner/employees/${person.id}/${action}`, { method: 'POST', body });
      confirm(
        action === 'approve'
          ? `${person.name} can now record attendance.`
          : `${person.name}’s request was rejected.`,
      );
      joins.reload();
    });

  const decideLeave = (request: LeaveRequest, status: 'approved' | 'rejected') =>
    void guard(request.id, async () => {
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
    void guard(request.id, async () => {
      const note = notes[request.id]?.trim();
      await authedFetch(`/owner/photo-requests/${request.id}/decision`, {
        method: 'POST',
        body: { status, ...(note ? { note } : {}) },
      });
      confirm(
        status === 'approved'
          ? `${request.name} can now take one new photo. The approval is used up as soon as they do.`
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
      <div>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
          Requests
        </h1>
        <p className="mt-1 text-body text-ink3">
          People waiting on you. Nobody is blocked once these are cleared.
        </p>
      </div>

      {/* Decisions report through the alert dialog, so a failure interrupts rather
          than appearing in a banner above a list the owner has already scrolled past. */}

      {/* The three counts, in the console's joined-cell grid. */}
      <ul className="grid grid-cols-3 gap-px overflow-hidden rounded-card border border-line bg-line/60">
        <li className="bg-surface p-4">
          <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
            Staff to approve
          </span>
          <span className="tnum mt-2 block text-kpi text-ink">{waiting.length}</span>
        </li>
        <li className="bg-surface p-4">
          <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
            Leave to decide
          </span>
          <span className="tnum mt-2 block text-kpi text-ink">{pendingLeave.length}</span>
        </li>
        <li className="bg-surface p-4">
          <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
            Photo updates
          </span>
          <span className="tnum mt-2 block text-kpi text-ink">{pendingPhotos.length}</span>
        </li>
      </ul>

      {/* ---- staff approvals -------------------------------------------- */}
      <Card title="Staff approvals" meta="Sheet 01">
        <p className="text-body text-ink3">
          Somebody has to recognise them. Nobody can record attendance until you
          approve them.
        </p>

        {joins.loading && !joins.data && (
          <p className="mt-4 text-body text-ink3">Loading…</p>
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
                  <button
                    type="button"
                    disabled={busy === person.id}
                    onClick={() => decideJoin(person, 'approve')}
                    className="btn btn-success btn-sm"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={busy === person.id}
                    onClick={() => decideJoin(person, 'reject')}
                    className="btn btn-danger btn-sm"
                  >
                    Reject
                  </button>
                </div>
              </li>
            ))}
          </ul>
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
          <p className="mt-4 text-body text-ink3">Loading…</p>
        )}
        {leave.error && (
          <p role="alert" className="mt-4 text-body text-leave">
            {leave.error}
          </p>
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
                      <button
                        type="button"
                        disabled={busy === request.id}
                        onClick={() => decideLeave(request, 'approved')}
                        className="btn btn-success btn-sm"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        disabled={busy === request.id}
                        onClick={() => decideLeave(request, 'rejected')}
                        className="btn btn-danger btn-sm"
                      >
                        Reject
                      </button>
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
                      className="mt-1.5 h-11 w-full border border-line bg-raised px-3 text-body text-ink placeholder:text-ink3"
                    />
                  </label>
                </li>
              );
            })}
          </ul>
        )}

        {decidedLeave.length > 0 && (
          <>
            <h3 className="mt-6 border-b border-line pb-2 font-display text-label font-semibold uppercase tracking-wide text-ink2">
              Already decided
            </h3>
            <ul className="divide-y divide-line">
              {decidedLeave.map((request) => (
                <li key={request.id} className="flex flex-wrap items-baseline justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <span className="text-body font-medium text-ink">{request.name}</span>
                    <span className="tnum ml-2 text-body text-ink3">
                      {formatDate(request.fromDate)} → {formatDate(request.toDate)}
                    </span>
                    {request.decisionNote && (
                      <span className="block text-label text-ink3">{request.decisionNote}</span>
                    )}
                  </div>
                  <span
                    className={`shrink-0 rounded-pill border border-line px-2 py-0.5 text-label font-medium ${
                      request.status === 'approved'
                        ? 'bg-present-soft/18 text-present'
                        : 'bg-leave-soft/18 text-leave'
                    }`}
                  >
                    {/* A letter alongside the colour, per §4's accessibility rule. */}
                    <span aria-hidden="true">
                      {request.status === 'approved' ? '✓' : '✕'}
                    </span>{' '}
                    {request.status}
                    {request.decidedByName ? ` · ${request.decidedByName}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </>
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
          <p className="mt-4 text-body text-ink3">Loading…</p>
        )}
        {photos.error && (
          <p role="alert" className="mt-4 text-body text-leave">
            {photos.error}
          </p>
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
                     * THE PHOTO BEING REPLACED, not the one being proposed — there is
                     * no proposed one yet. "Does this still look like Priya?" is the
                     * question, and it cannot be answered without seeing it.
                     *
                     * A plain <img>: the source is a short-lived signed link to private
                     * storage, which next/image has no permanent host to fetch from.
                     */}
                    <span className="h-14 w-14 shrink-0 overflow-hidden rounded-card border border-line bg-raised">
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

                    <div className="min-w-0">
                      <p className="font-medium text-ink">{request.name}</p>
                      <p className="mt-0.5 font-mono text-label uppercase tracking-[0.08em] text-ink3">
                        {request.employeeCode ?? '—'}
                        {request.department ? ` · ${request.department}` : ''}
                      </p>
                      <p className="mt-1 text-label text-ink3">
                        Asked {formatDate(request.createdAt.slice(0, 10))}
                      </p>
                      {request.reason && (
                        <p className="mt-2 border-l-2 border-line pl-3 text-body text-ink2">
                          {request.reason}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      disabled={busy === request.id}
                      onClick={() => decidePhoto(request, 'approved')}
                      className="btn btn-success btn-sm"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={busy === request.id}
                      onClick={() => decidePhoto(request, 'rejected')}
                      className="btn btn-danger btn-sm"
                    >
                      Reject
                    </button>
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
                    className="mt-1.5 h-11 w-full border border-line bg-raised px-3 text-body text-ink placeholder:text-ink3"
                  />
                </label>
              </li>
            ))}
          </ul>
        )}

        {decidedPhotos.length > 0 && (
          <>
            <h3 className="mt-6 border-b border-line pb-2 font-display text-label font-semibold uppercase tracking-wide text-ink2">
              Already decided
            </h3>
            <ul className="divide-y divide-line">
              {decidedPhotos.map((request) => (
                <li
                  key={request.id}
                  className="flex flex-wrap items-baseline justify-between gap-3 py-3"
                >
                  <div className="min-w-0">
                    <span className="text-body font-medium text-ink">{request.name}</span>
                    <span className="tnum ml-2 text-body text-ink3">
                      {formatDate(request.createdAt.slice(0, 10))}
                    </span>
                    {request.decisionNote && (
                      <span className="block text-label text-ink3">
                        {request.decisionNote}
                      </span>
                    )}
                  </div>
                  <span
                    className={`shrink-0 rounded-pill border border-line px-2 py-0.5 text-label font-medium ${
                      request.status === 'rejected'
                        ? 'bg-leave-soft/18 text-leave'
                        : 'bg-present-soft/18 text-present'
                    }`}
                  >
                    {/* A letter alongside the colour, per §4's accessibility rule.
                        'used' is its own state on purpose: an approval that has been
                        spent is not one still standing open. */}
                    <span aria-hidden="true">
                      {request.status === 'rejected' ? '✕' : '✓'}
                    </span>{' '}
                    {request.status === 'used' ? 'photo taken' : request.status}
                    {request.decidedByName ? ` · ${request.decidedByName}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
    </div>
  );
}

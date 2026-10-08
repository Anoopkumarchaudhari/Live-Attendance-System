'use client';

import { useState } from 'react';
import { authedFetch, useApi } from '../../../lib/useApi';
import { useLiveReload } from '../../../lib/live';
import { Button } from '../../../components/ui/primitives';
import { formatDate, formatDateTime } from '../../../lib/dates';

/**
 * §9 Announcements — what the company has told you, and what you have acknowledged.
 *
 * READ-ONLY EXCEPT FOR ONE BUTTON. An employee cannot post; the only thing they write
 * here is their own receipt, and that is the one thing an owner cannot write for them
 * (0018's `self_marks`). It is why "seen by 7 of 12" on the owner's screen means
 * anything at all.
 *
 * EXPIRED NOTICES STAY, dimmed, for a month. Somebody who remembers being told about a
 * shift change last week has to be able to find it after it comes off the board — a
 * notice with no history is one that cannot be pointed at afterwards, by either side.
 */

interface Announcement {
  id: string;
  title: string;
  body: string;
  urgent: boolean;
  startsOn: string;
  endsOn: string;
  writtenBy: string;
  expired: boolean;
  readAt: string | null;
}

interface Payload {
  today: string;
  announcements: Announcement[];
}

export default function EmployeeAnnouncementsPage() {
  const { data, error, loading, reload } = useApi<Payload>('/me/announcements');

  // A notice posted, reworded or taken down while the board is open.
  useLiveReload(reload, ['notices']);
  /** Which notice is being acknowledged. One at a time; the list is short. */
  const [marking, setMarking] = useState<string | null>(null);

  const markRead = async (id: string) => {
    setMarking(id);
    try {
      await authedFetch(`/me/announcements/${id}/read`, { method: 'POST' });
      reload();
    } catch {
      /*
       * Silent, and the button stays. A receipt that failed must not look like one that
       * landed: showing this person "Read" while their employer's screen says otherwise
       * is exactly the disagreement receipts exist to prevent.
       */
    } finally {
      setMarking(null);
    }
  };

  if (loading && !data) return <p className="text-body text-ink3">Loading…</p>;
  if (error)
    return (
      <p role="alert" className="text-body text-leave">
        {error}
      </p>
    );

  const announcements = data?.announcements ?? [];
  const unread = announcements.filter((n) => !n.readAt && !n.expired).length;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
          Notifications
        </h1>
        <p className="mt-1 max-w-2xl text-body text-ink2">
          Notifications from your employer.{' '}
          {unread > 0 ? (
            <>
              <span className="tnum font-medium text-ink">{unread}</span>{' '}
              {unread === 1 ? 'is' : 'are'} waiting to be read.
            </>
          ) : (
            'You are up to date.'
          )}
        </p>
      </header>

      {announcements.length === 0 ? (
        <p className="rounded-card border border-line bg-surface px-4 py-6 text-body text-ink3">
          Nothing has been posted. Anything your employer announces shows up here.
        </p>
      ) : (
        <ul className="space-y-3">
          {announcements.map((notice) => (
            <li
              key={notice.id}
              className={`rounded-card border bg-surface p-4 ${
                notice.expired
                  ? 'border-line/60 opacity-60'
                  : notice.readAt
                    ? 'border-line'
                    : // Unread and live: the left edge is the only thing that has to be
                      // seen from a scroll, so it carries the state rather than a chip.
                      'border-line border-l-4 border-l-leave'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    {notice.urgent && !notice.expired && (
                      <span className="rounded-pill bg-leave-soft/20 px-2 py-0.5 text-label font-semibold uppercase tracking-[0.04em] text-leave">
                        Urgent
                      </span>
                    )}
                    <h2 className="font-display text-body font-bold uppercase tracking-wide text-brand-ink">
                      {notice.title}
                    </h2>
                  </div>
                  {/* The line breaks their employer typed, kept as typed. */}
                  <p className="mt-1 whitespace-pre-line text-body text-ink2">
                    {notice.body}
                  </p>
                  <p className="tnum mt-2 text-label text-ink3">
                    {formatDate(notice.startsOn)}
                    {notice.expired ? ` · finished ${formatDate(notice.endsOn)}` : ''} · by{' '}
                    {notice.writtenBy}
                  </p>
                </div>

                <div className="shrink-0 text-right">
                  {notice.readAt ? (
                    /*
                     * The time is shown, not just a tick. This is a record your employer
                     * can see and may quote back — you should be able to see exactly
                     * what it says about you.
                     */
                    <p className="text-label text-present">
                      Read
                      <span className="tnum block text-ink3">
                        {formatDateTime(notice.readAt)}
                      </span>
                    </p>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void markRead(notice.id)}
                      disabled={marking === notice.id}
                      disabledReason="Saving…"
                      title="Tells your employer you have seen this."
                    >
                      {marking === notice.id ? 'Saving…' : 'Mark as read'}
                    </Button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

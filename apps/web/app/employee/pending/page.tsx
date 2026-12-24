'use client';

import { useApi } from '../../../lib/useApi';
import { useLiveReload } from '../../../lib/live';
import { formatDate } from '../../../lib/dates';
import { ListSkeleton, ErrorNote } from '../../../components/ui/primitives';

/**
 * §9 Pending — the one screen an unapproved employee can reach.
 *
 * Status badge, company name, request date. Nothing else, and nothing else is
 * reachable: the server refuses every other route for a pending account, so this page
 * is not what enforces it.
 */

interface Status {
  status: 'pending' | 'approved' | 'rejected' | 'inactive' | 'deleted';
  companyName: string;
  requestedAt: string;
  rejectionReason: string | null;
}

const BADGE: Record<string, { label: string; className: string }> = {
  pending: { label: 'Awaiting approval', className: 'bg-warn-soft/18 text-warn' },
  approved: { label: 'Approved', className: 'bg-present-soft/18 text-present' },
  rejected: { label: 'Not approved', className: 'bg-absent-soft/18 text-absent' },
  inactive: { label: 'No longer active', className: 'bg-raised text-ink2' },
  /*
   * Barely reachable, and kept anyway. A removed account is dropped from the login
   * directory and its sessions are revoked, so in practice the person is signed out
   * before they could open this — but the union has the value, and a badge falling
   * through to "Awaiting approval" would tell somebody who has been removed that their
   * employer is still thinking about it.
   */
  deleted: { label: 'Removed', className: 'bg-absent-soft/18 text-absent' },
};

export default function PendingPage() {
  const { data, error, loading, reload } = useApi<Status>('/me/status');

  /**
   * THE ANSWER ARRIVES ON THIS SCREEN. It used to say "check back here, or sign in again
   * later", because nothing ever re-read the status. The shell moves an approved person
   * on to their console; this is what shows a refusal, and its reason, to the one who
   * stays.
   */
  useLiveReload(reload, ['account']);

  if (loading && !data) return <ListSkeleton rows={4} label="Loading…" />;
  // Only the first load has nothing to fall back on; a refetch that fails keeps what is
  // on screen and is reported above it.
  if (error && !data) return <ErrorNote message={error} onRetry={reload} retrying={loading} />;
  if (!data) return null;

  const badge = BADGE[data.status] ?? BADGE.pending;

  return (
    <div className="mx-auto max-w-md">
      <div className="rounded-card border border-line bg-surface p-6">
        {/* A word alongside the colour — the badge must read without colour vision. */}
        <p className={`inline-flex items-center gap-2 rounded-pill px-3 py-1 text-body font-medium ${badge?.className}`}>
          <span aria-hidden="true">●</span>
          {badge?.label}
        </p>

        <dl className="mt-5 space-y-3 text-body">
          <div className="flex justify-between gap-4">
            <dt className="text-ink3">Company</dt>
            <dd className="font-medium text-ink">{data.companyName}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-ink3">Requested</dt>
            <dd className="font-medium text-ink">
              {formatDate(data.requestedAt)}
            </dd>
          </div>
        </dl>

        {data.status === 'pending' && (
          <p className="mt-5 text-body leading-relaxed text-ink3">
            Your employer has been notified. You cannot record attendance until they
            approve you. This screen updates by itself when they decide — if it has
            not, sign in again later.
          </p>
        )}

        {data.status === 'rejected' && (
          <p className="mt-5 text-body leading-relaxed text-ink3">
            {data.rejectionReason
              ? `Reason given: ${data.rejectionReason}`
              : 'Your employer did not approve this request. Speak to them directly.'}
          </p>
        )}
      </div>
    </div>
  );
}

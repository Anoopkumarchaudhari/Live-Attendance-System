'use client';

import { useCallback, useEffect, useState } from 'react';
import type { AnnouncementAudience } from '@liveattendance/shared';
import { Drawer } from '../../../components/ui/Drawer';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import { Button, ListSkeleton, ErrorNote } from '../../../components/ui/primitives';
import { DeviceAlerts } from '../../../components/console/DeviceAlerts';
import { useAlert } from '../../../components/ui/AlertDialog';
import { authedFetch, useApi } from '../../../lib/useApi';
import { useLiveReload } from '../../../lib/live';
import { formatDate, formatDateTime } from '../../../lib/dates';
import { CONTROL_BARE, CONTROL_AREA } from '../../../components/ui/Form';

/**
 * §8 Announcements — the noticeboard, and who has read what.
 *
 * WHY THE COUNT IS ON EVERY ROW. "Did they see it?" is the first question anybody asks
 * after posting a notice, and a board that cannot answer gets used twice and abandoned.
 * The number is also the thing that makes a notice defensible later — "everyone was told
 * about the shift change" is a claim; "seen by 11 of 12, and here are the names" is not.
 *
 * WHAT AN OWNER CANNOT DO HERE, deliberately: mark somebody else's notice read. The
 * receipt is written by the reader alone (0018's `self_marks`), which is the only reason
 * the count is worth printing at all — the person it persuades cannot write it.
 */

interface Announcement {
  id: string;
  title: string;
  body: string;
  audience: AnnouncementAudience;
  urgent: boolean;
  startsOn: string;
  endsOn: string;
  writtenBy: string;
  updatedAt: string;
  live: boolean;
  expired: boolean;
  seenCount: number;
  audienceSize: number;
}

interface Payload {
  today: string;
  announcements: Announcement[];
}

interface Reader {
  id: string;
  name: string;
  employeeCode: string | null;
  readAt: string | null;
}

interface Employee {
  id: string;
  name: string;
  employeeCode: string | null;
  department: string | null;
}

export default function AnnouncementsPage() {
  const { data, error, loading, reload } = useApi<Payload>('/owner/announcements');
  /** The roster, for the recipient picker. Silent: a filter list, not the page. */
  const roster = useApi<{ employees: Employee[] }>('/owner/employees', { silent: true });

  // The board, kept in step with a second tab or a second device editing it. The form
  // and the readers drawer hold their own state, so a re-read does not disturb either.
  useLiveReload(reload, ['notices']);

  /** null = closed, 'new' = writing a fresh one, otherwise the notice being edited. */
  const [editing, setEditing] = useState<Announcement | 'new' | null>(null);
  /** Which notice's readers are open. Separate state from the list — see ReadersDrawer. */
  const [inspecting, setInspecting] = useState<Announcement | null>(null);

  if (loading && !data) return <ListSkeleton rows={4} label="Loading…" />;
  // Only the first load has nothing to fall back on; a refetch that fails keeps what is
  // on screen and is reported above it.
  if (error && !data) return <ErrorNote message={error} onRetry={reload} retrying={loading} />;

  const announcements = data?.announcements ?? [];

  return (
    <div className="space-y-6">
      {/* A line about what this screen is, beside the one action — the header used to be
          an empty strip with a button at its far end. */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-body text-ink3">
          Notices to your staff. An urgent one takes the strip across the top of every
          screen until each person marks it read.
        </p>
        <Button onClick={() => setEditing('new')}>Write a notification</Button>
      </header>

      {/*
        ABOVE THE BOARD, because the two are different kinds of thing and this is the one
        that is waiting on the owner: what the system noticed (one phone used for several
        accounts — 0032), as opposed to what the owner wrote. Renders nothing when there
        is nothing to show, which is nearly always.
      */}
      <DeviceAlerts />

      {announcements.length === 0 ? (
        <p className="rounded-card border border-line bg-surface px-4 py-6 text-body text-ink3">
          Nothing posted yet. A notification appears on every screen your staff open — and an
          urgent one takes the strip across the top until each person marks it read.
        </p>
      ) : (
        <ul className="space-y-3">
          {announcements.map((notice) => (
            <li
              key={notice.id}
              className={`rounded-card border bg-surface p-4 ${
                // Expired notices are dimmed, not hidden: a board that quietly drops
                // what it said last week is one nobody can be held to.
                notice.expired ? 'border-line/60 opacity-60' : 'border-line'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    {notice.urgent && (
                      <span className="rounded-pill bg-absent-soft/20 px-2 py-0.5 text-label font-semibold uppercase tracking-[0.04em] text-absent">
                        Urgent
                      </span>
                    )}
                    <h2 className="font-display text-body font-bold uppercase tracking-wide text-brand-ink">
                      {notice.title}
                    </h2>
                  </div>
                  {/* The owner's own line breaks, kept. Three short lines meant three. */}
                  <p className="mt-1 whitespace-pre-line text-body text-ink2">
                    {notice.body}
                  </p>
                  <p className="tnum mt-2 text-label text-ink3">
                    {formatDate(notice.startsOn)} → {formatDate(notice.endsOn)}
                    {' · '}
                    {notice.audience === 'everyone'
                      ? 'Everyone'
                      : `${notice.audienceSize} ${notice.audienceSize === 1 ? 'person' : 'people'}`}
                    {' · '}
                    {notice.expired ? 'Finished' : notice.live ? 'On the board' : 'Scheduled'}
                    {' · by '}
                    {notice.writtenBy}
                  </p>
                </div>

                <div className="flex shrink-0 flex-col items-end gap-2">
                  {/*
                   * THE COUNT IS THE CONTROL, so it is a button rather than a label:
                   * "seen by 7 of 12" is a fact, and the five names behind it are the
                   * thing an owner acts on.
                   */}
                  <button
                    type="button"
                    onClick={() => setInspecting(notice)}
                    className="text-right text-body text-ink2 underline-offset-2 hover:text-ink hover:underline"
                    title="See who has read it, and who has not"
                  >
                    <span className="tnum font-semibold text-ink">
                      {notice.seenCount}
                    </span>{' '}
                    of <span className="tnum">{notice.audienceSize}</span> read
                  </button>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setEditing(notice)}
                    >
                      Edit
                    </Button>
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <NoticeDrawer
        // Keyed so the form reseeds per notice — a `useState` initialiser runs once per
        // mount, and without this the second edit of a session opens holding the first
        // one's words.
        key={editing === 'new' ? 'new' : (editing?.id ?? 'none')}
        notice={editing}
        employees={roster.data?.employees ?? []}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          reload();
        }}
      />

      <ReadersDrawer notice={inspecting} onClose={() => setInspecting(null)} />
    </div>
  );
}

/**
 * Who has read it, and who has not.
 *
 * FETCHED ON OPEN, never with the list. The list needs two integers per row; this needs
 * a roster join per notice, and loading it for every row to fill a drawer nobody pressed
 * is the mistake the attendance table's eye icon exists to avoid.
 */
function ReadersDrawer({
  notice,
  onClose,
}: {
  notice: Announcement | null;
  onClose: () => void;
}) {
  const [readers, setReaders] = useState<Reader[] | null>(null);
  const alert = useAlert();

  useEffect(() => {
    if (!notice) {
      setReaders(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const found = await alert.run(() =>
        authedFetch<{ readers: Reader[] }>(`/owner/announcements/${notice.id}/readers`),
      );
      if (!cancelled && found) setReaders(found.readers);
    })();
    return () => {
      cancelled = true;
    };
  }, [notice, alert]);

  const unread = (readers ?? []).filter((r) => !r.readAt);

  return (
    <Drawer
      open={notice !== null}
      onClose={onClose}
      title={notice ? `Read by — ${notice.title}` : ''}
    >
      {readers === null ? (
        <p className="text-body text-ink3">Loading…</p>
      ) : (
        <>
          {/*
           * The people who have NOT read it come first. That is the half an owner acts
           * on — the read list is reassurance, the unread list is a to-do.
           */}
          <p className="text-body text-ink2">
            <span className="tnum font-semibold text-ink">{unread.length}</span> of{' '}
            <span className="tnum">{readers.length}</span> have not read this yet.
          </p>

          <ul className="mt-4 divide-y divide-line border-y border-line">
            {readers.map((reader) => (
              <li
                key={reader.id}
                className="flex flex-wrap items-baseline justify-between gap-2 py-2"
              >
                <span className="text-body text-ink">
                  {reader.name}
                  {reader.employeeCode && (
                    <span className="ml-2 font-mono text-mono text-ink3">
                      {reader.employeeCode}
                    </span>
                  )}
                </span>
                {reader.readAt ? (
                  <span className="tnum text-label text-present">
                    {formatDateTime(reader.readAt)}
                  </span>
                ) : (
                  <span className="text-label text-ink3">Not yet</span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

    </Drawer>
  );
}

/**
 * Writing one, or changing what it says.
 *
 * THE WARNING ABOUT RECEIPTS IS ON THE FORM, not in the response. An owner correcting a
 * typo should know before they save that rewording resets every receipt — the notice
 * goes back to unread for everybody, which is correct (a receipt records "saw THESE
 * words") and is not something to discover from a count that dropped to zero.
 */
function NoticeDrawer({
  notice,
  employees,
  onClose,
  onSaved,
}: {
  notice: Announcement | 'new' | null;
  employees: Employee[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const existing = notice && notice !== 'new' ? notice : null;

  const [title, setTitle] = useState(existing?.title ?? '');
  const [body, setBody] = useState(existing?.body ?? '');
  const [urgent, setUrgent] = useState(existing?.urgent ?? false);
  const [audience, setAudience] = useState<AnnouncementAudience>(
    existing?.audience ?? 'everyone',
  );
  const [chosen, setChosen] = useState<Set<string>>(() => new Set());
  const [startsOn, setStartsOn] = useState(existing?.startsOn ?? '');
  const [endsOn, setEndsOn] = useState(existing?.endsOn ?? '');
  const [saving, setSaving] = useState(false);
  /**
   * Whether the names on an existing "chosen" notice have been read back yet.
   *
   * Save is held until they have. The read is asynchronous, and a quick Save before it
   * landed sent `recipientIds: []` — which silently emptied the audience of the notice
   * being edited, with nothing on screen to say so.
   */
  const [audienceReady, setAudienceReady] = useState(
    !existing || existing.audience !== 'chosen',
  );
  const alert = useAlert();

  /*
   * Which names were on an existing notice is not in the list response — it carries a
   * COUNT, because the list draws a count. Read here, on open, for the one notice being
   * edited, from the readers endpoint that already knows the audience.
   */
  useEffect(() => {
    if (!existing || existing.audience !== 'chosen') return;
    let cancelled = false;
    void authedFetch<{ readers: Reader[] }>(`/owner/announcements/${existing.id}/readers`)
      .then((found) => {
        if (cancelled) return;
        setChosen(new Set(found.readers.map((r) => r.id)));
        setAudienceReady(true);
      })
      .catch((err: unknown) => {
        // Said, not swallowed: the picker opens empty and Save stays held, so the owner
        // knows to re-choose rather than discovering an emptied audience later.
        if (!cancelled) alert.showError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [existing, alert]);

  const toggle = (id: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const rewritten =
    existing !== null && (existing.title !== title || existing.body !== body);

  const save = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      setSaving(true);
      await alert.run(async () => {
        const payload = {
          title,
          body,
          urgent,
          audience,
          recipientIds: audience === 'chosen' ? [...chosen] : [],
          ...(startsOn ? { startsOn } : {}),
          ...(endsOn ? { endsOn } : {}),
        };

        if (existing) {
          const result = await authedFetch<{ receiptsCleared: number }>(
            `/owner/announcements/${existing.id}`,
            { method: 'PATCH', body: payload },
          );
          onSaved();
          if (result.receiptsCleared > 0) {
            // Said out loud, because it destroyed evidence the owner was relying on.
            alert.show({
              tone: 'success',
              title: 'Notification updated',
              message: `The wording changed, so ${result.receiptsCleared} read ${
                result.receiptsCleared === 1 ? 'receipt was' : 'receipts were'
              } cleared. Everyone will see it again.`,
            });
          }
        } else {
          await authedFetch('/owner/announcements', { method: 'POST', body: payload });
          onSaved();
        }
      });
      setSaving(false);
    },
    [alert, audience, body, chosen, endsOn, existing, onSaved, startsOn, title, urgent],
  );

  /**
   * Asks first. A notice is the company's word to everybody at once, and deleting one
   * takes it back from people who may have acted on it — the read receipts on it go with
   * it, so afterwards there is no record that it was ever posted or seen.
   */
  const [confirmRemove, setConfirmRemove] = useState(false);

  const remove = useCallback(async () => {
    if (!existing) return;
    setConfirmRemove(false);
    setSaving(true);
    await alert.run(async () => {
      await authedFetch(`/owner/announcements/${existing.id}`, { method: 'DELETE' });
      onSaved();
    });
    setSaving(false);
  }, [alert, existing, onSaved]);

  const field = CONTROL_BARE;

  return (
    <Drawer
      open={notice !== null}
      onClose={onClose}
      title={existing ? 'Edit notification' : 'Write a notification'}
      footer={
        <div className="flex gap-2">
          {existing ? (
            <Button
              variant="leave"
              onClick={() => setConfirmRemove(true)}
              disabled={saving}
              disabledReason="Saving."
            >
              Remove
            </Button>
          ) : (
            <Button variant="secondary" className="flex-1" onClick={onClose}>
              Cancel
            </Button>
          )}
          <Button
            type="submit"
            form="notice-form"
            className="flex-1"
            disabled={
              saving || !audienceReady || title.trim().length < 3 || body.trim().length < 3
            }
            disabledReason={
              saving
                ? 'Saving…'
                : !audienceReady
                  ? 'Reading who this notice was sent to, so the list is not emptied by mistake.'
                  : 'A notification needs a title and a message.'
            }
          >
            {saving ? 'Saving…' : existing ? 'Save' : 'Post it'}
          </Button>
        </div>
      }
    >
      {notice && (
        <form id="notice-form" onSubmit={save} className="space-y-4">
          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">Title</span>
            <input
              required
              minLength={3}
              maxLength={120}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Office shut on Friday"
              className={field}
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">Message</span>
            <textarea
              required
              minLength={3}
              maxLength={4000}
              rows={5}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder="The building has a power shutdown all day. Work from home and mark your attendance as usual."
              className={CONTROL_AREA}
            />
          </label>

          {/*
           * THE RESET, SAID BEFORE IT HAPPENS. Shown only once the wording has actually
           * changed, so it is a consequence of what this person just typed rather than a
           * standing warning they learn to look past.
           */}
          {rewritten && (
            <p role="status" className="text-label text-warn">
              You have changed the wording, so the {existing.seenCount} read{' '}
              {existing.seenCount === 1 ? 'receipt' : 'receipts'} on this notification will be
              cleared and everyone will see it again. A receipt records that somebody saw
              a particular sentence — keeping it against a different one would be untrue.
            </p>
          )}

          <fieldset className="block">
            <legend className="mb-1 block text-label font-medium text-ink2">Who</legend>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['everyone', 'Everyone'],
                  ['chosen', 'Choose people'],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={value}
                  className={`flex items-center gap-2 border px-3 py-1.5 text-body ${
                    audience === value
                      ? 'border-brand bg-brand-wash text-brand-ink'
                      : 'border-line text-ink2'
                  }`}
                >
                  <input
                    type="radio"
                    name="audience"
                    checked={audience === value}
                    onChange={() => setAudience(value)}
                  />
                  {label}
                </label>
              ))}
            </div>

            {audience === 'chosen' && (
              <div className="mt-3 max-h-56 space-y-1 overflow-y-auto rounded-ctl border border-line p-2">
                {employees.length === 0 ? (
                  <p className="p-2 text-label text-ink3">
                    Nobody on the roster yet.
                  </p>
                ) : (
                  employees.map((person) => (
                    <label
                      key={person.id}
                      className="flex items-center gap-2 px-1 py-1 text-body text-ink2"
                    >
                      <input
                        type="checkbox"
                        checked={chosen.has(person.id)}
                        onChange={() => toggle(person.id)}
                      />
                      <span className="text-ink">{person.name}</span>
                      {person.employeeCode && (
                        <span className="font-mono text-mono text-ink3">
                          {person.employeeCode}
                        </span>
                      )}
                    </label>
                  ))
                )}
              </div>
            )}
            <span className="mt-1 block text-label text-ink3">
              {audience === 'everyone'
                ? 'Everyone approved on the roster, including people who join later.'
                : `${chosen.size} chosen. Only these people can see the notification at all.`}
            </span>
          </fieldset>

          <label className="flex items-start gap-2 text-body">
            <input
              type="checkbox"
              className="mt-1"
              checked={urgent}
              onChange={(event) => setUrgent(event.target.checked)}
            />
            <span>
              Urgent
              <span className="block text-label text-ink3">
                Takes the strip across the top of every screen until each person marks it
                read. Use it rarely — a banner that is always there is one people stop
                seeing.
              </span>
            </span>
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-label font-medium text-ink2">From</span>
              <input
                type="date"
                value={startsOn}
                onChange={(event) => setStartsOn(event.target.value)}
                className={field}
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-label font-medium text-ink2">Until</span>
              <input
                type="date"
                value={endsOn}
                min={startsOn || undefined}
                onChange={(event) => setEndsOn(event.target.value)}
                className={field}
              />
            </label>
          </div>
          <span className="block text-label text-ink3">
            Leave these empty for today through a week today. A notification always ends —
            otherwise the board fills with things nobody has taken down.
          </span>
        </form>
      )}
      <ConfirmDialog
        open={confirmRemove}
        destructive
        title="Delete this notification?"
        message={
          "It disappears from every employee's Notifications page, including for anyone who " +
          'has already read it.\n\nThe record of who read it goes with it, so there ' +
          'will be nothing afterwards to show it was posted.'
        }
        confirmLabel="Delete"
        busy={saving}
        busyLabel="Deleting…"
        onConfirm={() => void remove()}
        onCancel={() => setConfirmRemove(false)}
      />
    </Drawer>
  );
}

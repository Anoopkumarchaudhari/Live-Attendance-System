'use client';

import { useCallback, useMemo, useState } from 'react';
import { DELEGATE_CHANGEABLE_AREAS, type DelegateArea } from '@liveattendance/shared';
import { Drawer } from '../../../components/ui/Drawer';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import { Button, ListSkeleton, ErrorNote } from '../../../components/ui/primitives';
import { useAlert } from '../../../components/ui/AlertDialog';
import { RevealToggle, CONTROL_BARE } from '../../../components/ui/Form';
import { Segmented } from '../../../components/ui/Segmented';
import { authedFetch, useApi } from '../../../lib/useApi';
import { formatDateTime } from '../../../lib/dates';

/**
 * §8 Permissions — "Designate Owner" accounts, and what each may do, screen by screen.
 *
 * WHAT THIS REPLACES is handing over the owner's password, which is what people do when
 * a supervisor needs to see a rota or a manager has to approve leave while the owner is
 * away. That shares everything — salaries, the roster, the power to correct attendance
 * and approve leave — and leaves an audit trail saying the owner did it.
 *
 * EACH SCREEN HAS A LEVEL: none, view, or view & change. "View" is read-only in the strong
 * sense — the server refuses the change, their database role satisfies no owner-gated
 * policy, and the transaction is opened read-only. "Change" lets them do on that screen
 * what the owner can, with every change recorded under their own name in the change
 * history. Profile and Permissions are never on the list: a delegate who could change
 * this screen could give themselves everything.
 */

interface Delegate {
  id: string;
  name: string;
  email: string;
  permissions: DelegateArea[];
  /** The screens they may change as well as view — always within `permissions`. */
  writePermissions: DelegateArea[];
  isActive: boolean;
  lastLoginAt: string | null;
  /** Set while too many wrong passwords have the account locked. */
  lockedUntil: string | null;
  createdAt: string;
}

/**
 * The shortest password the "set it now" control accepts.
 *
 * Twelve, where the API's own floor is ten: an account that can read a company's whole
 * attendance history, with a password somebody else chose for it, is worth two more
 * characters. Named because three places on this screen have to agree about it.
 */
const MIN_PASSWORD = 12;

/**
 * The screens, in the order they appear in the navigation the delegate would see — which
 * is also the order of the grid in the drawer, so the two read the same way down.
 */
const AREA_LABEL: Record<DelegateArea, string> = {
  dashboard: 'Dashboard',
  employees: 'Employees',
  requests: 'Requests',
  attendance: 'Attendance',
  live: 'Live',
  salary: 'Payroll',
  leaderboard: 'Leaderboard',
  rules: 'Rules',
  holidays: 'Holidays',
  announcements: 'Notifications',
  'offer-letter': 'Offer letter',
  'leaving-letter': 'Leaving letter',
  subscriptions: 'Subscriptions',
};

const AREAS = Object.keys(AREA_LABEL) as DelegateArea[];

/**
 * WHAT A TICK HANDS OVER, where that is more than the name of the screen says.
 *
 * Said under the screen in the grid, at the moment of choosing, because these are the
 * grants an owner would regret making without noticing — everybody's pay, a signature,
 * the logins to the company's own accounts, the power to remove staff.
 */
const AREA_HINT: Partial<Record<DelegateArea, string>> = {
  employees: 'Change includes setting salaries and removing staff.',
  requests: 'Change means approving or rejecting leave, joining and photo requests.',
  attendance: 'Change means correcting days and deciding overtime.',
  salary: 'Shows everyone’s pay.',
  rules: 'Change affects how every day is worked out.',
  'offer-letter': 'Shows your signature and company stamp.',
  'leaving-letter': 'Shows your signature and company stamp.',
  subscriptions: 'Saved logins. Only Change can reveal a password.',
};

const CHANGEABLE: ReadonlySet<DelegateArea> = new Set(DELEGATE_CHANGEABLE_AREAS);

/** One screen's level. 'change' always includes viewing it. */
type Level = 'none' | 'view' | 'change';

const LEVEL_OPTIONS: readonly { value: Level; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'view', label: 'View' },
  { value: 'change', label: 'Change' },
];

/** The screens with nothing to change — Dashboard, Live, Payroll — offer two levels. */
const REPORT_OPTIONS = LEVEL_OPTIONS.filter((option) => option.value !== 'change');

function levelsOf(account: Delegate | null): Record<DelegateArea, Level> {
  const levels = {} as Record<DelegateArea, Level>;
  for (const area of AREAS) {
    levels[area] = account?.writePermissions.includes(area)
      ? 'change'
      : account?.permissions.includes(area)
        ? 'view'
        : 'none';
  }
  return levels;
}

/** "Holidays, Requests" — or null when the list is empty, so a line can be left out. */
function namesOf(areas: readonly DelegateArea[]): string | null {
  const named = AREAS.filter((area) => areas.includes(area)).map((area) => AREA_LABEL[area]);
  return named.length > 0 ? named.join(', ') : null;
}

export default function PermissionsPage() {
  const { data, error, loading, reload } = useApi<{ delegates: Delegate[] }>(
    '/owner/permissions',
  );
  const [editing, setEditing] = useState<Delegate | 'new' | null>(null);

  if (loading && !data) return <ListSkeleton rows={4} label="Loading…" />;
  // Only the first load has nothing to fall back on; a refetch that fails keeps what is
  // on screen and is reported above it.
  if (error && !data) return <ErrorNote message={error} onRetry={reload} retrying={loading} />;

  const delegates = data?.delegates ?? [];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-body text-ink3">
          Designate Owner accounts: people you have given a view of this console, screen
          by screen, without handing over your own sign-in.
        </p>
        <Button onClick={() => setEditing('new')}>Add an account</Button>
      </header>

      {delegates.length === 0 ? (
        <p className="rounded-card border border-line bg-surface px-4 py-6 text-body text-ink3">
          No accounts yet. Add one when somebody else needs a screen here — a supervisor
          checking who is in, a clerk reading attendance before payroll, or a manager
          approving leave while you are away.
        </p>
      ) : (
        <ul className="space-y-3">
          {delegates.map((account) => (
            <li
              key={account.id}
              className={`rounded-card border bg-surface p-4 ${
                account.isActive ? 'border-line' : 'border-line/60 opacity-60'
              }`}
            >
              {/*
                `flex-1` on the text and `shrink-0` on the button, so a long line in the
                text WRAPS instead of claiming the whole row and dropping Manage beneath
                it — which the lock notice below was the first line long enough to do.
              */}
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-body font-bold uppercase tracking-wide text-brand-ink">
                      {account.name}
                    </h2>
                    {!account.isActive && (
                      <span className="rounded-pill bg-absent-soft/20 px-2 py-0.5 text-label font-semibold uppercase tracking-[0.04em] text-absent">
                        Blocked
                      </span>
                    )}
                  </div>
                  {/* What they sign in with. It was a separate username beside the name;
                      the address under it is the whole identity now. */}
                  <p className="mt-1 break-all text-body text-ink2">
                    <span className="text-ink3">Signs in with </span>
                    {account.email}
                  </p>

                  {account.permissions.length === 0 ? (
                    // A list nobody has ticked is an account that can sign in and see
                    // nothing, which looks broken from their side rather than locked.
                    <p className="mt-2 text-label text-warn">
                      No screens given — this account can sign in but see nothing.
                    </p>
                  ) : (
                    <AccessSummary account={account} />
                  )}
                  <p className="tnum mt-1 text-label text-ink3">
                    {account.lastLoginAt
                      ? `Last signed in ${formatDateTime(account.lastLoginAt)}`
                      : 'Never signed in'}
                  </p>

                  {/*
                    LOCKED, AND HOW TO END IT. The sign-in form tells the person they
                    are locked out; nothing told the owner, who is the one they ring.
                    This card went on looking healthy while the account behind it
                    refused the right password — so the lock is stated here, with the
                    time it lifts on its own and the one thing that lifts it sooner.
                  */}
                  {account.lockedUntil && (
                    <p role="status" className="tnum mt-2 text-label text-warn">
                      Locked until {formatDateTime(account.lockedUntil)} — too many wrong
                      passwords. Even the right one is refused until then. Open Manage
                      and set a new password to unlock it now.
                    </p>
                  )}
                </div>

                <Button
                  variant="secondary"
                  size="sm"
                  className="shrink-0"
                  onClick={() => setEditing(account)}
                >
                  Manage
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <AccountDrawer
        // Keyed so the form reseeds per account — the initialiser runs once per mount.
        key={editing === 'new' ? 'new' : (editing?.id ?? 'none')}
        account={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          reload();
        }}
      />
    </div>
  );
}

/**
 * What an account may do, as the owner scans the list: the screens it can CHANGE first,
 * because those are the ones that matter if something goes wrong, then the ones it can
 * only look at.
 */
function AccessSummary({ account }: { account: Delegate }) {
  const changes = namesOf(account.writePermissions);
  const viewsOnly = namesOf(
    account.permissions.filter((area) => !account.writePermissions.includes(area)),
  );
  return (
    <div className="mt-2 space-y-0.5 text-label text-ink3">
      {changes && (
        <p>
          <span className="font-semibold text-ink2">Can change:</span> {changes}
        </p>
      )}
      {viewsOnly && (
        <p>
          <span className="font-semibold text-ink2">View only:</span> {viewsOnly}
        </p>
      )}
    </div>
  );
}

function AccountDrawer({
  account,
  onClose,
  onSaved,
}: {
  account: Delegate | 'new' | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const existing = account && account !== 'new' ? account : null;

  const [name, setName] = useState(existing?.name ?? '');
  const [email, setEmail] = useState(existing?.email ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [levels, setLevels] = useState<Record<DelegateArea, Level>>(() => levelsOf(existing));
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const setLevel = (area: DelegateArea, level: Level) =>
    setLevels((current) => ({ ...current, [area]: level }));

  /**
   * "Every screen at this level" — the quick start for an account that should see
   * everything, or change everything it can. 'change' lands as 'view' on the three
   * reports, which have nothing to change.
   */
  const setEvery = (level: Level) =>
    setLevels(() => {
      const next = {} as Record<DelegateArea, Level>;
      for (const area of AREAS) {
        next[area] = level === 'change' && !CHANGEABLE.has(area) ? 'view' : level;
      }
      return next;
    });

  // The two lists the server stores. A screen they may change is one they may view.
  const { permissions, writePermissions } = useMemo(
    () => ({
      permissions: AREAS.filter((area) => levels[area] !== 'none'),
      writePermissions: AREAS.filter((area) => levels[area] === 'change'),
    }),
    [levels],
  );

  const save = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();

      // Said as a plain refusal, before anything is sent. The field's own `minLength`
      // usually catches this first; this is for the browsers and autofills that do not.
      if (existing && password.length > 0 && password.length < MIN_PASSWORD) {
        alert.show({
          tone: 'error',
          title: 'Password too short',
          message: `The new password needs at least ${MIN_PASSWORD} characters. Make it longer, or clear the box to leave their password as it is.`,
        });
        return;
      }

      setSaving(true);
      await alert.run(async () => {
        if (existing) {
          /*
           * A PASSWORD TYPED INTO THIS FORM IS SAVED WITH IT. It was not: the box sat
           * in the same form as Name and Email, under a Save button that sent
           * everything except what was in it — only the small "Set this password now"
           * beneath it did anything. An owner who typed a new password and pressed
           * Save was told "Saved", handed that password to their supervisor, and the
           * supervisor was then locked out for typing it five times.
           *
           * Too short was refused before this ran (see the top of `save`), so the form
           * never half-saves: the other fields changed and the password silently not.
           */
          const newPassword = password;

          const result = await authedFetch<{ effect: string }>(
            `/owner/permissions/${existing.id}`,
            {
              method: 'PATCH',
              body: { name, email, permissions, writePermissions },
            },
          );

          if (newPassword.length > 0) {
            await authedFetch(`/owner/permissions/${existing.id}/password`, {
              method: 'POST',
              body: { password: newPassword },
            });
          }

          onSaved();
          // The server says WHEN the change bites, because turning an account off and
          // changing its screens do not take effect at the same speed.
          alert.show({
            tone: 'success',
            title: 'Saved',
            message:
              newPassword.length > 0
                ? `${result.effect} The new password is set too: any lock on the account is cleared and any session it had has been ended.`
                : result.effect,
          });
        } else {
          await authedFetch('/owner/permissions', {
            method: 'POST',
            body: { name, email, password, permissions, writePermissions },
          });
          onSaved();
          alert.show({
            tone: 'success',
            title: 'Account created',
            // The address is theirs already, so the only thing left to hand over is the
            // password — and where to use it, which is a button now rather than a URL.
            message: `Give them the password you just set. They sign in with ${email}, using the "Designate Owner" button on the sign-in page.`,
          });
        }
      });
      setSaving(false);
    },
    [alert, email, existing, name, onSaved, password, permissions, writePermissions],
  );

  /** Blocking asks once first — see the button below. Unblocking does not. */
  const [confirmBlock, setConfirmBlock] = useState(false);
  const block = useCallback(async () => {
    if (!existing) return;
    setConfirmBlock(false);
    setSaving(true);
    await alert.run(async () => {
      const result = await authedFetch<{ effect: string }>(
        `/owner/permissions/${existing.id}`,
        { method: 'PATCH', body: { isActive: !existing.isActive } },
      );
      onSaved();
      alert.show({ tone: 'success', title: 'Saved', message: result.effect });
    });
    setSaving(false);
  }, [alert, existing, onSaved]);

  const resetPassword = useCallback(async () => {
    if (!existing || password.length < MIN_PASSWORD) return;
    setSaving(true);
    await alert.run(async () => {
      await authedFetch(`/owner/permissions/${existing.id}/password`, {
        method: 'POST',
        body: { password },
      });
      setPassword('');
      setShowPassword(false);
      alert.show({
        tone: 'success',
        title: 'Password set',
        message: 'Any session that account had has been ended.',
      });
    });
    setSaving(false);
  }, [alert, existing, password]);

  const field = CONTROL_BARE;

  return (
    <Drawer
      open={account !== null}
      onClose={onClose}
      title={existing ? existing.name : 'Add an account'}
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="delegate-form"
            className="flex-1"
            disabled={saving}
            disabledReason="Saving…"
          >
            {saving ? 'Saving…' : existing ? 'Save' : 'Create'}
          </Button>
        </div>
      }
    >
      {account && (
        <form id="delegate-form" onSubmit={save} className="space-y-4">
          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">Name</span>
            <input
              required
              minLength={2}
              value={name}
              onChange={(event) => setName(event.target.value)}
              className={field}
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">Email</span>
            <input
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={field}
            />
            <span className="mt-1 block text-label text-ink3">
              {/* The two facts an owner needs before typing somebody's address: it is
                  what that person will sign in with, and it cannot be one that already
                  has an account like this — said here so the refusal is not a surprise. */}
              This is what they sign in with, and where their sign-in code is sent. One
              address can hold one such account. You are told separately each time this
              account signs in.
            </span>
            {existing && email.trim().toLowerCase() !== existing.email.toLowerCase() && (
              <span className="mt-1 block text-label text-warn">
                Saving will change what this account signs in with, and end any session
                it has open.
              </span>
            )}
          </label>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              {existing ? 'Set a new password' : 'Password'}
            </span>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                required={!existing}
                minLength={MIN_PASSWORD}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="new-password"
                className={`${field} pr-16`}
              />
              <RevealToggle
                shown={showPassword}
                onToggle={() => setShowPassword((v) => !v)}
              />
            </div>
            {existing && (
              <>
                <Button
                  /*
                   * `type="button"`, and it matters: a <button> inside a form submits
                   * it unless told otherwise. This one did — pressing it set the
                   * password AND saved the whole form behind it, two requests and two
                   * dialogs for one press. It does one thing now.
                   */
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="mt-2"
                  onClick={() => void resetPassword()}
                  disabled={saving || password.length < MIN_PASSWORD}
                  disabledReason={`Type a password of at least ${MIN_PASSWORD} characters.`}
                >
                  Set this password now
                </Button>
                <span className="mt-2 block text-label text-ink3">
                  Leave this empty to keep their current password. A new one is set by
                  the button above or by Save, unlocks the account if wrong passwords
                  have locked it, and ends any session it has open.
                </span>
              </>
            )}
          </label>

          <fieldset className="border-t border-line pt-4">
            <legend className="text-label font-medium text-ink2">What they can do</legend>
            <p className="mt-1 text-label text-ink3">
              <span className="font-semibold text-ink2">View</span> — open the screen,
              change nothing. <span className="font-semibold text-ink2">Change</span> —
              also do on it what you can, recorded under their name in your change
              history. Your Profile and this Permissions screen are always yours alone.
            </p>

            {/* The quick start: everything at one level, then adjust screen by screen. */}
            <div className="mt-3 flex flex-wrap items-center gap-2 text-label text-ink3">
              <span>Set every screen to</span>
              {LEVEL_OPTIONS.map((option) => (
                <Button
                  key={option.value}
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setEvery(option.value)}
                >
                  {option.label}
                </Button>
              ))}
            </div>

            <ul className="mt-3 divide-y divide-line">
              {AREAS.map((area) => {
                const changeable = CHANGEABLE.has(area);
                const hint = AREA_HINT[area] ?? (changeable ? null : 'A report — view only.');
                return (
                  <li
                    key={area}
                    // Wraps on a phone, so the switch drops under the name rather than
                    // squeezing it to one word a line.
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="block text-body text-ink">{AREA_LABEL[area]}</span>
                      {hint && <span className="block text-label text-ink3">{hint}</span>}
                    </div>
                    <Segmented<Level>
                      label={`${AREA_LABEL[area]} access`}
                      options={changeable ? LEVEL_OPTIONS : REPORT_OPTIONS}
                      value={levels[area]}
                      onChange={(level) => setLevel(area, level)}
                    />
                  </li>
                );
              })}
            </ul>
          </fieldset>

          {existing && (
            <div className="border-t border-line pt-4">
              <Button
                // Not a submit, for the reason given on the password button above:
                // blocking an account must not also save whatever is in the form.
                type="button"
                // Amber, not red: blocking is undone by the same button, and red is what
                // the irreversible actions on the other screens wear.
                variant={existing.isActive ? 'warn' : 'secondary'}
                onClick={() => (existing.isActive ? setConfirmBlock(true) : void block())}
                disabled={saving}
                disabledReason="Saving…"
              >
                {existing.isActive ? 'Block this account' : 'Unblock this account'}
              </Button>
              {/* Every other account action on this console asks first; this one signs
                  somebody out mid-shift and used to fire on a single tap. */}
              <ConfirmDialog
                open={confirmBlock}
                title={`Block ${existing.name}?`}
                message={
                  `${existing.name} will be signed out now and cannot sign in again until ` +
                  `you unblock them. Their screens and access are kept, so unblocking puts ` +
                  `everything back as it was.`
                }
                confirmLabel="Block"
                busy={saving}
                busyLabel="Blocking…"
                onConfirm={() => void block()}
                onCancel={() => setConfirmBlock(false)}
              />
              <p className="mt-2 text-label text-ink3">
                {existing.isActive
                  ? 'Blocking stops it on its very next request — use this if something looks wrong.'
                  : 'Unblocking lets them sign in again with the same email and password.'}
              </p>
            </div>
          )}
        </form>
      )}
    </Drawer>
  );
}

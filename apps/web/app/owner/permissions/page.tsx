'use client';

import { useCallback, useState } from 'react';
import { DELEGATE_AREAS, type DelegateArea } from '@liveattendance/shared';
import { Drawer } from '../../../components/ui/Drawer';
import { Button } from '../../../components/ui/primitives';
import { useAlert } from '../../../components/ui/AlertDialog';
import { RevealToggle } from '../../../components/ui/Form';
import { authedFetch, useApi } from '../../../lib/useApi';
import { formatDateTime } from '../../../lib/dates';

/**
 * §8 Permissions — accounts that can look at this console and change nothing.
 *
 * WHAT THIS REPLACES is handing over the owner's password, which is what people do when
 * a supervisor needs to see a rota. That shares everything — salaries, the roster, the
 * power to correct attendance and approve leave — and leaves an audit trail saying the
 * owner did it.
 *
 * WHAT THE SCREEN DELIBERATELY CANNOT OFFER is a write permission. There is no "can
 * approve leave" box because there is no such thing to grant: a delegate's requests are
 * refused unless they are a GET, their database role satisfies no owner-gated policy,
 * and their transactions are opened read-only. Three layers, and the checkboxes below
 * choose between screens rather than between powers.
 */

interface Delegate {
  id: string;
  name: string;
  email: string;
  permissions: DelegateArea[];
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

/** The screens, in the order they appear in the navigation the delegate would see. */
const AREA_LABEL: Record<DelegateArea, string> = {
  dashboard: 'Dashboard',
  employees: 'Employees',
  attendance: 'Attendance',
  live: 'Live',
  salary: 'Salary',
  requests: 'Requests',
  holidays: 'Holidays',
  announcements: 'Notifications',
  leaderboard: 'Leaderboard',
  rules: 'Rules',
};

export default function PermissionsPage() {
  const { data, error, loading, reload } = useApi<{ delegates: Delegate[] }>(
    '/owner/permissions',
  );
  const [editing, setEditing] = useState<Delegate | 'new' | null>(null);

  if (loading && !data) return <p className="text-body text-ink3">Loading…</p>;
  if (error)
    return (
      <p role="alert" className="text-body text-leave">
        {error}
      </p>
    );

  const delegates = data?.delegates ?? [];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
            Permissions
          </h1>
          <p className="mt-1 max-w-2xl text-body text-ink2">
            Accounts that can view parts of this console. They sign in with their email, a
            password you set and a code emailed to them, and they cannot change anything —
            only you can.
          </p>
        </div>
        <Button onClick={() => setEditing('new')}>Add an account</Button>
      </header>

      {delegates.length === 0 ? (
        <p className="rounded-card border border-line bg-surface px-4 py-6 text-body text-ink3">
          No accounts yet. Add one when somebody needs to see a screen here without being
          able to change it — a supervisor checking who is in, or a clerk reading
          attendance before payroll.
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
                      <span className="rounded-pill bg-leave-soft/20 px-2 py-0.5 text-label font-semibold uppercase tracking-[0.04em] text-leave">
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

                  <p className="mt-2 text-label text-ink3">
                    {account.permissions.length === 0 ? (
                      // A list nobody has ticked is an account that can sign in and see
                      // nothing, which looks broken from their side rather than locked.
                      <span className="text-warn">
                        No screens ticked — this account can sign in but see nothing.
                      </span>
                    ) : (
                      <>Can view: {account.permissions.map((a) => AREA_LABEL[a]).join(', ')}</>
                    )}
                  </p>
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
  const [permissions, setPermissions] = useState<Set<DelegateArea>>(
    () => new Set(existing?.permissions ?? []),
  );
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const toggle = (area: DelegateArea) =>
    setPermissions((current) => {
      const next = new Set(current);
      if (next.has(area)) next.delete(area);
      else next.add(area);
      return next;
    });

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
              body: { name, email, permissions: [...permissions] },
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
            body: { name, email, password, permissions: [...permissions] },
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
    [alert, email, existing, name, onSaved, password, permissions],
  );

  const block = useCallback(async () => {
    if (!existing) return;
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

  const field = 'h-11 w-full border border-line bg-raised px-3 text-body text-ink';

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
                  has a viewing account — said here so the refusal is not a surprise. */}
              This is what they sign in with, and where their sign-in code is sent. One
              address can hold one viewing account. You are told separately each time
              this account signs in.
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
            <legend className="text-label font-medium text-ink2">
              Screens they can view
            </legend>
            <div className="mt-2 grid grid-cols-2 gap-1">
              {DELEGATE_AREAS.map((area) => (
                <label key={area} className="flex items-center gap-2 py-1 text-body text-ink2">
                  <input
                    type="checkbox"
                    checked={permissions.has(area)}
                    onChange={() => toggle(area)}
                  />
                  {AREA_LABEL[area]}
                </label>
              ))}
            </div>
            <p className="mt-2 text-label text-ink3">
              Viewing only. This account cannot correct attendance, approve anything, post
              a notification or change a setting — whatever is ticked here.
            </p>
          </fieldset>

          {existing && (
            <div className="border-t border-line pt-4">
              <Button
                // Not a submit, for the reason given on the password button above:
                // blocking an account must not also save whatever is in the form.
                type="button"
                variant={existing.isActive ? 'leave' : 'secondary'}
                onClick={() => void block()}
                disabled={saving}
                disabledReason="Saving…"
              >
                {existing.isActive ? 'Block this account' : 'Unblock this account'}
              </Button>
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

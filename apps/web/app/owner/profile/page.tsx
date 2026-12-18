'use client';

import { useState } from 'react';
import {
  CompanyDetailsRequest,
  EmailChangeRequest,
  INDIAN_STATES,
  OwnerProfileRequest,
} from '@liveattendance/shared';
import { authedFetch, useApi } from '../../../lib/useApi';
import { formatDate, formatDateTime } from '../../../lib/dates';
import { Card, ErrorNote, ListSkeleton } from '../../../components/ui/primitives';
import { useAlert } from '../../../components/ui/AlertDialog';
import { Field, FieldRow, Select } from '../../../components/ui/Form';
import { EnterGroup, EnterItem, SwapText } from '../../../components/motion/Enter';
import { ProfilePhoto } from '../../../components/console/ProfilePhoto';
import { CompanyLogo } from '../../../components/console/CompanyLogo';
import { SESSION_CHANGED_EVENT } from '../../../components/console/ConsoleShell';
import { OtpInput } from '../../../components/ui/OtpInput';

/**
 * §8.2 — company and owner profile, the company code, the address, and the change
 * history.
 *
 * THE ADDRESS IS EDITED HERE NOW. It used to be collected on step 1 of owner signup,
 * folded into a disclosure because six optional inputs did not belong in front of
 * somebody creating an account — and then it was never editable again, only displayed,
 * on this page. Both halves of that were wrong in the same direction, so the fields
 * moved to where their output already was.
 */

interface Profile {
  company: {
    name: string;
    companyCode: string;
    /** A short-lived signed link, or null when no logo has been uploaded. */
    logoUrl: string | null;
    gstin: string | null;
    organizationSize: number;
    timezone: string;
    address: {
      line1: string | null;
      line2: string | null;
      city: string | null;
      state: string | null;
      pincode: string | null;
      country: string | null;
    };
    registeredAt: string;
  };
  owner: { name: string; email: string; phone: string | null; employeeCode: string | null };
}

interface AuditEntry {
  id: string;
  actorName: string | null;
  action: string;
  entity: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  at: string;
}

/** How many change-history rows show before "Show more". */
const HISTORY_STEP = 10;

/**
 * The audit log's action keys, in words. `rules.update` is a developer's name for what
 * happened; "Rules changed" is the owner's. Anything not listed falls back to the key
 * with its dots and underscores turned into spaces, so a new action is legible on the
 * day it ships rather than blank.
 */
const ACTION_WORDS: Record<string, string> = {
  'company.create': 'Company created',
  'company.details.update': 'Company details changed',
  'company.address.update': 'Address changed',
  'company.logo.set': 'Logo set',
  'company.logo.cleared': 'Logo removed',
  'owner.profile.update': 'Your details changed',
  'owner.email.change': 'Sign-in email changed',
  'rules.update': 'Rules changed',
  'rules.overrides.update': 'Rule groups changed',
  'compensation.set': 'Pay record added',
  'employee.approve': 'Staff approved',
  'employee.reject': 'Join request rejected',
  'employee.department': 'Department changed',
  'employee.joining_date': 'Joining date changed',
  'employee.activate': 'Staff reactivated',
  'employee.deactivate': 'Staff deactivated',
  'employee.delete': 'Staff removed',
  'attendance.edit': 'Attendance times corrected',
  'attendance.status_corrected': 'Attendance status corrected',
  'attendance.reason.set': 'Day note written',
  'attendance.reason.cleared': 'Day note removed',
  'attendance.late_reason.set': 'Late reason given',
  'attendance.resolve': 'Review decided',
  'attendance.scan': 'Card scanned',
  'attendance.checkout_asked': 'Asked when they left',
  'attendance.checkout_claim_decided': 'Leaving time decided',
  'announcement.create': 'Notification posted',
  'announcement.update': 'Notification edited',
  'announcement.delete': 'Notification removed',
  'holiday.set': 'Holiday set',
  'holiday.delete': 'Holiday removed',
  'award.give': 'Award given',
  'award.withdraw': 'Award withdrawn',
  'delegate.create': 'Designate Owner added',
  'delegate.update': 'Designate Owner changed',
  'delegate.delete': 'Designate Owner removed',
  'delegate.password': 'Designate Owner password set',
  'face.replace': 'Photo replaced',
  'letter.design.set': 'Letter design chosen',
  'letter.signing.update': 'Signature or stamp changed',
  'letter.saved.create': 'Letter saved',
  'letter.saved.update': 'Saved letter edited',
  'letter.saved.delete': 'Saved letter deleted',
  'subscription.create': 'Subscription added',
  'subscription.update': 'Subscription changed',
  'subscription.delete': 'Subscription removed',
  'subscription.renew': 'Subscription renewed',
  'subscription.password.view': 'Subscription password viewed',
};

function describeAction(action: string): string {
  const known = ACTION_WORDS[action];
  if (known) return known;
  const words = action.replace(/[._]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `empIdPrefix` → "Emp id prefix": a field name an owner can at least read. */
function describeField(field: string): string {
  const spaced = field
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[._]+/g, ' ')
    .toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * A logged value, as text. Objects used to print as "[object Object]" — the whole of a
 * geofence change, say, read as nothing at all.
 */
function describeValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number' || typeof value === 'string') return String(value);
  if (Array.isArray(value)) {
    return value.length === 0 ? 'none' : value.map(describeValue).join(', ');
  }
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, inner]) => `${describeField(key)}: ${describeValue(inner)}`)
      .join(' · ');
  }
  return String(value);
}

export default function ProfilePage() {
  const profile = useApi<Profile>('/owner/profile');
  const audit = useApi<{ entries: AuditEntry[] }>('/owner/audit?limit=50');
  // The owner's OWN photo, through the same /me/ route their staff use — an owner is
  // a user of this company like any other, so there is no second mechanism for it.
  const me = useApi<{ user: { name: string; photoUrl: string | null } }>('/me/profile');
  const [copied, setCopied] = useState(false);
  /** How many change-history rows are unfolded. */
  const [historyShown, setHistoryShown] = useState(HISTORY_STEP);

  if (profile.loading && !profile.data) {
    return <ListSkeleton rows={3} rowClassName="h-40" label="Loading your profile…" />;
  }
  if (profile.error && !profile.data) {
    return (
      <ErrorNote message={profile.error} onRetry={profile.reload} retrying={profile.loading} />
    );
  }
  if (!profile.data) return null;

  const { company, owner } = profile.data;

  /**
   * The record changed — the company's name or logo, or the owner's own name.
   *
   * Two things show it: this page, which refetches its own copy, and the console header
   * above it, which holds a copy from sign-in and has to be told (see the listener in
   * ConsoleShell). Telling only the first leaves the old name across the top of the very
   * screen that just reported saving the new one.
   */
  const recordChanged = () => {
    profile.reload();
    // The photo block under the Owner heading labels itself with the owner's name too.
    me.reload();
    window.dispatchEvent(new Event(SESSION_CHANGED_EVENT));
  };

  return (
    <EnterGroup className="space-y-6">
      <EnterItem>
      <Card title="Company code">
        <p className="text-body text-ink3">
          Share this with your staff so they can join. It cannot be changed.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <span className="select-all bg-raised px-4 py-2 font-mono text-lg font-semibold tracking-wider text-ink">
            {company.companyCode}
          </span>
          <button
            type="button"
            onClick={() => {
              /*
               * `.catch`, because the clipboard refuses on an http office LAN and in some
               * in-app browsers — and an unhandled rejection here surfaced as a "Something
               * went wrong" dialog over a Copy button. The code is `select-all` beside it,
               * so the fallback is a long-press. "Copied" resets after a moment so a second
               * press is confirmed too.
               */
              void navigator.clipboard
                .writeText(company.companyCode)
                .then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 2000);
                })
                .catch(() => {});
            }}
            className="btn btn-secondary btn-sm"
          >
            <SwapText value={copied ? 'copied' : 'copy'} widest="Copied">
              {copied ? 'Copied' : 'Copy'}
            </SwapText>
          </button>
          {/* Announced, so the confirmation is not sighted-only. */}
          <span role="status" className="sr-only">
            {copied ? 'Company code copied to clipboard' : ''}
          </span>
        </div>
      </Card>
      </EnterItem>

      <EnterItem className="grid gap-6 lg:grid-cols-2">
        <CompanyCard company={company} onChanged={recordChanged} />

        <OwnerCard
          owner={owner}
          photo={
            me.data && (
              <ProfilePhoto
                photoUrl={me.data.user.photoUrl}
                name={me.data.user.name}
                onChanged={me.reload}
              />
            )
          }
          onChanged={recordChanged}
        />
      </EnterItem>

      <EnterItem>
        <AddressCard address={company.address} onSaved={profile.reload} />
      </EnterItem>

      <EnterItem>
      <Card title="Change history">
        <p className="text-body text-ink3">
          Every change is recorded permanently. Entries cannot be edited or removed,
          including by us.
        </p>

        {audit.loading && !audit.data && (
          <ListSkeleton rows={3} className="mt-4" rowClassName="h-12" label="Loading the change history…" />
        )}
        {audit.error && (
          <ErrorNote className="mt-4" message={audit.error} onRetry={audit.reload} />
        )}

        <ul className="mt-4 divide-y divide-line">
          {(audit.data?.entries ?? []).slice(0, historyShown).map((entry) => (
            <li key={entry.id} className="py-3 text-body">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium text-ink">{describeAction(entry.action)}</span>
                <span className="text-label text-ink3">
                  {formatDateTime(entry.at)} · {entry.actorName ?? 'system'}
                </span>
              </div>
              {entry.after && Object.keys(entry.after).length > 0 && (
                <dl className="mt-1 space-y-0.5 text-label text-ink3">
                  {Object.entries(entry.after).map(([field, value]) => (
                    <div key={field} className="flex flex-wrap gap-x-2">
                      <dt className="text-ink3">{describeField(field)}</dt>
                      <dd className="min-w-0 break-words">
                        {entry.before && field in entry.before ? (
                          <>
                            <span className="line-through opacity-60">
                              {describeValue(entry.before[field])}
                            </span>{' '}
                            → {describeValue(value)}
                          </>
                        ) : (
                          describeValue(value)
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          ))}
        </ul>

        {/*
         * FOLDED AT TEN. The log is permanent and grows with every rule change, award
         * and password reveal; drawn in full it ran to several screens under the
         * profile, which is a page somebody opens to copy the company code.
         */}
        {(audit.data?.entries.length ?? 0) > historyShown && (
          <button
            type="button"
            onClick={() => setHistoryShown((n) => n + HISTORY_STEP)}
            className="btn btn-secondary btn-sm mt-4"
          >
            Show {Math.min(HISTORY_STEP, (audit.data?.entries.length ?? 0) - historyShown)} more
          </button>
        )}

        {audit.data?.entries.length === 0 && (
          <p className="mt-4 text-body text-ink3">Nothing has changed yet.</p>
        )}
      </Card>
      </EnterItem>
    </EnterGroup>
  );
}

/**
 * The company's own details — and, now, the way to correct them.
 *
 * THE REST OF THIS CARD USED TO BE "a record of what was registered", and that was the
 * problem with it: a name typed in a hurry at signup, or a GSTIN that arrived a month
 * later, could be read here and fixed nowhere. The name on this card is the name on every
 * payslip and attendance sheet the company prints.
 *
 * READ FIRST, EDIT ON REQUEST. Unlike the address below, these are not boxes left open:
 * the company's name is not something to change by brushing a field on the way past, so
 * it is shown as a record and an Edit button opens the form.
 *
 * TWO ROWS STAY A RECORD, AND SAY SO BY HAVING NO BOX. The time zone decides which
 * calendar day every punch belongs to, so changing it would re-date attendance already
 * recorded; and the registration date is simply a fact.
 */
function CompanyCard({
  company,
  onChanged,
}: {
  company: Profile['company'];
  /** The name or the logo changed — the page and the console header both need to know. */
  onChanged: () => void;
}) {
  type Key = 'name' | 'gstin' | 'organizationSize';
  const [editing, setEditing] = useState(false);
  /** Keyed like the PATCH body; a MISSING key means untouched — see AddressCard. */
  const [draft, setDraft] = useState<Partial<Record<Key, string>>>({});
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const stored: Record<Key, string> = {
    name: company.name,
    gstin: company.gstin ?? '',
    organizationSize: String(company.organizationSize),
  };
  const value = (key: Key) => draft[key] ?? stored[key];
  const set = (key: Key) => (next: string) =>
    setDraft((current) => ({ ...current, [key]: next }));

  /*
   * ONLY WHAT ACTUALLY DIFFERS IS SENT. Typing a letter and deleting it again leaves a
   * key in the draft whose value is the stored one; sending it would be a request that
   * changes nothing, and a Save button lit up for no reason.
   */
  const changed = (Object.keys(draft) as Key[]).filter(
    (key) => (draft[key] ?? '').trim() !== stored[key],
  );

  /*
   * THE SHARED SCHEMA, run as the owner types — the same one the route runs. It is what
   * puts "A GSTIN is 15 letters and digits" under the box while it is still in front of
   * them, instead of in a dialog after a failed save.
   */
  const parsed = CompanyDetailsRequest.safeParse(
    Object.fromEntries(changed.map((key) => [key, draft[key]])),
  );
  const errorFor = (key: Key) =>
    parsed.success
      ? undefined
      : parsed.error.issues.find((issue) => issue.path[0] === key)?.message;

  const close = () => {
    setDraft({});
    setEditing(false);
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!parsed.success || changed.length === 0) return;
    setSaving(true);
    await alert.run(async () => {
      await authedFetch('/owner/company/details', { method: 'PATCH', body: parsed.data });
      close();
      onChanged();
      alert.show({
        tone: 'success',
        title: 'Company details saved',
        message:
          'The change is on your company record and in the history below. Your company ' +
          'code and employee IDs stay the same.',
      });
    });
    setSaving(false);
  };

  return (
    <Card title="Company" meta="Sheet 01">
      {/* Above the details: its own control, with its own buttons, that saves at once. */}
      <div className="mb-4 border-b border-line pb-4">
        <CompanyLogo logoUrl={company.logoUrl} companyName={company.name} onChanged={onChanged} />
      </div>

      {editing ? (
        <form onSubmit={save} className="space-y-4">
          <Field
            label="Company name"
            value={value('name')}
            onChange={set('name')}
            required
            maxLength={200}
            autoComplete="organization"
            error={errorFor('name')}
            hint="Printed on every payslip and attendance sheet."
          />
          <FieldRow>
            <Field
              label="GSTIN"
              // Shown as it will be stored. A GSTIN is upper-case by definition, and a
              // box that keeps the lower-case the owner typed is one that looks wrong
              // right up until it is saved.
              value={value('gstin').toUpperCase()}
              onChange={set('gstin')}
              optional
              maxLength={15}
              error={errorFor('gstin')}
              hint="15 letters and digits. Leave it empty if you have none."
            />
            <Field
              label="Organisation size"
              value={value('organizationSize')}
              onChange={set('organizationSize')}
              required
              inputMode="numeric"
              maxLength={6}
              error={errorFor('organizationSize')}
              hint="How many people work here."
            />
          </FieldRow>

          <dl className="space-y-2 border-t border-line pt-4 text-body">
            <Row label="Time zone" value={company.timezone} />
            <Row label="Registered" value={formatDate(company.registeredAt)} />
          </dl>
          <p className="text-label text-ink3">
            The time zone cannot be changed here: it decides which day each punch belongs
            to, and changing it would re-date attendance already recorded.
          </p>

          <div className="flex items-center gap-3 border-t border-line pt-4">
            <button
              type="submit"
              disabled={saving || changed.length === 0 || !parsed.success}
              className="btn btn-primary"
            >
              <SwapText value={saving ? 'saving' : 'idle'} widest="Saving…">
                {saving ? 'Saving…' : 'Save details'}
              </SwapText>
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={close}
              className="btn btn-ghost btn-sm"
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <dl className="space-y-2 text-body">
            <Row label="Name" value={company.name} />
            <Row label="GSTIN" value={company.gstin ?? '—'} />
            <Row label="Organisation size" value={String(company.organizationSize)} />
            <Row label="Time zone" value={company.timezone} />
            {/* Was toLocaleDateString() with no locale, so this rendered in whatever
                the visitor's browser was set to — 08/05/2026 on a US-English machine
                for the fifth of August, which reads as a perfectly plausible wrong
                date. */}
            <Row label="Registered" value={formatDate(company.registeredAt)} />
          </dl>
          <div className="mt-4 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="btn btn-secondary btn-sm"
            >
              Edit company details
            </button>
          </div>
        </>
      )}
    </Card>
  );
}

/**
 * The owner's own details — name, phone, and the address they sign in with.
 *
 * THREE STATES, BECAUSE THERE ARE TWO DIFFERENT KINDS OF CHANGE ON THIS CARD.
 *
 *   The NAME and the PHONE are a form: type, save, done.
 *
 *   The EMAIL is not. It is where every sign-in code and every password reset is sent, so
 *   a typo saved into it is an account nobody can get back into. It has its own button
 *   and its own two steps — the current password, then a code that has to come back from
 *   the NEW address — and nothing changes until the second one succeeds.
 *
 * Keeping them apart on screen is what stops the second being mistaken for the first: an
 * email box sitting between "Name" and "Phone" says "this is just another field".
 *
 * THE EMPLOYEE ID STAYS A RECORD. It is printed on payslips already issued, and an
 * identifier that can be retyped is no longer one.
 */
function OwnerCard({
  owner,
  photo,
  onChanged,
}: {
  owner: Profile['owner'];
  /** The profile photo block, which is fed by a different query — see the page. */
  photo: React.ReactNode;
  /** The name changed — the page and the console header both show it. */
  onChanged: () => void;
}) {
  const [mode, setMode] = useState<'view' | 'details' | 'email'>('view');

  return (
    <Card title="Owner" meta="Sheet 02">
      {photo && <div className="mb-4">{photo}</div>}

      {mode === 'details' && (
        <OwnerDetailsForm
          owner={owner}
          onClose={() => setMode('view')}
          onSaved={() => {
            setMode('view');
            onChanged();
          }}
        />
      )}

      {mode === 'email' && (
        <OwnerEmailChange
          currentEmail={owner.email}
          onClose={() => setMode('view')}
          onChanged={() => {
            setMode('view');
            onChanged();
          }}
        />
      )}

      {mode === 'view' && (
        <>
          <dl className="space-y-2 text-body">
            <Row label="Name" value={owner.name} />
            <Row label="Email" value={owner.email} />
            <Row label="Phone" value={owner.phone ?? '—'} />
            <Row label="Employee ID" value={owner.employeeCode ?? '—'} />
          </dl>
          <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => setMode('details')}
              className="btn btn-secondary btn-sm"
            >
              Edit name and phone
            </button>
            <button
              type="button"
              onClick={() => setMode('email')}
              className="btn btn-secondary btn-sm"
            >
              Change email
            </button>
          </div>
          <p className="mt-4 text-label text-ink3">
            You are an employee too, so you can punch in like everyone else.
          </p>
        </>
      )}
    </Card>
  );
}

/** The owner's name and phone. The same draft-and-diff shape as the company form. */
function OwnerDetailsForm({
  owner,
  onClose,
  onSaved,
}: {
  owner: Profile['owner'];
  onClose: () => void;
  onSaved: () => void;
}) {
  type Key = 'name' | 'phone';
  /** Keyed like the PATCH body; a MISSING key means untouched — see AddressCard. */
  const [draft, setDraft] = useState<Partial<Record<Key, string>>>({});
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const stored: Record<Key, string> = { name: owner.name, phone: owner.phone ?? '' };
  const value = (key: Key) => draft[key] ?? stored[key];
  const set = (key: Key) => (next: string) =>
    setDraft((current) => ({ ...current, [key]: next }));

  const changed = (Object.keys(draft) as Key[]).filter(
    (key) => (draft[key] ?? '').trim() !== stored[key],
  );
  const parsed = OwnerProfileRequest.safeParse(
    Object.fromEntries(changed.map((key) => [key, draft[key]])),
  );
  const errorFor = (key: Key) =>
    parsed.success
      ? undefined
      : parsed.error.issues.find((issue) => issue.path[0] === key)?.message;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!parsed.success || changed.length === 0) return;
    setSaving(true);
    await alert.run(async () => {
      await authedFetch('/owner/profile', { method: 'PATCH', body: parsed.data });
      onSaved();
      alert.show({
        tone: 'success',
        title: 'Your details are saved',
        message: 'The change is on your record and in the history below.',
      });
    });
    setSaving(false);
  };

  return (
    <form onSubmit={save} className="space-y-4">
      <Field
        label="Name"
        value={value('name')}
        onChange={set('name')}
        required
        maxLength={120}
        autoComplete="name"
        error={errorFor('name')}
        hint="Shown in the console and printed under your signature on letters."
      />
      <Field
        label="Phone"
        value={value('phone')}
        onChange={set('phone')}
        optional
        inputMode="tel"
        maxLength={20}
        autoComplete="tel"
        error={errorFor('phone')}
        hint="Digits and spaces, with or without +91. Leave it empty to remove it."
      />

      <div className="flex items-center gap-3 border-t border-line pt-4">
        <button
          type="submit"
          disabled={saving || changed.length === 0 || !parsed.success}
          className="btn btn-primary"
        >
          <SwapText value={saving ? 'saving' : 'idle'} widest="Saving…">
            {saving ? 'Saving…' : 'Save'}
          </SwapText>
        </button>
        <button type="button" disabled={saving} onClick={onClose} className="btn btn-ghost btn-sm">
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Changing the address the owner signs in with.
 *
 * STEP ONE asks for the new address and the current password, and sends a code to the new
 * address. STEP TWO takes that code. The account moves only when the second succeeds, so
 * a mistyped address costs nothing: the code never arrives, and the old address still
 * works.
 *
 * THE PASSWORD IS KEPT BETWEEN THE STEPS, in this component's memory and nowhere else, and
 * sent with both. The server checks it twice on purpose (see `EmailChangeVerifyRequest`),
 * and asking the owner to type it twice to make that possible would be asking them to pay
 * for a property they cannot see.
 */
function OwnerEmailChange({
  currentEmail,
  onClose,
  onChanged,
}: {
  currentEmail: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const alert = useAlert();
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  /** The address the code was sent to, once it has been — null while still on step one. */
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const parsed = EmailChangeRequest.safeParse({ newEmail, password });
  const emailError =
    newEmail.trim() === '' || parsed.success
      ? undefined
      : parsed.error.issues.find((issue) => issue.path[0] === 'newEmail')?.message;

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!parsed.success) return;
    setBusy(true);
    await alert.run(async () => {
      await authedFetch('/auth/email/change', { method: 'POST', body: parsed.data });
      // The NORMALISED address — trimmed and lower-cased — which is the one the code was
      // actually sent to and the one step two has to name.
      setSentTo(parsed.data.newEmail);
      setCode('');
    });
    setBusy(false);
  };

  const confirm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!sentTo || code.length !== 6) return;
    setBusy(true);
    const done = await alert.run(async () => {
      await authedFetch('/auth/email/change/verify', {
        method: 'POST',
        body: { newEmail: sentTo, password, code },
      });
      return true;
    });
    setBusy(false);
    if (!done) {
      // A wrong code is retyped from an empty row of boxes, not corrected in place.
      setCode('');
      return;
    }
    onChanged();
    alert.show({
      tone: 'success',
      title: 'Sign-in email changed',
      message:
        `Sign in with ${sentTo} from now on — codes are sent there. ` +
        `Your other devices have been signed out, and ${currentEmail} has been told.`,
    });
  };

  if (sentTo) {
    return (
      <form onSubmit={confirm} className="space-y-4">
        <p className="text-body text-ink2">
          We sent a 6-digit code to <span className="font-medium text-ink">{sentTo}</span>.
          Enter it to finish. Nothing has changed yet — you still sign in with{' '}
          {currentEmail} until you do.
        </p>
        <OtpInput value={code} onChange={setCode} />
        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <button type="submit" disabled={busy || code.length !== 6} className="btn btn-primary">
            <SwapText value={busy ? 'busy' : 'idle'} widest="Checking…">
              {busy ? 'Checking…' : 'Change email'}
            </SwapText>
          </button>
          <button
            type="button"
            disabled={busy}
            // Back to step one with the address still filled in — the usual reason to
            // come back is one wrong letter in it.
            onClick={() => setSentTo(null)}
            className="btn btn-ghost btn-sm"
          >
            Use a different address
          </button>
          <button type="button" disabled={busy} onClick={onClose} className="btn btn-ghost btn-sm">
            Cancel
          </button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={send} className="space-y-4">
      <p className="text-body text-ink2">
        This is the address you sign in with, and where your sign-in codes are sent. We send
        a code to the new address first, so a typing mistake cannot lock you out.
      </p>
      <dl className="text-body">
        <Row label="Current email" value={currentEmail} />
      </dl>
      <Field
        label="New email"
        type="email"
        value={newEmail}
        onChange={setNewEmail}
        required
        inputMode="email"
        maxLength={254}
        autoComplete="email"
        error={emailError}
      />
      <Field
        label="Current password"
        type="password"
        value={password}
        onChange={setPassword}
        required
        maxLength={200}
        autoComplete="current-password"
        hint="To confirm it is you making this change."
      />
      <div className="flex items-center gap-3 border-t border-line pt-4">
        <button type="submit" disabled={busy || !parsed.success} className="btn btn-primary">
          <SwapText value={busy ? 'busy' : 'idle'} widest="Sending…">
            {busy ? 'Sending…' : 'Send code'}
          </SwapText>
        </button>
        <button type="button" disabled={busy} onClick={onClose} className="btn btn-ghost btn-sm">
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * The company address, edited in place.
 *
 * ITS OWN CARD RATHER THAN A DRAWER. A drawer is right when a form is long enough to
 * need the screen to itself or dangerous enough to want a deliberate open — this is six
 * text boxes nobody can hurt themselves with, and putting it behind a button would be
 * the same instinct that hid it in a disclosure on the signup form.
 *
 * A DRAFT KEYED LIKE THE PATCH BODY, where a MISSING KEY MEANS UNTOUCHED. That is what
 * lets the request carry only what changed — and it is what makes "clear the city"
 * expressible at all: an empty string is a value, and the route stores it as NULL,
 * whereas a key that was never sent leaves the column alone.
 */
function AddressCard({
  address,
  onSaved,
}: {
  address: Profile['company']['address'];
  onSaved: () => void;
}) {
  type Key = 'line1' | 'line2' | 'city' | 'state' | 'pincode';
  const [draft, setDraft] = useState<Partial<Record<Key, string>>>({});
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const value = (key: Key) => draft[key] ?? address[key] ?? '';
  const set = (key: Key) => (next: string) =>
    setDraft((current) => ({ ...current, [key]: next }));

  const dirty = Object.keys(draft).length > 0;
  /*
   * Checked here rather than left to the server, so the person is told while the box is
   * still in front of them. Six digits or nothing — the same rule the schema enforces.
   */
  const badPincode = value('pincode').length > 0 && !/^\d{6}$/.test(value('pincode'));

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (badPincode) return;
    setSaving(true);
    await alert.run(async () => {
      // The API's keys are prefixed; the form's are not, because "addressAddressLine1"
      // is what happens when a nested shape is flattened without thinking about it.
      const body: Record<string, string> = {};
      for (const [key, v] of Object.entries(draft)) {
        body[`address${key.charAt(0).toUpperCase()}${key.slice(1)}`] = v;
      }
      await authedFetch('/owner/company/address', { method: 'PATCH', body });
      setDraft({});
      onSaved();
      alert.show({
        tone: 'success',
        title: 'Address saved',
        message: 'The change is on your company record and in the history below.',
      });
    });
    setSaving(false);
  };

  return (
    <Card title="Company address" meta="Sheet 03">
      <p className="text-body text-ink3">
        Optional, and shown on your company record. Nothing about attendance depends on
        it.
      </p>

      <form onSubmit={save} className="mt-4 space-y-4">
        <Field
          label="Street address"
          value={value('line1')}
          onChange={set('line1')}
          optional
          autoComplete="address-line1"
          maxLength={200}
        />
        <Field
          label="Address line 2"
          value={value('line2')}
          onChange={set('line2')}
          optional
          autoComplete="address-line2"
          maxLength={200}
        />
        <FieldRow>
          <Field
            label="City"
            value={value('city')}
            onChange={set('city')}
            optional
            autoComplete="address-level2"
            maxLength={100}
          />
          {/* inputMode numeric brings up the digit keypad; maxLength stops the
              six-digit rule being discovered only after a failed save. */}
          <Field
            label="PIN code"
            value={value('pincode')}
            onChange={set('pincode')}
            optional
            inputMode="numeric"
            maxLength={6}
            autoComplete="postal-code"
            hint="Six digits."
            error={badPincode ? 'An Indian PIN code is 6 digits.' : undefined}
          />
        </FieldRow>
        <Select
          label="State"
          value={value('state')}
          onChange={set('state')}
          options={INDIAN_STATES}
          placeholder="Select a state"
          optional
          autoComplete="address-level1"
        />

        {/*
         * Country is stated, not asked.
         *
         * Everything around it is India-shaped already — the state list, the six-digit
         * PIN rule, GSTIN — so a free-text box that accepts "France" beside a
         * "Karnataka" dropdown offers a choice the rest of the product cannot honour.
         * When a second country is supported this becomes a Select, and the state list
         * has to change with it.
         */}
        <p className="flex items-center justify-between rounded-ctl border border-line bg-raised px-3 py-2.5 text-body">
          <span className="text-ink3">Country</span>
          <span className="font-medium text-ink">{address.country ?? 'India'}</span>
        </p>

        <div className="flex items-center gap-3 border-t border-line pt-4">
          <button
            type="submit"
            disabled={saving || !dirty || badPincode}
            className="btn btn-primary"
          >
            <SwapText value={saving ? 'saving' : 'idle'} widest="Saving…">
              {saving ? 'Saving…' : 'Save address'}
            </SwapText>
          </button>
          {dirty && !saving && (
            <button
              type="button"
              onClick={() => setDraft({})}
              className="btn btn-ghost btn-sm"
            >
              Discard
            </button>
          )}
        </div>
      </form>
    </Card>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-ink3">{label}</dt>
      <dd className="text-right font-medium text-ink">{value}</dd>
    </div>
  );
}

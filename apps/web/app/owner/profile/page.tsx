'use client';

import { useState } from 'react';
import { INDIAN_STATES } from '@liveattendance/shared';
import { authedFetch, useApi } from '../../../lib/useApi';
import { formatDate, formatDateTime } from '../../../lib/dates';
import { Card } from '../../../components/ui/primitives';
import { useAlert } from '../../../components/ui/AlertDialog';
import { Field, FieldRow, Select } from '../../../components/ui/Form';
import { EnterGroup, EnterItem, SwapText } from '../../../components/motion/Enter';
import { ProfilePhoto } from '../../../components/console/ProfilePhoto';
import { CompanyLogo } from '../../../components/console/CompanyLogo';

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

export default function ProfilePage() {
  const profile = useApi<Profile>('/owner/profile');
  const audit = useApi<{ entries: AuditEntry[] }>('/owner/audit?limit=50');
  // The owner's OWN photo, through the same /me/ route their staff use — an owner is
  // a user of this company like any other, so there is no second mechanism for it.
  const me = useApi<{ user: { name: string; photoUrl: string | null } }>('/me/profile');
  const [copied, setCopied] = useState(false);

  if (profile.loading && !profile.data) return <p className="text-body text-ink3">Loading…</p>;
  if (profile.error) return <p className="text-body text-leave">{profile.error}</p>;
  if (!profile.data) return null;

  const { company, owner } = profile.data;

  return (
    <EnterGroup className="space-y-6">
      <EnterItem>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
          Profile
        </h1>
        <p className="mt-1 text-body text-ink3">Your company, on record.</p>
      </EnterItem>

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
              void navigator.clipboard.writeText(company.companyCode).then(() => setCopied(true));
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
        <Card title="Company" meta="Sheet 01">
          {/* Above the details, because it is the one thing on this card that can be
              CHANGED — the rest is a record of what was registered. */}
          <div className="mb-4 border-b border-line pb-4">
            <CompanyLogo
              logoUrl={company.logoUrl}
              companyName={company.name}
              onChanged={profile.reload}
            />
          </div>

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
        </Card>

        <Card title="Owner" meta="Sheet 02">
          {me.data && (
            <div className="mb-4">
              <ProfilePhoto
                photoUrl={me.data.user.photoUrl}
                name={me.data.user.name}
                onChanged={me.reload}
              />
            </div>
          )}
          <dl className="space-y-2 text-body">
            <Row label="Name" value={owner.name} />
            <Row label="Email" value={owner.email} />
            <Row label="Phone" value={owner.phone ?? '—'} />
            <Row label="Employee ID" value={owner.employeeCode ?? '—'} />
          </dl>
          <p className="mt-4 text-label text-ink3">
            You are an employee too, so you can punch in like everyone else.
          </p>
        </Card>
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

        <ul className="mt-4 divide-y divide-line">
          {(audit.data?.entries ?? []).map((entry) => (
            <li key={entry.id} className="py-3 text-body">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium text-ink">{entry.action}</span>
                <span className="text-label text-ink3">
                  {formatDateTime(entry.at)} · {entry.actorName ?? 'system'}
                </span>
              </div>
              {entry.after && Object.keys(entry.after).length > 0 && (
                <dl className="mt-1 space-y-0.5 text-label text-ink3">
                  {Object.entries(entry.after).map(([field, value]) => (
                    <div key={field} className="flex gap-2">
                      <dt className="text-ink3">{field}</dt>
                      <dd>
                        {entry.before && field in entry.before ? (
                          <>
                            <span className="line-through opacity-60">
                              {String(entry.before[field] ?? '—')}
                            </span>{' '}
                            → {String(value ?? '—')}
                          </>
                        ) : (
                          String(value ?? '—')
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          ))}
        </ul>

        {audit.data?.entries.length === 0 && (
          <p className="mt-4 text-body text-ink3">Nothing has changed yet.</p>
        )}
      </Card>
      </EnterItem>
    </EnterGroup>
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

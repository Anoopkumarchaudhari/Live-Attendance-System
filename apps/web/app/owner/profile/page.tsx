'use client';

import { useState } from 'react';
import { useApi } from '../../../lib/useApi';
import { formatDate, formatDateTime } from '../../../lib/dates';
import { Card } from '../../../components/ui/primitives';
import { ProfilePhoto } from '../../../components/console/ProfilePhoto';
import { CompanyLogo } from '../../../components/console/CompanyLogo';

/**
 * §8.2 — company and owner profile, the company code, and the change history.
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
  const addressLines = [
    company.address.line1,
    company.address.line2,
    [company.address.city, company.address.state].filter(Boolean).join(', '),
    company.address.pincode,
    company.address.country,
  ].filter((line): line is string => Boolean(line && line.trim()));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
          Profile
        </h1>
        <p className="mt-1 text-body text-ink3">Your company, on record.</p>
      </div>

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
            {copied ? 'Copied' : 'Copy'}
          </button>
          {/* Announced, so the confirmation is not sighted-only. */}
          <span role="status" className="sr-only">
            {copied ? 'Company code copied to clipboard' : ''}
          </span>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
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
          {addressLines.length > 0 && (
            <address className="mt-4 text-body not-italic text-ink3">
              {addressLines.map((line) => (
                <div key={line}>{line}</div>
              ))}
            </address>
          )}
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
      </div>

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
    </div>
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

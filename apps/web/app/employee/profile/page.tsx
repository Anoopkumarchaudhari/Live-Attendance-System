'use client';

import { useState } from 'react';
import { useAlert } from '../../../components/ui/AlertDialog';
import { authedFetch, formatMoney, useApi } from '../../../lib/useApi';
import { formatDate } from '../../../lib/dates';
import { ProfilePhoto } from '../../../components/console/ProfilePhoto';

/**
 * §9 Profile.
 *
 * Editable: phone and address (and photo, once uploads land).
 * READ-ONLY: name, employee code, department, joining date, and compensation.
 *
 * Salary is never employee-editable — not merely hidden here. The update endpoint
 * accepts no compensation field, and the app role has no UPDATE grant on the table,
 * so the guarantee holds even if this page were bypassed entirely.
 */

interface Profile {
  user: {
    name: string;
    email: string;
    phone: string | null;
    employeeCode: string | null;
    department: string | null;
    joiningDate: string | null;
    addressState: string | null;
    addressDistrict: string | null;
    addressFull: string | null;
    aadhaarLast4: string | null;
    /** A short-lived signed link to private storage, or null when none is set. */
    photoUrl: string | null;
  };
  company: { name: string; companyCode: string; timezone: string };
  compensation: {
    monthlySalary: string | null;
    pfPercent: string;
    allowance: string;
    effectiveFrom: string;
  } | null;
}

export default function EmployeeProfilePage() {
  const { data, error, loading, reload } = useApi<Profile>('/me/profile');
  const [phone, setPhone] = useState<string | null>(null);
  const [addressFull, setAddressFull] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  if (loading && !data) return <p className="text-body text-ink3">Loading…</p>;
  if (error) return <p className="text-body text-leave">{error}</p>;
  if (!data) return null;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    await alert.run(async () => {
      await authedFetch('/me/profile', {
        method: 'PATCH',
        body: {
          ...(phone !== null ? { phone } : {}),
          ...(addressFull !== null ? { addressFull } : {}),
        },
      });
      setPhone(null);
      setAddressFull(null);
      reload();
      alert.show({ tone: 'success', title: 'Saved', message: 'Your details are updated.' });
    });
    setSaving(false);
  };

  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">Profile</h1>

      <section className="rounded-card border border-line bg-surface p-5">
        <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">You</h2>

        <div className="mt-4">
          <ProfilePhoto
            photoUrl={data.user.photoUrl}
            name={data.user.name}
            onChanged={reload}
          />
        </div>

        <dl className="mt-4 space-y-2 text-body">
          <Row label="Name" value={data.user.name} />
          <Row label="Email" value={data.user.email} />
          <Row label="Employee ID" value={data.user.employeeCode ?? '—'} />
          <Row label="Department" value={data.user.department ?? '—'} />
          <Row label="Joined" value={data.user.joiningDate ?? '—'} />
          {data.user.aadhaarLast4 && (
            <Row label="Aadhaar" value={`•••• •••• ${data.user.aadhaarLast4}`} />
          )}
        </dl>
        <p className="mt-3 text-label text-ink3">
          Your name, ID and joining date are set by your employer.
        </p>
      </section>

      <section className="rounded-card border border-line bg-surface p-5">
        <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">Your company</h2>
        <dl className="mt-4 space-y-2 text-body">
          <Row label="Company" value={data.company.name} />
          <Row label="Company code" value={data.company.companyCode} />
        </dl>
      </section>

      <section className="rounded-card border border-line bg-surface p-5">
        <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">Pay</h2>
        {data.compensation ? (
          <dl className="mt-4 space-y-2 text-body">
            <Row label="Monthly salary" value={formatMoney(data.compensation.monthlySalary)} />
            <Row label="PF" value={`${data.compensation.pfPercent}%`} />
            <Row label="Allowance" value={formatMoney(data.compensation.allowance)} />
            <Row label="In effect since" value={formatDate(data.compensation.effectiveFrom)} />
          </dl>
        ) : (
          <p className="mt-3 text-body text-ink3">No pay record yet.</p>
        )}
        <p className="mt-3 text-label text-ink3">
          Read-only. Only your employer can change your pay, and every change is
          recorded with the date it takes effect.
        </p>
        {data.compensation?.monthlySalary === null && (
          <p className="mt-2 text-label text-ink3">
            Your salary has not been set yet. That is not the same as zero — ask your
            employer.
          </p>
        )}
      </section>

      <form onSubmit={save} className="rounded-card border border-line bg-surface p-5">
        <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">Your details</h2>
        <p className="mt-1 text-body text-ink3">These are yours to change.</p>

        <div className="mt-4 space-y-4">
          <label className="block text-body">
            <span className="mb-1 block font-medium text-ink2">Phone</span>
            <input
              value={phone ?? data.user.phone ?? ''}
              onChange={(event) => setPhone(event.target.value)}
              autoComplete="tel"
              className="w-full border border-line px-3 py-2 text-body"
            />
          </label>

          <label className="block text-body">
            <span className="mb-1 block font-medium text-ink2">Address</span>
            <input
              value={addressFull ?? data.user.addressFull ?? ''}
              onChange={(event) => setAddressFull(event.target.value)}
              autoComplete="street-address"
              className="w-full border border-line px-3 py-2 text-body"
            />
            <span className="mt-1 block text-label text-ink3">
              {[data.user.addressDistrict, data.user.addressState].filter(Boolean).join(', ') ||
                'No district or state on file'}
            </span>
          </label>
        </div>

        <button
          type="submit"
          disabled={saving || (phone === null && addressFull === null)}
          className="btn btn-primary mt-5"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </form>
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

'use client';

import { useState } from 'react';
import { INDIAN_STATES, DISTRICTS_BY_STATE } from '@liveattendance/shared';
import { useAlert } from '../../../components/ui/AlertDialog';
import { CONTROL, Field, FieldRow, Select, Textarea } from '../../../components/ui/Form';
import { EnterGroup, EnterItem, SwapText } from '../../../components/motion/Enter';
import { authedFetch, formatMoney, useApi } from '../../../lib/useApi';
import { formatDate } from '../../../lib/dates';
import { ProfilePhoto } from '../../../components/console/ProfilePhoto';
import { ListSkeleton, ErrorNote } from '../../../components/ui/primitives';

/**
 * §9 Profile.
 *
 * Editable: photo, phone and the full address — state, district and street.
 * READ-ONLY: name, employee code, department, joining date, and compensation.
 *
 * THE ADDRESS ARRIVED HERE FROM THE SIGNUP FORM, where it was three required controls
 * standing between somebody and their employer's approval queue. Nothing in attendance
 * reads an address, so it was a toll on the one flow this product cannot afford to
 * lose people in. Here it is optional, editable, and in front of somebody who is
 * already inside — which is also the only place it was ever displayed.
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

/**
 * What the person has typed, keyed the same as the PATCH body.
 *
 * A MISSING KEY MEANS UNTOUCHED, which is what makes the Save button honest and the
 * request small: only the fields somebody actually edited are sent, so two people on
 * the same record cannot overwrite each other's untouched columns.
 */
type Draft = Partial<Record<'phone' | 'addressState' | 'addressDistrict' | 'addressFull', string>>;

const CARD = 'rounded-card border border-line bg-surface p-5';
const HEADING = 'font-display text-body font-semibold uppercase tracking-wide text-brand-ink';

export default function EmployeeProfilePage() {
  const { data, error, loading, reload } = useApi<Profile>('/me/profile');
  const [draft, setDraft] = useState<Draft>({});
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  if (loading && !data) return <ListSkeleton rows={4} label="Loading…" />;
  // Only the first load has nothing to fall back on; a refetch that fails keeps what is
  // on screen and is reported above it.
  if (error && !data) return <ErrorNote message={error} onRetry={reload} retrying={loading} />;
  if (!data) return null;

  /** The edited value if there is one, otherwise what is on file. */
  const value = (key: keyof Draft) => draft[key] ?? data.user[key] ?? '';
  const set = (key: keyof Draft) => (next: string) =>
    setDraft((current) => ({ ...current, [key]: next }));

  const districts =
    DISTRICTS_BY_STATE[value('addressState') as keyof typeof DISTRICTS_BY_STATE];
  const dirty = Object.keys(draft).length > 0;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    await alert.run(async () => {
      await authedFetch('/me/profile', { method: 'PATCH', body: draft });
      setDraft({});
      reload();
      alert.show({ tone: 'success', title: 'Saved', message: 'Your details are updated.' });
    });
    setSaving(false);
  };

  return (
    <EnterGroup className="space-y-6">
      <EnterItem as="section" className={CARD}>
        <h2 className={HEADING}>You</h2>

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
          <Row label="Joined" value={data.user.joiningDate ? formatDate(data.user.joiningDate) : '—'} />
          {data.user.aadhaarLast4 && (
            <Row label="Aadhaar" value={`•••• •••• ${data.user.aadhaarLast4}`} />
          )}
        </dl>
        <p className="mt-3 text-label text-ink3">
          Your name, ID and joining date are set by your employer.
        </p>
      </EnterItem>

      <EnterItem as="section" className={CARD}>
        <h2 className={HEADING}>Your company</h2>
        <dl className="mt-4 space-y-2 text-body">
          <Row label="Company" value={data.company.name} />
          <Row label="Company code" value={data.company.companyCode} />
        </dl>
      </EnterItem>

      <EnterItem as="section" className={CARD}>
        <h2 className={HEADING}>Pay</h2>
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
      </EnterItem>

      <EnterItem>
        <form onSubmit={save} className={CARD}>
          <h2 className={HEADING}>Your details</h2>
          <p className="mt-1 text-body text-ink3">
            These are yours to change. Nothing here affects your attendance — it is how
            your employer reaches you.
          </p>

          <div className="mt-4 space-y-4">
            <Field
              label="Phone"
              value={value('phone')}
              onChange={set('phone')}
              optional
              autoComplete="tel"
              inputMode="tel"
            />

            <FieldRow>
              <Select
                label="State"
                value={value('addressState')}
                onChange={(next) => {
                  set('addressState')(next);
                  // The old district belongs to the old state; keeping it would save a
                  // district that is not in the state now selected.
                  set('addressDistrict')('');
                }}
                options={INDIAN_STATES}
                placeholder="Select a state"
                optional
              />
              <div>
                <label
                  htmlFor="district"
                  className="block text-label font-medium text-ink2"
                >
                  District <span className="ml-1.5 font-normal text-ink3">optional</span>
                </label>
                {districts ? (
                  <select
                    id="district"
                    value={value('addressDistrict')}
                    onChange={(event) => set('addressDistrict')(event.target.value)}
                    className={CONTROL}
                  >
                    <option value="">Select a district</option>
                    {districts.map((district) => (
                      <option key={district} value={district}>
                        {district}
                      </option>
                    ))}
                  </select>
                ) : (
                  // The district list is deliberately incomplete (see constants.ts):
                  // only the smaller union territories are populated, because
                  // transcribing ~780 districts from memory would put wrong names in
                  // front of real people. A free-text box is honest; a wrong dropdown
                  // is not.
                  <input
                    id="district"
                    value={value('addressDistrict')}
                    onChange={(event) => set('addressDistrict')(event.target.value)}
                    placeholder={
                      value('addressState') ? 'Type your district' : 'Select a state first'
                    }
                    disabled={!value('addressState')}
                    className={`${CONTROL} disabled:bg-raised disabled:text-ink3`}
                  />
                )}
              </div>
            </FieldRow>

            <Textarea
              label="Full address"
              value={value('addressFull')}
              onChange={set('addressFull')}
              optional
              autoComplete="street-address"
              maxLength={500}
              hint="House or flat, street, landmark."
            />
          </div>

          <button type="submit" disabled={saving || !dirty} className="btn btn-primary mt-5">
            <SwapText value={saving ? 'saving' : 'idle'} widest="Saving…">
              {saving ? 'Saving…' : 'Save'}
            </SwapText>
          </button>
        </form>
      </EnterItem>
    </EnterGroup>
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

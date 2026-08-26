'use client';

import Link from 'next/link';
import { useState } from 'react';
import { apiFetch } from '../../../../lib/api';
import { formatDate } from '../../../../lib/dates';
import { BackButton } from '../../../../components/ui/BackButton';
import { useAlert } from '../../../../components/ui/AlertDialog';
import {
  AuthCard,
  AuthSwitch,
  Field,
  FieldRow,
  FormSection,
  SubmitButton,
} from '../../../../components/ui/Form';
import { StepIndicator } from '../../../../components/ui/StepIndicator';

/**
 * §3.5 — employee signup, four steps: details, review, join, pending.
 *
 * No OTP here, unlike the owner flow. The gate on an employee is the owner's approval,
 * which is a stronger check than an email round trip: somebody has to recognise them.
 *
 * THE ADDRESS IS NOT ASKED HERE ANY MORE. It used to be a second half of step 1 —
 * state, district and a full address — and it was three controls standing between
 * somebody and the approval queue they are actually trying to reach. Nothing in
 * attendance reads an address, and nothing about this account works differently
 * without one, so it moved to /employee/profile where it can be filled in later, by
 * somebody who is already inside and not being asked to prove anything.
 */

interface Details {
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
}

const EMPTY: Details = {
  name: '',
  email: '',
  password: '',
  confirmPassword: '',
};

export default function EmployeeSignupPage() {
  const [step, setStep] = useState(1);
  const [details, setDetails] = useState<Details>(EMPTY);
  const [token, setToken] = useState('');
  const [companyEmail, setCompanyEmail] = useState('');
  const [companyCode, setCompanyCode] = useState('');
  const alert = useAlert();
  const [pending, setPending] = useState(false);
  const [joined, setJoined] = useState<{ companyName: string; requestedAt: string } | null>(null);

  const set = (key: keyof Details) => (value: string) =>
    setDetails((current) => ({ ...current, [key]: value }));

  const guard = async (action: () => Promise<void>) => {
    setPending(true);
    try {
      await action();
    } catch (err) {
      alert.showError(err);
    } finally {
      setPending(false);
    }
  };

  const submitDetails = (event: React.FormEvent) => {
    event.preventDefault();
    void guard(async () => {
      const result = await apiFetch<{ onboardingToken: string }>('/onboarding/employee/details', {
        method: 'POST',
        body: details,
      });
      setToken(result.onboardingToken);
      setStep(2);
    });
  };

  const submitJoin = (event: React.FormEvent) => {
    event.preventDefault();
    void guard(async () => {
      const result = await apiFetch<{ companyName: string; requestedAt: string }>(
        '/onboarding/employee/join',
        { method: 'POST', body: { onboardingToken: token, companyEmail, companyCode } },
      );
      setJoined(result);
      setStep(4);
    });
  };

  if (joined) {
    return (
      <AuthCard title="Request sent" subtitle={`${joined.companyName} has been notified.`}>
        <div className="rounded-card border border-line bg-surface p-5">
          <p className="inline-flex items-center gap-2 bg-warn-soft/18 px-3 py-1 text-body font-medium text-warn">
            {/* A letter alongside the colour, per §4's accessibility rule. */}
            <span aria-hidden="true">●</span> Awaiting approval
          </p>
          <dl className="mt-4 space-y-2 text-body">
            <div className="flex justify-between gap-4">
              <dt className="text-ink3">Company</dt>
              <dd className="font-medium text-ink">{joined.companyName}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ink3">Requested</dt>
              <dd className="font-medium text-ink">
                {formatDate(joined.requestedAt)}
              </dd>
            </div>
          </dl>
        </div>

        <p className="text-body text-ink3">
          You cannot record attendance until your employer approves you. Sign in any time
          to check.
        </p>

        <Link href="/employee/login" className="btn btn-primary btn-lg btn-block">
          Sign in
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Join your company"
      subtitle="Four steps. You punch in once your employer approves you."
      back={
        <BackButton
          href="/choose-role"
          onBack={step > 1 ? () => setStep(step - 1) : undefined}
        />
      }
    >
      <StepIndicator current={step} steps={['Your details', 'Review', 'Join', 'Approval']} />

      {step === 1 && (
        <form onSubmit={submitDetails} className="space-y-6">
          <FormSection title="Your details" description="You sign in with this." meta="Step 1 / 4">
            <Field label="Full name" value={details.name} onChange={set('name')} required autoComplete="name" />
            <Field label="Email" type="email" value={details.email} onChange={set('email')} required autoComplete="email" inputMode="email" />
            <FieldRow>
              <Field
                label="Password"
                type="password"
                value={details.password}
                onChange={set('password')}
                required
                autoComplete="new-password"
                hint="At least 10 characters."
              />
              <Field
                label="Confirm password"
                type="password"
                value={details.confirmPassword}
                onChange={set('confirmPassword')}
                required
                autoComplete="new-password"
                // Caught here rather than by the server, so the person is told while
                // both boxes are still in front of them.
                error={
                  details.confirmPassword && details.confirmPassword !== details.password
                    ? 'These do not match.'
                    : undefined
                }
              />
            </FieldRow>
          </FormSection>

          <SubmitButton pending={pending}>Continue — Review</SubmitButton>
        </form>
      )}

      {step === 2 && (
        <div className="space-y-6">
          <FormSection title="Review" description="Check this before you send it." meta="Step 2 / 4">
            <dl className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface text-body">
              {[
                ['Name', details.name],
                ['Email', details.email],
              ].map(([label, value]) => (
                <div key={label} className="flex justify-between gap-4 px-4 py-3">
                  <dt className="text-ink3">{label}</dt>
                  <dd className="text-right font-medium text-ink">{value}</dd>
                </div>
              ))}
            </dl>
          </FormSection>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="btn btn-secondary flex-1"
            >
              Edit
            </button>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="btn btn-primary flex-1"
            >
              Looks right
            </button>
          </div>
        </div>
      )}

      {step === 3 && (
        <form onSubmit={submitJoin} className="space-y-6">
          <FormSection
            title="Join"
            description="Both of these come from your employer."
            meta="Step 3 / 4"
          >
            <Field label="Your employer's email" type="email" value={companyEmail} onChange={setCompanyEmail} required inputMode="email" />
            <Field label="Company code" value={companyCode} onChange={setCompanyCode} required hint="Twelve characters, e.g. 4KTP-9RWZ-2H8M." maxLength={20} />
          </FormSection>
          <SubmitButton pending={pending}>Send request</SubmitButton>
        </form>
      )}

      {/* At the foot of the card, under the submit — the same place the login pages put
          their cross-links, so the two halves of the auth flow answer each other in the
          same corner. The page above it was tightened so this stays reachable rather
          than stranded past the bottom of a tall wizard. */}
      <AuthSwitch prompt="Already have an account?" href="/employee/login" label="Sign in" />
    </AuthCard>
  );
}

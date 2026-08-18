'use client';

import Link from 'next/link';
import { useState } from 'react';
import { INDIAN_STATES } from '@liveattendance/shared';
import { apiFetch } from '../../../../lib/api';
import { BackButton } from '../../../../components/ui/BackButton';
import { useAlert } from '../../../../components/ui/AlertDialog';
import {
  AuthCard,
  Disclosure,
  Field,
  FieldRow,
  FormSection,
  Select,
  SubmitButton,
} from '../../../../components/ui/Form';
import { StepPanel } from '../../../../components/motion/FormStep';
import { OtpInput } from '../../../../components/ui/OtpInput';
import { StepIndicator } from '../../../../components/ui/StepIndicator';

/**
 * §3.3 — owner signup, FOUR steps.
 *
 * Version 1 had a fifth asking the owner to paste a MongoDB connection string. It is
 * gone with the architecture it served, and it was the largest single risk to this
 * funnel. That history is why step 1 stayed one long page even after the address
 * fields landed on it — and why the fix here is to give that page a SHAPE rather than
 * to split it into more steps. Fourteen inputs in one flat column is fourteen
 * decisions with no structure; the same fourteen under two headings, with the six
 * optional ones folded away, is one screen.
 *
 * Step 3 is review-and-edit, and changing the email there invalidates verification and
 * returns to step 2 — the server decides that, and this component follows the `step`
 * it returns rather than assuming.
 */

interface Details {
  companyName: string;
  ownerName: string;
  email: string;
  password: string;
  confirmPassword: string;
  gstin: string;
  organizationSize: string;
  addressLine1: string;
  addressLine2: string;
  addressCity: string;
  addressState: string;
  addressPincode: string;
  addressCountry: string;
}

const EMPTY: Details = {
  companyName: '',
  ownerName: '',
  email: '',
  password: '',
  confirmPassword: '',
  gstin: '',
  organizationSize: '5',
  addressLine1: '',
  addressLine2: '',
  addressCity: '',
  addressState: '',
  addressPincode: '',
  // Matches the schema's own default, so the field is never submitted blank and the
  // stored country never disagrees with what the owner saw on screen.
  addressCountry: 'IN',
};

const STEPS = ['Your details', 'Verify email', 'Review', 'Finish'];

/**
 * The company address, as the API expects it.
 *
 * The five free-text fields are sent even when blank. The review step PATCHes a
 * partial object that the server spreads over the stored draft, so a field that is
 * omitted keeps its previous value — meaning an owner who deletes the city at review
 * would watch it come back. Sending `''` clears it, and the INSERT maps blanks to
 * NULL so nothing empty reaches the column.
 *
 * `addressPincode` is the exception and is OMITTED when blank, because it is
 * validated by `/^\d{6}$/`, which an empty string fails — submitting one would reject
 * the whole form over a PIN code the owner never chose to fill in. The cost is that a
 * pincode cannot be cleared once set, which is the same limitation `gstin` has always
 * had for the same reason.
 */
function addressBody(details: Details): Record<string, string> {
  return {
    addressLine1: details.addressLine1,
    addressLine2: details.addressLine2,
    addressCity: details.addressCity,
    addressState: details.addressState,
    addressCountry: details.addressCountry,
    ...(details.addressPincode.trim() ? { addressPincode: details.addressPincode } : {}),
  };
}

/** Whether the owner has put anything in the address at all. */
function hasAddress(details: Details): boolean {
  return Boolean(
    details.addressLine1 ||
      details.addressLine2 ||
      details.addressCity ||
      details.addressState ||
      details.addressPincode,
  );
}

export default function OwnerSignupPage() {
  const [step, setStep] = useState(1);
  /**
   * Which way the wizard last moved, so the panel slides with the user instead of
   * always arriving from the same side. Going back that looks like going forward is
   * quietly disorienting.
   */
  const [direction, setDirection] = useState(1);
  const [details, setDetails] = useState<Details>(EMPTY);
  const [token, setToken] = useState('');
  const [code, setCode] = useState('');
  const alert = useAlert();
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<{ companyCode: string; ownerEmployeeCode: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const goTo = (next: number) => {
    setDirection(next >= step ? 1 : -1);
    setStep(next);
  };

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

  // ---- step 1 ------------------------------------------------------------
  const submitDetails = (event: React.FormEvent) => {
    event.preventDefault();
    void guard(async () => {
      const result = await apiFetch<{ onboardingToken: string }>('/onboarding/owner/details', {
        method: 'POST',
        body: {
          companyName: details.companyName,
          ownerName: details.ownerName,
          email: details.email,
          password: details.password,
          confirmPassword: details.confirmPassword,
          ...(details.gstin ? { gstin: details.gstin } : {}),
          organizationSize: Number(details.organizationSize) || 5,
          ...addressBody(details),
        },
      });
      setToken(result.onboardingToken);
      await apiFetch('/auth/otp/request', {
        method: 'POST',
        body: { email: details.email, purpose: 'signup' },
      });
      goTo(2);
    });
  };

  // ---- step 2 ------------------------------------------------------------
  const submitCode = (event: React.FormEvent) => {
    event.preventDefault();
    void guard(async () => {
      await apiFetch('/auth/otp/verify', {
        method: 'POST',
        body: { email: details.email, purpose: 'signup', code },
      });
      goTo(3);
    });
  };

  const resend = () =>
    void guard(async () => {
      await apiFetch('/auth/otp/request', {
        method: 'POST',
        body: { email: details.email, purpose: 'signup' },
      });
      setCode('');
    });

  // ---- step 3 ------------------------------------------------------------
  const saveEdits = (event: React.FormEvent) => {
    event.preventDefault();
    void guard(async () => {
      const result = await apiFetch<{
        onboardingToken: string;
        step: number;
        emailChanged: boolean;
      }>('/onboarding/owner/details', {
        method: 'PATCH',
        body: {
          onboardingToken: token,
          companyName: details.companyName,
          ownerName: details.ownerName,
          email: details.email,
          ...(details.gstin ? { gstin: details.gstin } : {}),
          organizationSize: Number(details.organizationSize) || 5,
          ...addressBody(details),
        },
      });
      setToken(result.onboardingToken);
      if (result.emailChanged) {
        // Verification was for the old address, so it no longer means anything.
        await apiFetch('/auth/otp/request', {
          method: 'POST',
          body: { email: details.email, purpose: 'signup' },
        });
        setCode('');
        goTo(2);
        return;
      }
      goTo(4);
    });
  };

  // ---- step 4 ------------------------------------------------------------
  const complete = () =>
    void guard(async () => {
      const result = await apiFetch<{ companyCode: string; ownerEmployeeCode: string }>(
        '/onboarding/owner/complete',
        { method: 'POST', body: { onboardingToken: token } },
      );
      setDone(result);
    });

  if (done) {
    return (
      <AuthCard
        title="Your company is ready"
        subtitle="Share this code with your staff so they can join."
      >
        <div className="border border-brand/30 bg-brand-wash p-6 text-center">
          <p className="text-label uppercase tracking-[0.08em] text-ink3">Company code</p>
          <p className="mt-2 select-all font-mono text-display tracking-[0.18em] text-brand-ink">
            {done.companyCode}
          </p>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(done.companyCode).then(() => setCopied(true));
            }}
            className="btn btn-secondary mt-4"
          >
            {copied ? '✓ Copied' : 'Copy code'}
          </button>
          {/* Announced, so the confirmation is not sighted-only. */}
          <span role="status" className="sr-only">
            {copied ? 'Company code copied to clipboard' : ''}
          </span>
        </div>

        <p className="text-body text-ink3">
          Your own employee ID is <span className="font-mono text-ink2">{done.ownerEmployeeCode}</span>.
          You are an employee too, so you can punch in like everyone else.
        </p>

        <Link
          href="/owner/login"
          className="btn btn-primary btn-lg btn-block"
        >
          Sign in
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Create your company"
      subtitle="Four steps. Nothing is created until the last one."
      wide
      back={<BackButton href="/choose-role" onBack={step > 1 ? () => goTo(step - 1) : undefined} />}
    >
      <StepIndicator current={step} steps={STEPS} />

      {step === 1 && (
        <form onSubmit={submitDetails}>
          <StepPanel step="details" direction={direction} className="space-y-6">
            {/* The two halves of the question — the company and the person — sit side
                by side from md up, like two panels of the same sheet. */}
            <div className="grid gap-6 md:grid-cols-2 md:gap-8">
            <FormSection title="Your company" description="What your staff will see." meta="Step 1 / 4">
              <Field
                label="Company name"
                value={details.companyName}
                onChange={set('companyName')}
                required
                autoComplete="organization"
              />
              <FieldRow>
                <Field
                  label="How many people work here?"
                  type="number"
                  value={details.organizationSize}
                  onChange={set('organizationSize')}
                  inputMode="numeric"
                  hint="A rough number is fine."
                />
                <Field
                  label="GSTIN"
                  optional
                  value={details.gstin}
                  onChange={set('gstin')}
                  hint="15 characters."
                  maxLength={15}
                />
              </FieldRow>

              {/*
               * Folded away by default. Six optional fields put roughly eight hundred
               * pixels between the top of this form and its submit button, for
               * something most owners will skip — and the ones who do want it will
               * open it deliberately.
               */}
              <Disclosure
                label="Company address"
                description="Optional — it appears on your company profile."
                defaultOpen={hasAddress(details)}
              >
                <AddressFields details={details} set={set} />
              </Disclosure>
            </FormSection>

            <FormSection title="Your account" description="You sign in with this.">
              <Field
                label="Your name"
                value={details.ownerName}
                onChange={set('ownerName')}
                required
                autoComplete="name"
              />
              <Field
                label="Email"
                type="email"
                value={details.email}
                onChange={set('email')}
                required
                autoComplete="email"
                inputMode="email"
                hint="We send a six-digit code here to verify it."
              />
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
            </div>

            <SubmitButton pending={pending}>Continue — Verify email</SubmitButton>
          </StepPanel>
        </form>
      )}

      {step === 2 && (
        <form onSubmit={submitCode}>
          <StepPanel step="verify" direction={direction} className="space-y-6">
            <div>
              <h2 className="font-display text-lg font-semibold uppercase tracking-wide text-brand-ink">
                Check your email
              </h2>
              <p className="mt-1 text-body text-ink3">
                We sent a six-digit code to <span className="font-medium text-ink2">{details.email}</span>.
                It expires in ten minutes.
              </p>
            </div>
            <OtpInput value={code} onChange={setCode} />
            <SubmitButton pending={pending}>Verify</SubmitButton>
            <button
              type="button"
              onClick={resend}
              className="btn btn-ghost btn-sm mx-auto"
            >
              Send another code
            </button>
          </StepPanel>
        </form>
      )}

      {step === 3 && (
        <form onSubmit={saveEdits}>
          <StepPanel step="review" direction={direction} className="space-y-6">
            <p className="border-l-4 border-brand bg-brand-wash px-4 py-3 text-body text-ink2">
              Check this before your company is created. Changing the email means verifying it
              again.
            </p>

            <div className="grid gap-6 md:grid-cols-2 md:gap-8">
            <FormSection title="Your company" meta="Step 3 / 4">
              <Field
                label="Company name"
                value={details.companyName}
                onChange={set('companyName')}
                required
              />
              <FieldRow>
                <Field
                  label="How many people work here?"
                  type="number"
                  value={details.organizationSize}
                  onChange={set('organizationSize')}
                  inputMode="numeric"
                />
                <Field label="GSTIN" optional value={details.gstin} onChange={set('gstin')} maxLength={15} />
              </FieldRow>
              {/* Opened when there is something to review, closed when there is not. */}
              <Disclosure
                label="Company address"
                description="Optional — it appears on your company profile."
                defaultOpen={hasAddress(details)}
              >
                <AddressFields details={details} set={set} />
              </Disclosure>
            </FormSection>

            <FormSection title="Your account">
              <Field label="Your name" value={details.ownerName} onChange={set('ownerName')} required />
              <Field
                label="Email"
                type="email"
                value={details.email}
                onChange={set('email')}
                required
                inputMode="email"
              />
            </FormSection>
            </div>

            <SubmitButton pending={pending}>Save and continue</SubmitButton>
          </StepPanel>
        </form>
      )}

      {step === 4 && (
        <StepPanel step="finish" direction={direction} className="space-y-6">
          <div>
            <h2 className="font-display text-lg font-semibold uppercase tracking-wide text-brand-ink">
              Ready to create
            </h2>
            <p className="mt-1 text-body text-ink3">
              This sets up your rules, your own employee record and the public holidays for this
              year and next — all in one transaction, so nothing is left half-made if something
              fails.
            </p>
          </div>

          <dl className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface px-4">
            <Summary label="Company" value={details.companyName} />
            <Summary label="Owner" value={details.ownerName} />
            <Summary label="Email" value={details.email} />
            {details.gstin && <Summary label="GSTIN" value={details.gstin} />}
            {hasAddress(details) && (
              <Summary
                label="Address"
                value={[
                  details.addressLine1,
                  details.addressLine2,
                  details.addressCity,
                  details.addressState,
                  details.addressPincode,
                ]
                  .filter(Boolean)
                  .join(', ')}
              />
            )}
          </dl>

          <button
            type="button"
            onClick={complete}
            disabled={pending}
            className="btn btn-primary btn-lg btn-block"
          >
            {pending ? 'Creating…' : 'Create my company'}
          </button>
        </StepPanel>
      )}
    </AuthCard>
  );
}

/**
 * The six address inputs, shared by step 1 and the review step so the two cannot
 * drift apart — they did once already, when the review copy was missing an
 * autoComplete the entry copy had.
 */
function AddressFields({
  details,
  set,
}: {
  details: Details;
  set: (key: keyof Details) => (value: string) => void;
}) {
  return (
    <>
      <Field
        label="Street address"
        value={details.addressLine1}
        onChange={set('addressLine1')}
        autoComplete="address-line1"
        maxLength={200}
      />
      <Field
        label="Address line 2"
        optional
        value={details.addressLine2}
        onChange={set('addressLine2')}
        autoComplete="address-line2"
        maxLength={200}
      />
      <FieldRow>
        <Field
          label="City"
          value={details.addressCity}
          onChange={set('addressCity')}
          autoComplete="address-level2"
          maxLength={100}
        />
        {/* inputMode numeric brings up the digit keypad; maxLength stops the six-digit
            rule being discovered only after a failed submit. */}
        <Field
          label="PIN code"
          value={details.addressPincode}
          onChange={set('addressPincode')}
          inputMode="numeric"
          maxLength={6}
          autoComplete="postal-code"
          hint="Six digits."
        />
      </FieldRow>
      <Select
        label="State"
        value={details.addressState}
        onChange={set('addressState')}
        options={INDIAN_STATES}
        placeholder="Select a state"
        autoComplete="address-level1"
      />
      {/*
       * Country is stated, not asked.
       *
       * Everything around it is India-shaped already — the state list, the six-digit
       * PIN rule, GSTIN — so a free-text box that accepts "France" next to a
       * "Karnataka" dropdown offers a choice the rest of the form cannot honour. The
       * value is still `addressCountry` in state and still submitted; when the product
       * supports a second country this becomes a Select and the state list has to
       * change with it.
       */}
      <p className="flex items-center justify-between rounded-card border border-line bg-surface px-3 py-2.5 text-body">
        <span className="text-ink3">Country</span>
        <span className="font-medium text-ink">India</span>
      </p>
    </>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3">
      <dt className="shrink-0 text-label text-ink3">{label}</dt>
      <dd className="text-right text-body font-medium text-ink">{value}</dd>
    </div>
  );
}

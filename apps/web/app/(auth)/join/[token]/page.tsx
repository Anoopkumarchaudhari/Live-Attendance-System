'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiError, apiFetch, isOfflineError } from '../../../../lib/api';
import { formatDate } from '../../../../lib/dates';
import { useAlert } from '../../../../components/ui/AlertDialog';
import {
  AuthCard,
  AuthSwitch,
  Field,
  FieldRow,
  FormSection,
  SubmitButton,
} from '../../../../components/ui/Form';

/**
 * Joining by QR code — what a new employee's phone opens after scanning the owner's code
 * with the camera, Google Lens, or any QR app.
 *
 * ONE SCREEN, because of where it is filled in: standing up, on a phone, in front of a
 * code on a wall. Name, email, password — the company comes from the link, so there is
 * no code or employer email to type — then the same approval queue as the four-step
 * signup. That form is untouched and still works for anyone given the company code.
 *
 * Shown to whoever opens it, signed in or not: on a shared handset the person scanning
 * is usually not the person whose session is on it.
 */

const MIN_PASSWORD = 8;

interface Details {
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
}

const EMPTY: Details = { name: '', email: '', password: '', confirmPassword: '' };

type LinkState =
  | { kind: 'loading' }
  | { kind: 'ready'; companyName: string }
  | { kind: 'invalid'; message: string }
  /** Could not get an answer about the code — or a temporary one, like too many tries. */
  | { kind: 'offline'; message: string | null };

export default function JoinByQrPage() {
  const params = useParams<{ token: string }>();
  const token = typeof params.token === 'string' ? params.token : '';
  const alert = useAlert();
  const [link, setLink] = useState<LinkState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [details, setDetails] = useState<Details>(EMPTY);
  const [pending, setPending] = useState(false);
  const [joined, setJoined] = useState<{ companyName: string; requestedAt: string } | null>(
    null,
  );

  useEffect(() => {
    let cancelled = false;
    setLink({ kind: 'loading' });
    apiFetch<{ companyName: string }>(`/onboarding/join/${encodeURIComponent(token)}`)
      .then((result) => {
        if (!cancelled) setLink({ kind: 'ready', companyName: result.companyName });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // A refusal from the server means the code itself is no good; anything else is
        // the connection, and the code may be fine — say which, so nobody gives up on a
        // working QR because the factory Wi-Fi dropped.
        if (err instanceof ApiError && (err.status === 404 || err.status === 400)) {
          setLink({ kind: 'invalid', message: err.message });
        } else {
          setLink({
            kind: 'offline',
            message: err instanceof ApiError && !isOfflineError(err) ? err.message : null,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, attempt]);

  const set = (key: keyof Details) => (value: string) =>
    setDetails((current) => ({ ...current, [key]: value }));

  const tooShort = details.password.length > 0 && details.password.length < MIN_PASSWORD;
  const mismatch = details.confirmPassword.length > 0 && details.confirmPassword !== details.password;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (tooShort || mismatch) return;
    setPending(true);
    apiFetch<{ companyName: string; requestedAt: string }>(
      `/onboarding/join/${encodeURIComponent(token)}`,
      { method: 'POST', body: details },
    )
      .then(setJoined)
      .catch((err: unknown) => alert.showError(err))
      .finally(() => setPending(false));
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
              <dd className="font-medium text-ink">{formatDate(joined.requestedAt)}</dd>
            </div>
          </dl>
        </div>

        <p className="text-body text-ink3">
          You cannot record attendance until your employer approves you. Sign in any time
          with the email and password you just chose to check.
        </p>

        <Link href="/employee/login" className="btn btn-primary btn-lg btn-block">
          Sign in
        </Link>
      </AuthCard>
    );
  }

  if (link.kind === 'loading') {
    return (
      <AuthCard title="Join your company" subtitle="Checking the code you scanned…">
        <div className="h-40 animate-pulse rounded-card bg-raised" aria-hidden="true" />
      </AuthCard>
    );
  }

  if (link.kind === 'offline') {
    return (
      <AuthCard title="Could not check the code" subtitle="The code itself is probably fine.">
        <p className="text-body text-ink2">
          {link.message ??
            'This phone could not reach us. Check your connection and try again.'}
        </p>
        <button
          type="button"
          onClick={() => setAttempt((n) => n + 1)}
          className="btn btn-primary btn-lg btn-block"
        >
          Try again
        </button>
      </AuthCard>
    );
  }

  if (link.kind === 'invalid') {
    return (
      <AuthCard title="This code does not work" subtitle={link.message}>
        <p className="text-body text-ink2">
          Your employer may have replaced it with a new one. You can also join with the
          company code instead.
        </p>
        <Link href="/employee/signup" className="btn btn-secondary btn-lg btn-block">
          Join with a company code
        </Link>
        <AuthSwitch prompt="Already have an account?" href="/employee/login" label="Sign in" />
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title={`Join ${link.companyName}`}
      subtitle="Fill this in once. You punch in after your employer approves you."
    >
      <form onSubmit={submit} className="space-y-6">
        <FormSection title="Your details" description="You sign in with these.">
          <Field
            label="Full name"
            value={details.name}
            onChange={set('name')}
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
          />
          <FieldRow>
            <Field
              label="Password"
              type="password"
              value={details.password}
              onChange={set('password')}
              required
              autoComplete="new-password"
              hint={`At least ${MIN_PASSWORD} characters.`}
              error={tooShort ? `Use at least ${MIN_PASSWORD} characters.` : undefined}
            />
            <Field
              label="Confirm password"
              type="password"
              value={details.confirmPassword}
              onChange={set('confirmPassword')}
              required
              autoComplete="new-password"
              // Caught here, while both boxes are still in front of them.
              error={mismatch ? 'These do not match.' : undefined}
            />
          </FieldRow>
        </FormSection>

        <SubmitButton pending={pending}>Ask to join</SubmitButton>
      </form>

      <AuthSwitch prompt="Already have an account?" href="/employee/login" label="Sign in" />
    </AuthCard>
  );
}

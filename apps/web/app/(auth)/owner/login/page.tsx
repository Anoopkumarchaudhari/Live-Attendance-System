'use client';

import Link from 'next/link';
import { useState } from 'react';
import { apiFetch } from '../../../../lib/api';
import { forgetStoredSession } from '../../../../lib/storedSession';
import { BackButton } from '../../../../components/ui/BackButton';
import { useAlert } from '../../../../components/ui/AlertDialog';
import { AuthCard, Field, SubmitButton } from '../../../../components/ui/Form';
import { OtpInput } from '../../../../components/ui/OtpInput';
import { ResendCode } from '../../../../components/ui/ResendCode';

/**
 * Owner sign-in: email + password, then a one-time code (§3.6).
 *
 * No company code, unlike the employee form — an owner's email is globally unique, so
 * it resolves a company on its own.
 *
 * Two legs, and nothing is issued until the second completes: the first call only
 * verifies the password and sends the code.
 */
export default function OwnerLoginPage() {
  const [stage, setStage] = useState<'credentials' | 'code'>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  /**
   * The receipt the password step hands back, carried to the code step.
   *
   * IN STATE, NOT STORAGE. It lives exactly as long as this form does — a reload sends
   * the person back to the password, which is correct: the ticket only means anything
   * alongside a code that is also ten minutes old.
   */
  const [mfaToken, setMfaToken] = useState('');
  const alert = useAlert();
  const [pending, setPending] = useState(false);

  async function submitCredentials(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    try {
      const result = await apiFetch<{ mfaToken: string }>('/auth/login/owner', {
        method: 'POST',
        body: { email, password },
      });
      setMfaToken(result.mfaToken);
      setStage('code');
    } catch (err) {
      alert.showError(err);
    } finally {
      setPending(false);
    }
  }

  async function submitCode(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    try {
      await apiFetch('/auth/login/owner/verify', {
        method: 'POST',
        body: { email, code, mfaToken },
      });
      // A new sign-in: whatever session this browser kept belongs to somebody else.
      forgetStoredSession();
      // A full navigation rather than a client push: the console is a different
      // layout tree and this is the moment the session cookie starts mattering.
      window.location.assign('/owner/dashboard');
    } catch (err) {
      alert.showError(err);
      setCode('');
    } finally {
      setPending(false);
    }
  }

  if (stage === 'code') {
    return (
      <AuthCard
        title="Check your email"
        subtitle={`We sent a six-digit code to ${email}. It expires in ten minutes.`}
        back={
          <BackButton
            href="/choose-role"
            onBack={() => {
              setStage('credentials');
              setCode('');
              // Going back means signing in again from the password, so the receipt
              // for the old attempt must not survive to be paired with a new code.
              setMfaToken('');
            }}
          />
        }
      >
        <form onSubmit={submitCode} className="space-y-5">
          <OtpInput value={code} onChange={setCode} />
          {/* A fresh code without going back through the password: the same request as
              the first step, with the same credentials, which are still in state. A
              refusal — the resend cooldown, usually — comes through the error dialog. */}
          <ResendCode
            onResend={async () => {
              try {
                const result = await apiFetch<{ mfaToken: string }>('/auth/login/owner', {
                  method: 'POST',
                  body: { email, password },
                });
                setMfaToken(result.mfaToken);
                setCode('');
              } catch (err) {
                alert.showError(err);
                throw err;
              }
            }}
          />
          <SubmitButton pending={pending}>Sign in</SubmitButton>
        </form>
        <button
          type="button"
          onClick={() => {
            setStage('credentials');
            setCode('');
            setMfaToken('');
          }}
          className="btn btn-ghost btn-sm"
        >
          Use a different email
        </button>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Owner sign-in"
      subtitle="Your email, then a code we send you."
      back={<BackButton href="/choose-role" />}
    >
      <form onSubmit={submitCredentials} className="space-y-5">
        <Field
          label="Email"
          type="email"
          value={email}
          onChange={setEmail}
          required
          autoComplete="email"
          inputMode="email"
        />
        <Field
          label="Password"
          type="password"
          value={password}
          onChange={setPassword}
          required
          autoComplete="current-password"
        />
        <SubmitButton pending={pending}>Continue</SubmitButton>
      </form>

      {/* Under the form, not beside the password field: somebody who is about to type a
          password they know should not have their eye drawn to the recovery route. */}
      <p className="text-body text-ink3">
        <Link href="/forgot-password" className="link-aurora">
          Forgot your password?
        </Link>
      </p>

      <p className="text-body text-ink3">
        Not registered yet?{' '}
        <Link href="/owner/signup" className="link-aurora">
          Create a company
        </Link>
      </p>
    </AuthCard>
  );
}

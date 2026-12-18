'use client';

import Link from 'next/link';
import { useState } from 'react';
import { apiFetch } from '../../../../lib/api';
import { forgetStoredSession } from '../../../../lib/storedSession';
import { BackButton } from '../../../../components/ui/BackButton';
import { useAlert } from '../../../../components/ui/AlertDialog';
import { AuthCard, Field, SubmitButton } from '../../../../components/ui/Form';

/**
 * Employee sign-in: email and password (§3.6).
 *
 * THE COMPANY CODE IS GONE, and removing it is the whole point of the change behind
 * this file. It was here because employee emails were unique only within a company, so
 * the code was what told the server which tenant to check the password against — and in
 * practice it was the most common reason somebody could not sign in at the start of a
 * shift: twelve characters, held by their employer, needed on a phone.
 *
 * Migration 0024 made an email name exactly one account anywhere in the system, so the
 * server resolves the company from the address itself. The tenant is still known before
 * the password is checked, which is still why this form needs no second factor.
 */
export default function EmployeeLoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const alert = useAlert();
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    try {
      const result = await apiFetch<{ user: { status: string } }>('/auth/login/employee', {
        method: 'POST',
        body: { email, password },
      });
      // A new sign-in: whatever session this browser kept belongs to somebody else.
      forgetStoredSession();
      // A pending employee gets a real session on purpose — they need one to see
      // their own status page. The server keeps them off everything else.
      window.location.assign(
        result.user.status === 'pending' ? '/employee/pending' : '/employee/dashboard',
      );
    } catch (err) {
      alert.showError(err);
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthCard
      title="Employee sign-in"
      subtitle="Use the email address you signed up with."
      back={<BackButton href="/choose-role" />}
    >
      <form onSubmit={submit} className="space-y-5">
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
        <SubmitButton pending={pending}>Sign in</SubmitButton>
      </form>

      <p className="text-body text-ink3">
        <Link href="/forgot-password" className="link-aurora">
          Forgot your password?
        </Link>
      </p>

      <p className="text-body text-ink3">
        Not joined yet?{' '}
        <Link href="/employee/signup" className="link-aurora">
          Request access
        </Link>
      </p>
    </AuthCard>
  );
}

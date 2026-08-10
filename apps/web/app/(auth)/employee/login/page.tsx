'use client';

import Link from 'next/link';
import { useState } from 'react';
import { apiFetch } from '../../../../lib/api';
import { BackButton } from '../../../../components/ui/BackButton';
import { useAlert } from '../../../../components/ui/AlertDialog';
import { AuthCard, Field, SubmitButton } from '../../../../components/ui/Form';

/**
 * Employee sign-in: email + password + company code (§3.6).
 *
 * The company code is required because employee emails are only unique WITHIN a
 * company — the same person could work for two. It also means the tenant is known
 * before the password is checked, which is why this form needs no second factor.
 */
export default function EmployeeLoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [companyCode, setCompanyCode] = useState('');
  const alert = useAlert();
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    try {
      const result = await apiFetch<{ user: { status: string } }>('/auth/login/employee', {
        method: 'POST',
        body: { email, password, companyCode },
      });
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
      subtitle="You will need the company code from your employer."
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
        <Field
          label="Company code"
          value={companyCode}
          onChange={setCompanyCode}
          required
          hint="Twelve characters, e.g. 4KTP-9RWZ-2H8M. Case does not matter."
          autoComplete="organization"
          maxLength={20}
        />
        <SubmitButton pending={pending}>Sign in</SubmitButton>
      </form>

      <p className="text-body text-ink3">
        <Link
          href="/forgot-password"
          className="underline underline-offset-2 hover:text-brand-ink"
        >
          Forgot your password?
        </Link>
      </p>

      <p className="text-body text-ink3">
        Not joined yet?{' '}
        <Link
          href="/employee/signup"
          className="underline underline-offset-2 hover:text-brand-ink"
        >
          Request access
        </Link>
      </p>
    </AuthCard>
  );
}

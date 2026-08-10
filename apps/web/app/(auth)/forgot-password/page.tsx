'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiFetch } from '../../../lib/api';
import { BackButton } from '../../../components/ui/BackButton';
import { useAlert } from '../../../components/ui/AlertDialog';
import { AuthCard, Field, SubmitButton } from '../../../components/ui/Form';
import { OtpInput } from '../../../components/ui/OtpInput';

/**
 * Forgotten passwords — ONE SCREEN FOR BOTH CONSOLES.
 *
 * The two sign-ins differ because their emails differ: an owner's is unique across the
 * whole product, an employee's only within their company. That is one optional field
 * here, not two screens — and a person who has forgotten their password should not also
 * have to work out which kind of account they have before they can say so.
 *
 * WHAT IT DELIBERATELY NEVER SAYS is whether the address exists. The server answers
 * identically either way (§3.6 anti-enumeration), and this screen has to keep that
 * promise: it advances to the code step for every address, including ones with no
 * account. An honest "we sent it if it exists" is the price of not turning this into a
 * membership oracle, and the copy says exactly that rather than pretending.
 */
export default function ForgotPasswordPage() {
  const router = useRouter();
  const alert = useAlert();

  const [stage, setStage] = useState<'ask' | 'reset'>('ask');
  const [email, setEmail] = useState('');
  const [companyCode, setCompanyCode] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);

  const askForCode = async (event: React.FormEvent) => {
    event.preventDefault();
    setPending(true);
    await alert.run(async () => {
      await apiFetch('/auth/password/forgot', {
        method: 'POST',
        // Sent only when filled in. An owner leaves it blank; the server then resolves
        // the account through the owner directory instead.
        body: { email, ...(companyCode ? { companyCode } : {}) },
      });
      setStage('reset');
    });
    setPending(false);
  };

  const setNewPassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setPending(true);
    await alert.run(async () => {
      await apiFetch('/auth/password/reset', {
        method: 'POST',
        body: {
          email,
          ...(companyCode ? { companyCode } : {}),
          code,
          newPassword: password,
        },
      });

      alert.show({
        tone: 'success',
        title: 'Password changed',
        // The sign-out is stated, because it is surprising and it is the security
        // property: a reset that left the old sessions alive would protect nobody.
        message:
          'Sign in with your new password. Any other device that was signed in has been signed out.',
      });
      router.push(companyCode ? '/employee/login' : '/owner/login');
    });
    setPending(false);
  };

  if (stage === 'reset') {
    return (
      <AuthCard
        title="Enter the code"
        subtitle={`If ${email} has an account, a six-digit code is on its way. It expires in ten minutes.`}
        back={
          <BackButton
            href="/choose-role"
            onBack={() => {
              setStage('ask');
              setCode('');
            }}
          />
        }
      >
        <form onSubmit={setNewPassword} className="space-y-5">
          <OtpInput value={code} onChange={setCode} />
          <Field
            label="New password"
            type="password"
            value={password}
            onChange={setPassword}
            required
            autoComplete="new-password"
          />
          <SubmitButton pending={pending}>Set new password</SubmitButton>
        </form>

        <button
          type="button"
          onClick={() => {
            setStage('ask');
            setCode('');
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
      title="Forgot your password"
      subtitle="We will email you a code to set a new one."
      back={<BackButton href="/choose-role" />}
    >
      <form onSubmit={askForCode} className="space-y-5">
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
          label="Company code"
          value={companyCode}
          onChange={setCompanyCode}
          /*
           * Optional, and the hint says who needs it. Staff emails are only unique
           * within a company, so without this the same address at two employers would
           * be ambiguous — and a reset landing on the wrong person's account is the one
           * outcome worth an extra field to avoid.
           */
          hint="Staff only — the code on your sign-in screen. Owners can leave this empty."
        />
        <SubmitButton pending={pending}>Email me a code</SubmitButton>
      </form>

      <p className="text-body text-ink3">
        Remembered it?{' '}
        <Link
          href="/owner/login"
          className="underline underline-offset-2 hover:text-brand-ink"
        >
          Owner sign-in
        </Link>{' '}
        ·{' '}
        <Link
          href="/employee/login"
          className="underline underline-offset-2 hover:text-brand-ink"
        >
          Staff sign-in
        </Link>
      </p>
    </AuthCard>
  );
}

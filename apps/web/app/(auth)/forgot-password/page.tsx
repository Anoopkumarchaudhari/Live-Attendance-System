'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiFetch } from '../../../lib/api';
import { BackButton } from '../../../components/ui/BackButton';
import { useAlert } from '../../../components/ui/AlertDialog';
import { AuthCard, Field, SubmitButton } from '../../../components/ui/Form';
import { OtpInput } from '../../../components/ui/OtpInput';
import { ResendCode } from '../../../components/ui/ResendCode';

/**
 * Forgotten passwords — ONE SCREEN FOR BOTH CONSOLES.
 *
 * IT ASKS FOR AN EMAIL AND NOTHING ELSE. Staff used to need their company code here as
 * well, because their address was unique only within a company; migration 0024 made
 * every email name one account, so the server resolves owner and staff the same way and
 * the field has gone. That matters more on this screen than on the sign-in it mirrors:
 * somebody who has forgotten their password has very often mislaid the code too, and
 * the old form asked them for both at once.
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
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);

  const askForCode = async (event: React.FormEvent) => {
    event.preventDefault();
    setPending(true);
    await alert.run(async () => {
      await apiFetch('/auth/password/forgot', {
        method: 'POST',
        body: { email },
      });
      setStage('reset');
    });
    setPending(false);
  };

  const setNewPassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setPending(true);
    await alert.run(async () => {
      const result = await apiFetch<{ role?: 'owner' | 'employee' }>('/auth/password/reset', {
        method: 'POST',
        body: { email, code, newPassword: password },
      });

      alert.show({
        tone: 'success',
        title: 'Password changed',
        // The sign-out is stated, because it is surprising and it is the security
        // property: a reset that left the old sessions alive would protect nobody.
        message:
          'Sign in with your new password. Any other device that was signed in has been signed out.',
      });
      /*
       * The server says which sign-in this account uses; it can, because a reset only
       * gets this far once a code has been proved. Staff by default when it does not —
       * an older API build has no `role` in this response, and sending somebody to the
       * wrong page is a wrong link rather than a wrong outcome.
       */
      router.push(result?.role === 'owner' ? '/owner/login' : '/employee/login');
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
          <ResendCode
            onResend={async () => {
              try {
                await apiFetch('/auth/password/forgot', { method: 'POST', body: { email } });
                setCode('');
              } catch (err) {
                alert.showError(err);
                throw err;
              }
            }}
          />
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
        <SubmitButton pending={pending}>Email me a code</SubmitButton>
      </form>

      <p className="text-body text-ink3">
        Remembered it?{' '}
        <Link href="/owner/login" className="link-aurora">
          Owner sign-in
        </Link>{' '}
        ·{' '}
        <Link href="/employee/login" className="link-aurora">
          Staff sign-in
        </Link>
      </p>
    </AuthCard>
  );
}

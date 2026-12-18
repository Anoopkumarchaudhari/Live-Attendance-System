'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { apiFetch } from '../../../../lib/api';
import { setAccessToken } from '../../../../lib/useApi';
import { BackButton } from '../../../../components/ui/BackButton';
import { useAlert } from '../../../../components/ui/AlertDialog';
import { AuthCard, Field, SubmitButton } from '../../../../components/ui/Form';
import { OtpInput } from '../../../../components/ui/OtpInput';
import { ResendCode } from '../../../../components/ui/ResendCode';

/**
 * Sign-in for a delegate — an account that can read the owner console and change
 * nothing.
 *
 * EMAIL AND PASSWORD, and no company code — the same two things an owner and a member
 * of staff type. It used to be a USERNAME, which had to be unique across every company
 * on the platform to work without a code: "manager" went to whichever company asked
 * first, and every owner after that was turned away. The address the owner entered for
 * the account is unique to a person already, and they cannot have lost it — the code
 * on the next step is sent there.
 *
 * THE SECOND FACTOR GOES TO THEM, and the owner is emailed that a sign-in happened. That
 * pairing is the point: no daily relaying of codes, and no sign-in the owner cannot see.
 */
export default function DelegateLoginPage() {
  const router = useRouter();
  const alert = useAlert();

  const [stage, setStage] = useState<'credentials' | 'code'>('credentials');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  /**
   * The receipt the password step hands back, carried to the code step. In state, not
   * storage: it is worth nothing without a code of the same age, and a reload correctly
   * sends the person back to the password.
   */
  const [mfaToken, setMfaToken] = useState('');
  const [pending, setPending] = useState(false);

  const submitCredentials = async (event: React.FormEvent) => {
    event.preventDefault();
    setPending(true);
    await alert.run(async () => {
      const result = await apiFetch<{ mfaToken: string }>('/auth/login/delegate', {
        method: 'POST',
        body: { email, password },
      });
      setMfaToken(result.mfaToken);
      setStage('code');
    });
    setPending(false);
  };

  const submitCode = async (event: React.FormEvent) => {
    event.preventDefault();
    setPending(true);
    await alert.run(async () => {
      const result = await apiFetch<{ accessToken: string }>(
        '/auth/login/delegate/verify',
        { method: 'POST', body: { email, code, mfaToken } },
      );
      /*
       * Held in memory, exactly as the other consoles hold theirs — never in
       * localStorage, which any injected script can read. The refresh cookie is what
       * survives a reload.
       */
      setAccessToken(result.accessToken);
      router.push('/owner/dashboard');
    });
    setPending(false);
  };

  if (stage === 'code') {
    return (
      <AuthCard
        title="Check your email"
        subtitle="We sent a six-digit code to the address on this account. It expires in ten minutes."
        back={
          <BackButton
            href="/choose-role"
            onBack={() => {
              setStage('credentials');
              setCode('');
              // The old attempt's receipt must not survive to be paired with a new code.
              setMfaToken('');
            }}
          />
        }
      >
        <form onSubmit={submitCode} className="space-y-5">
          <OtpInput value={code} onChange={setCode} />
          <ResendCode
            onResend={async () => {
              try {
                const result = await apiFetch<{ mfaToken: string }>('/auth/login/delegate', {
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
        <p className="text-label text-ink3">
          {/* Said before they wonder about it. An account holder who discovers later
              that their employer is notified feels watched; one told up front knows
              where they stand. */}
          The company owner is told when this account signs in.
        </p>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Staff console sign-in"
      subtitle="For accounts your employer created for you to view records."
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
          hint="The email address your employer set this account up with."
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

      <p className="text-body text-ink3">
        Are you an employee?{' '}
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

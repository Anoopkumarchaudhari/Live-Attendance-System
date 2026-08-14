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

/**
 * Sign-in for a delegate — an account that can read the owner console and change
 * nothing.
 *
 * USERNAME, NOT EMAIL, and no company code. The owner creates these accounts and hands
 * over a username; asking a supervisor to also memorise a company code to reach a screen
 * they are only allowed to look at is friction with nothing on the other side of it.
 * Usernames are unique across the whole platform to make that possible.
 *
 * THE SECOND FACTOR GOES TO THEM, and the owner is emailed that a sign-in happened. That
 * pairing is the point: no daily relaying of codes, and no sign-in the owner cannot see.
 */
export default function DelegateLoginPage() {
  const router = useRouter();
  const alert = useAlert();

  const [stage, setStage] = useState<'credentials' | 'code'>('credentials');
  const [username, setUsername] = useState('');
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
        body: { username, password },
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
        { method: 'POST', body: { username, code, mfaToken } },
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
          label="Username"
          value={username}
          onChange={setUsername}
          required
          autoComplete="username"
          hint="The username your employer gave you — not an email address."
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

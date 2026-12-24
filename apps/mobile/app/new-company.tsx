import { useState } from 'react';
import { useRouter } from 'expo-router';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { messageOf } from '../src/api/errors';
import { useFormError } from '../src/api/recover';
import { finishCompany, sendSignUpCode, startCompany, verifySignUpCode, type NewCompany } from '../src/api/signUp';
import { WEB_URL } from '../src/config';
import { AuthHero } from '../src/ui/AuthHero';
import { Banner, Button, Field, Link, Screen, Section } from '../src/ui/components';
import { colors, fonts } from '../src/ui/theme';

const EMPTY: NewCompany = {
  companyName: '',
  ownerName: '',
  email: '',
  password: '',
  confirmPassword: '',
  organizationSize: '',
  gstin: '',
};

type Step =
  | { kind: 'details' }
  /** `verified`: the code was accepted, and is used up; only creating the company is left. */
  | { kind: 'code'; token: string; verified: boolean }
  | { kind: 'done'; companyName: string; companyCode: string };

/** An owner registering a company: details, the emailed code, then the company code. */
export default function NewCompanyScreen() {
  const router = useRouter();
  const [form, setForm] = useState(EMPTY);
  const [step, setStep] = useState<Step>({ kind: 'details' });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useFormError();

  const set = (key: keyof NewCompany) => (value: string) => setForm((now) => ({ ...now, [key]: value }));

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (step.kind === 'done') {
    return (
      <Screen>
        <AuthHero title="Company ready" />
        <Section>{step.companyName}</Section>
        <View style={styles.codeBox}>
          <Text style={styles.codeLabel}>Company code</Text>
          <Text selectable style={styles.code}>
            {step.companyCode}
          </Text>
        </View>
        <Button label="Open owner console" onPress={() => void Linking.openURL(`${WEB_URL}/owner/login`)} />
        <Button label="Back to sign in" variant="neutral" onPress={() => router.dismissTo('/sign-in')} />
      </Screen>
    );
  }

  if (step.kind === 'code') {
    const { token, verified } = step;
    return (
      <Screen>
        <AuthHero title="Check your email" />
        <View style={styles.form}>
          <Text style={styles.to}>Code sent to {form.email.trim()}</Text>
          {verified ? null : (
            <Field
              label="Code"
              value={code}
              onChangeText={(text) => setCode(text.replace(/\D/g, '').slice(0, 6))}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              maxLength={6}
            />
          )}
          {error ? <Banner tone="error">{error}</Banner> : null}
          <Button
            label="Create company"
            busy={busy}
            disabled={!verified && code.length !== 6}
            onPress={() =>
              void run(async () => {
                if (!verified) {
                  await verifySignUpCode(form.email, code);
                  setStep({ kind: 'code', token, verified: true });
                }
                setStep({ kind: 'done', ...(await finishCompany(token)) });
              })
            }
          />
          {verified ? null : (
            <View style={styles.again}>
              <Link label="Send a new code" onPress={() => void run(async () => void (await sendSignUpCode(form.email)))} />
            </View>
          )}
          <Button label="Back" variant="neutral" disabled={busy} onPress={() => setStep({ kind: 'details' })} />
        </View>
      </Screen>
    );
  }

  const ready = [form.companyName, form.ownerName, form.email, form.password, form.confirmPassword].every((v) => v.trim());
  return (
    <Screen>
      <AuthHero title="Register company" />
      <View style={styles.form}>
        <Field label="Company name" value={form.companyName} onChangeText={set('companyName')} autoComplete="organization" />
        <Field label="Number of staff" value={form.organizationSize} onChangeText={set('organizationSize')} keyboardType="number-pad" />
        <Field label="GSTIN · optional" value={form.gstin} onChangeText={set('gstin')} autoCapitalize="characters" maxLength={15} />
        <Field label="Your name" value={form.ownerName} onChangeText={set('ownerName')} autoComplete="name" />
        <Field
          label="Your email"
          value={form.email}
          onChangeText={set('email')}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
        />
        <Field
          label="Password · 10+ characters"
          value={form.password}
          onChangeText={set('password')}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="new-password"
        />
        <Field
          label="Password again"
          value={form.confirmPassword}
          onChangeText={set('confirmPassword')}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="new-password"
        />
        {error ? <Banner tone="error">{error}</Banner> : null}
        <Button
          label="Continue"
          busy={busy}
          disabled={!ready}
          onPress={() =>
            void run(async () => {
              const token = await startCompany(form);
              setCode('');
              setStep({ kind: 'code', token, verified: false });
            })
          }
        />
        <Button label="Back" variant="neutral" disabled={busy} onPress={() => router.dismissTo('/sign-up')} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  form: { gap: 10 },
  to: { fontFamily: fonts.bodyMedium, fontSize: 15, color: colors.ink2, marginHorizontal: 4 },
  again: { alignItems: 'center' },
  codeBox: {
    alignItems: 'center',
    gap: 6,
    padding: 20,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cardLine,
    backgroundColor: colors.surface,
  },
  codeLabel: { fontFamily: fonts.body, fontSize: 13, color: colors.ink2 },
  code: { fontFamily: fonts.bodyBold, fontSize: 28, letterSpacing: 2, color: colors.ink },
});

import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { messageOf } from '../src/api/errors';
import { useFormError } from '../src/api/recover';
import { companyOfQr, joinByCode, joinByQr } from '../src/api/signUp';
import { useSession } from '../src/session/SessionContext';
import { AuthHero } from '../src/ui/AuthHero';
import { Banner, Button, Field, Group, ListRow, Screen } from '../src/ui/components';
import { QrScanner } from '../src/ui/QrScanner';

/**
 * Staff joining a company, by its QR or by its code and the owner's email. Both end in the
 * owner's approval queue; the person is signed in at once and waits on the Pending screen.
 */
export default function Join() {
  const router = useRouter();
  const { signIn } = useSession();
  const { scan } = useLocalSearchParams<{ scan?: string }>();
  const [scanning, setScanning] = useState(scan === '1');
  const [company, setCompany] = useState<{ token: string; name: string } | null>(null);
  const [person, setPerson] = useState({ name: '', email: '', password: '', confirmPassword: '' });
  const [companyEmail, setCompanyEmail] = useState('');
  const [companyCode, setCompanyCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useFormError();
  /** The request is in: only signing in is left, and asking again would be refused. */
  const [asked, setAsked] = useState<string | null>(null);

  const set = (key: keyof typeof person) => (value: string) => setPerson((now) => ({ ...now, [key]: value }));

  const scanned = useCallback(async (token: string) => {
    setScanning(false);
    setBusy(true);
    setError(null);
    try {
      setCompany({ token, name: (await companyOfQr(token)).companyName });
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }, []);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      if (!asked) {
        const result = company
          ? await joinByQr(company.token, person)
          : await joinByCode(person, { companyEmail, companyCode });
        setAsked(result.companyName);
      }
      // The session guard moves on to Pending.
      await signIn(person.email, person.password);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (asked) {
    return (
      <Screen>
        <AuthHero title="Request sent" />
        <Banner tone="success">{asked} will approve your account</Banner>
        {error ? <Banner tone="error">{error}</Banner> : null}
        <Button label="Sign in" busy={busy} onPress={() => void submit()} />
      </Screen>
    );
  }

  const ready =
    person.name.trim().length > 1 &&
    person.email.trim().length > 3 &&
    person.password.length > 0 &&
    person.confirmPassword.length > 0 &&
    (company !== null || (companyEmail.trim().length > 3 && companyCode.trim().length > 0));

  return (
    <Screen>
      <AuthHero title="Join your company" />
      <Group>
        <ListRow
          label={company ? company.name : 'Scan company QR'}
          icon="live"
          {...(company ? { value: 'Change' } : {})}
          onPress={() => setScanning(true)}
          last
        />
      </Group>
      <View style={styles.form}>
        {company ? null : (
          <>
            <Field label="Company code" value={companyCode} onChangeText={setCompanyCode} autoCapitalize="characters" autoCorrect={false} />
            <Field
              label="Owner's email"
              value={companyEmail}
              onChangeText={setCompanyEmail}
              autoCapitalize="none"
              keyboardType="email-address"
            />
          </>
        )}
        <Field label="Your full name" value={person.name} onChangeText={set('name')} autoComplete="name" />
        <Field
          label="Your email"
          value={person.email}
          onChangeText={set('email')}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
        />
        <Field
          label={`Password · ${company ? 8 : 10}+ characters`}
          value={person.password}
          onChangeText={set('password')}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="new-password"
        />
        <Field
          label="Password again"
          value={person.confirmPassword}
          onChangeText={set('confirmPassword')}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="new-password"
        />
        {error ? <Banner tone="error">{error}</Banner> : null}
        <Button label="Ask to join" busy={busy} disabled={!ready} onPress={() => void submit()} />
        <Button label="Back" variant="neutral" disabled={busy} onPress={() => router.dismissTo('/sign-up')} />
      </View>
      {scanning ? <QrScanner onToken={(token) => void scanned(token)} onClose={() => setScanning(false)} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({ form: { gap: 10 } });

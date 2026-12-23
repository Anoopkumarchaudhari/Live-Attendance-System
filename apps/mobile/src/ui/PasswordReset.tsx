import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { api } from '../api/client';
import { messageOf } from '../api/errors';
import { Banner, Button, Field, Link } from './components';
import { colors, fonts } from './theme';

/** The server's own rule for a new password (shared `Password`). */
const MIN_LENGTH = 10;

/**
 * Forgot password, inside the app: a code to the email, then the code and a new password.
 * The same two routes the website's /forgot-password uses (auth.routes.ts). A reset ends
 * every session, this phone's too, so `onDone` sends the person to sign in again.
 */
export function PasswordReset({ email: knownEmail, onDone }: { email?: string; onDone: () => void }) {
  const [email, setEmail] = useState(knownEmail ?? '');
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const sendCode = () =>
    run(async () => {
      await api('/auth/password/forgot', { method: 'POST', body: { email: email.trim() } });
      setSent(true);
    });

  const change = () =>
    run(async () => {
      await api('/auth/password/reset', {
        method: 'POST',
        body: { email: email.trim(), code: code.trim(), newPassword: password },
      });
      onDone();
    });

  if (!sent) {
    return (
      <View style={styles.form}>
        {knownEmail ? (
          <Text style={styles.to}>{knownEmail}</Text>
        ) : (
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            textContentType="emailAddress"
          />
        )}
        {error ? <Banner tone="error">{error}</Banner> : null}
        <Button label="Send code" busy={busy} disabled={email.trim().length < 4} onPress={() => void sendCode()} />
      </View>
    );
  }

  return (
    <View style={styles.form}>
      <Text style={styles.to}>Code sent to {email.trim()}</Text>
      <Field
        label="Code"
        value={code}
        onChangeText={(text) => setCode(text.replace(/\D/g, '').slice(0, 6))}
        keyboardType="number-pad"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        maxLength={6}
      />
      <Field
        label={`New password · ${MIN_LENGTH}+ characters`}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="new-password"
        textContentType="newPassword"
      />
      {error ? <Banner tone="error">{error}</Banner> : null}
      <Button
        label="Change password"
        busy={busy}
        disabled={code.length !== 6 || password.length < MIN_LENGTH}
        onPress={() => void change()}
      />
      <View style={styles.again}>
        <Link label="Send a new code" onPress={() => void sendCode()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 10 },
  to: { fontFamily: fonts.bodyMedium, fontSize: 15, color: colors.ink2, marginHorizontal: 4 },
  again: { alignItems: 'center' },
});

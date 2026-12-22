import { useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { messageOf } from '../src/api/errors';
import { WEB_URL } from '../src/config';
import { useSession } from '../src/session/SessionContext';
import { Banner, Body, Button, Card, Field, Screen, Title } from '../src/ui/components';
import { colors, space } from '../src/ui/theme';

/**
 * Email and password: the same account as the website's staff sign-in. The server
 * finds the company from the email, so there's no company code to type.
 *
 * Joining a company and resetting a password stay on the website for now. Both are
 * one link away, so nobody is stuck here.
 */
export default function SignIn() {
  const { signIn } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = email.trim().length > 3 && password.length > 0;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await signIn(email, password);
      // The session guard moves the app on; nothing to navigate here.
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      <View style={styles.header}>
        <Text style={styles.brand}>Vision</Text>
        <Body muted>Check in and out of work from your phone.</Body>
      </View>

      <Card>
        <Title>Sign in</Title>
        <Field
          label="Email"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          textContentType="emailAddress"
          placeholder="you@example.com"
        />
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry={!showPassword}
          autoCapitalize="none"
          autoComplete="current-password"
          textContentType="password"
          onSubmitEditing={() => ready && void submit()}
        />
        <Pressable onPress={() => setShowPassword((v) => !v)} accessibilityRole="button">
          <Text style={styles.link}>{showPassword ? 'Hide password' : 'Show password'}</Text>
        </Pressable>

        {error ? <Banner tone="error">{error}</Banner> : null}

        <Button label="Sign in" onPress={() => void submit()} disabled={!ready} busy={busy} tall />
      </Card>

      <View style={styles.links}>
        <Pressable onPress={() => void Linking.openURL(`${WEB_URL}/forgot-password`)}>
          <Text style={styles.link}>Forgot your password?</Text>
        </Pressable>
        <Pressable onPress={() => void Linking.openURL(WEB_URL)}>
          <Text style={styles.link}>New here? Join your company on the website</Text>
        </Pressable>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { gap: space.xs, marginTop: space.xxl },
  brand: { fontSize: 36, fontWeight: '800', color: colors.checkin },
  links: { gap: space.md, alignItems: 'center' },
  link: { color: colors.brand, fontSize: 16, fontWeight: '600', paddingVertical: space.xs },
});

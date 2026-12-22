import { useState } from 'react';
import { Image, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import logoMark from '../assets/logo.png';
import { messageOf } from '../src/api/errors';
import { WEB_URL } from '../src/config';
import { useSession } from '../src/session/SessionContext';
import { Banner, Button, Card, Credits, Field, Screen, Title } from '../src/ui/components';
import { colors, fonts, space } from '../src/ui/theme';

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
      <View style={styles.hero}>
        <View style={styles.brandRow}>
          <Image source={logoMark} style={styles.mark} resizeMode="contain" />
          <Text style={styles.brand}>VISION</Text>
        </View>
        <Text style={styles.tagline}>Check in and out of work from your phone.</Text>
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

      <View style={styles.foot}>
        <Credits />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  // The navy band of the website's header, carried down behind the mark.
  hero: {
    backgroundColor: colors.nav,
    marginHorizontal: -space.lg,
    marginTop: -space.lg,
    paddingHorizontal: space.xl,
    paddingTop: space.xxl,
    paddingBottom: space.xxl,
    gap: space.sm,
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
  },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  mark: { width: 46, height: 34 },
  brand: { fontFamily: fonts.displaySemi, fontSize: 34, letterSpacing: 7, color: colors.onFill },
  tagline: { fontFamily: fonts.body, fontSize: 16, color: colors.navMuted },
  links: { gap: space.md, alignItems: 'center' },
  link: { color: colors.brandInk, fontSize: 16, fontFamily: fonts.bodySemi, paddingVertical: space.xs },
  foot: { flexGrow: 1, justifyContent: 'flex-end' },
});

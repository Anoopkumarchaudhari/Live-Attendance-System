import { useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { messageOf } from '../src/api/errors';
import { WEB_URL } from '../src/config';
import { useSession } from '../src/session/SessionContext';
import { Banner, Button, Credits, Field, Screen } from '../src/ui/components';
import { PasswordReset } from '../src/ui/PasswordReset';
import { colors, fonts, space } from '../src/ui/theme';

/**
 * Email and password: the same account as the website's staff sign-in. The server
 * finds the company from the email, so there's no company code to type. Forgot password
 * is done here too; joining a company stays on the website (it starts from a QR code).
 */
export default function SignIn() {
  const { signIn } = useSession();
  const [mode, setMode] = useState<'signIn' | 'reset'>('signIn');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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

  const resetting = mode === 'reset';

  return (
    <Screen>
      <View style={styles.hero}>
        <Text accessibilityRole="header" style={styles.heroTitle}>
          {resetting ? 'Reset password' : 'Sign in'}
        </Text>
      </View>

      {resetting ? (
        <PasswordReset
          onDone={() => {
            setMode('signIn');
            setPassword('');
            setNotice('Password changed. Sign in with the new one.');
          }}
        />
      ) : (
        <View style={styles.form}>
          {notice ? <Banner tone="success">{notice}</Banner> : null}
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            textContentType="emailAddress"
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
          <Pressable
            onPress={() => setShowPassword((v) => !v)}
            accessibilityRole="button"
            style={styles.showBox}
            hitSlop={8}
          >
            <Text style={styles.show}>{showPassword ? 'Hide password' : 'Show password'}</Text>
          </Pressable>
          {error ? <Banner tone="error">{error}</Banner> : null}
          <Button label="Sign in" onPress={() => void submit()} disabled={!ready} busy={busy} />
        </View>
      )}

      <Pressable
        accessibilityRole="button"
        onPress={() => {
          setError(null);
          setNotice(null);
          setMode(resetting ? 'signIn' : 'reset');
        }}
        style={styles.linkBox}
      >
        <Text style={styles.link}>{resetting ? 'Back to sign in' : 'Forgot password?'}</Text>
      </Pressable>

      <View style={styles.foot}>
        {resetting ? null : (
          <Pressable accessibilityRole="link" onPress={() => void Linking.openURL(WEB_URL)} style={styles.linkBox}>
            <Text style={styles.link}>Join your company</Text>
          </Pressable>
        )}
        <Credits />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  // The bronze band of the shell's header, carried down behind the title.
  hero: {
    backgroundColor: colors.nav,
    marginHorizontal: -space.lg,
    marginTop: -space.lg,
    marginBottom: space.sm,
    minHeight: 168,
    justifyContent: 'flex-end',
    paddingHorizontal: 20,
    paddingBottom: space.xl,
  },
  heroTitle: { fontFamily: fonts.bodyBold, fontSize: 34, lineHeight: 40, letterSpacing: -0.6, color: colors.navText },
  form: { gap: 10 },
  showBox: { alignSelf: 'flex-end', minHeight: 32, justifyContent: 'center' },
  show: { fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.brandInk },
  linkBox: { alignSelf: 'center', minHeight: 44, justifyContent: 'center' },
  link: { color: colors.brandInk, fontSize: 17, fontFamily: fonts.bodySemi },
  foot: { flexGrow: 1, justifyContent: 'flex-end', alignItems: 'center' },
});

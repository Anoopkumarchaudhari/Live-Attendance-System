import { Alert, Linking, Platform, StyleSheet, View } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { WEB_URL } from '../config';
import { Banner, Body, Button, Card, Screen, Title } from '../ui/components';
import { colors, radius, space } from '../ui/theme';
import { useUpdate } from './UpdateContext';

const EXPLAINED_KEY = 'vision.installExplained';

/**
 * Android asks "Allow this app to install unknown apps?" the first time. Said BEFORE it
 * happens, once, because a settings page appearing out of nowhere reads to most people as
 * something having gone wrong.
 */
async function explainFirstInstall(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  if (await SecureStore.getItemAsync(EXPLAINED_KEY).catch(() => null)) return true;
  return new Promise((resolve) =>
    Alert.alert(
      'One-time step',
      'Android may ask whether Vision can install updates. If it does, turn on "Allow from this source", then press Back and tap Update now again.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        {
          text: 'Continue',
          onPress: () => {
            void SecureStore.setItemAsync(EXPLAINED_KEY, '1').catch(() => undefined);
            resolve(true);
          },
        },
      ],
    ),
  );
}

function useInstallAction() {
  const { startInstall } = useUpdate();
  return async () => {
    if (await explainFirstInstall()) await startInstall();
  };
}

function Progress({ fraction }: { fraction: number }) {
  return (
    <View style={styles.track} accessibilityRole="progressbar" accessibilityValue={{ now: Math.round(fraction * 100), min: 0, max: 100 }}>
      <View style={[styles.fill, { width: `${Math.round(fraction * 100)}%` }]} />
    </View>
  );
}

/** Replaces the whole app when this build is older than the API accepts. */
export function UpdateRequired() {
  const { state, install } = useUpdate();
  const run = useInstallAction();
  const release = state.kind === 'none' ? null : state.release;
  const downloading = install.kind === 'downloading';

  return (
    <Screen>
      <Card>
        <Title>Please update Vision</Title>
        <Body>
          This version of the app is no longer supported.
          {release ? ` Version ${release.versionName} is ready to install.` : ''}
        </Body>
        {release?.notes ? <Body muted>{release.notes}</Body> : null}
        {downloading ? <Progress fraction={install.fraction} /> : null}
        {install.kind === 'failed' ? <Banner tone="error">{install.message}</Banner> : null}
        <Button
          label={downloading ? `Downloading… ${Math.round(install.fraction * 100)}%` : 'Update now'}
          tall
          busy={false}
          disabled={downloading}
          onPress={() => void run()}
        />
      </Card>
      {/* The way out: a failed download must never cost someone their attendance. */}
      <Card>
        <Body>Can't update right now? You can still check in on the website.</Body>
        <Button label="Check in on the website" variant="secondary" onPress={() => void Linking.openURL(WEB_URL)} />
      </Card>
    </Screen>
  );
}

/** The optional prompt on Today. The screen only draws it when no punch is in progress. */
export function UpdateCard() {
  const { state, install, later } = useUpdate();
  const run = useInstallAction();
  if (state.kind !== 'optional') return null;
  const downloading = install.kind === 'downloading';

  return (
    <Card>
      <Title>Update available</Title>
      <Body>Vision {state.release.versionName} is ready to install.</Body>
      {state.release.notes ? <Body muted>{state.release.notes}</Body> : null}
      {downloading ? <Progress fraction={install.fraction} /> : null}
      {install.kind === 'failed' ? <Banner tone="error">{install.message}</Banner> : null}
      <View style={styles.row}>
        <View style={styles.grow}>
          <Button
            label={downloading ? `${Math.round(install.fraction * 100)}%` : 'Update now'}
            disabled={downloading}
            onPress={() => void run()}
          />
        </View>
        <View style={styles.grow}>
          <Button label="Later" variant="secondary" disabled={downloading} onPress={() => void later()} />
        </View>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  track: { height: 8, borderRadius: radius.sm, backgroundColor: colors.canvas, overflow: 'hidden' },
  fill: { height: 8, backgroundColor: colors.brand },
  row: { flexDirection: 'row', gap: space.md },
  grow: { flex: 1 },
});

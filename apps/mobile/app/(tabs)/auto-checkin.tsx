import { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, Linking, Platform, StyleSheet, Switch, Text, View } from 'react-native';
import { messageOf } from '../../src/api/errors';
import { useApiData } from '../../src/api/useApiData';
import {
  askForBackgroundLocation,
  askForNotifications,
  autoStatus,
  turnAutoOff,
  turnAutoOn,
  type AutoStatus,
} from '../../src/auto/setup';
import { PRIVACY_URL } from '../../src/config';
import { punchMode, type MyRules } from '../../src/punch/today';
import { useUser } from '../../src/session/SessionContext';
import { BackgroundRow, maker } from '../../src/ui/BackgroundRow';
import { Banner, Group, ListRow, Loading, Screen, Section, Small } from '../../src/ui/components';
import { colors, fonts, space } from '../../src/ui/theme';

/**
 * Setting up automatic check-in with the app closed (phase 5).
 *
 * Three things the phone has to allow, in the order they matter, each with a button that
 * goes straight to the right switch, and each re-checked when the person comes back from
 * the phone's settings:
 *
 *   1. Location "Allow all the time": without it nothing can run with the app closed.
 *   2. Notifications: how they hear "Checked in at 9:02". Optional, but asked.
 *   3. Battery: Xiaomi, Vivo, Oppo, Realme and others stop background apps to save power.
 *      This cannot be checked from the app, so it is explained, with the way there.
 */
export default function AutoCheckInSetup() {
  const user = useUser();
  const rules = useApiData<MyRules>('/me/rules');
  const [status, setStatus] = useState<AutoStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'error' | 'success' | 'info'; text: string } | null>(null);
  const [locationBlocked, setLocationBlocked] = useState(false);

  const refreshStatus = useCallback(async () => {
    setStatus(await autoStatus(user.id));
  }, [user.id]);

  useEffect(() => {
    void refreshStatus();
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refreshStatus();
    });
    return () => subscription.remove();
  }, [refreshStatus]);

  if (!status || (!rules.data && rules.loading)) return <Loading />;

  const allowed = rules.data?.wifiPunch === true && punchMode(rules.data) === 'phone';

  async function allowLocation() {
    setBusy(true);
    const result = await askForBackgroundLocation(explainLocation);
    setLocationBlocked(result === 'blocked');
    await refreshStatus();
    setBusy(false);
  }

  async function allowNotifications() {
    setBusy(true);
    const granted = await askForNotifications();
    if (!granted) {
      setNote({ tone: 'info', text: 'Notifications are off' });
    }
    await refreshStatus();
    setBusy(false);
  }

  async function switchOn() {
    if (!rules.data) return;
    setBusy(true);
    setNote(null);
    try {
      const done = await turnAutoOn(user.id, rules.data);
      setNote(
        done
          ? { tone: 'success', text: 'Automatic check-in is on' }
          : { tone: 'error', text: 'Allow location all the time first' },
      );
    } catch (err) {
      setNote({ tone: 'error', text: messageOf(err) });
    } finally {
      await refreshStatus();
      setBusy(false);
    }
  }

  async function switchOff() {
    setBusy(true);
    await turnAutoOff();
    setNote({ tone: 'info', text: 'Automatic check-in is off' });
    await refreshStatus();
    setBusy(false);
  }

  const location = status.backgroundLocation
    ? { value: 'Allowed', color: colors.present }
    : { value: 'Allow', color: colors.brandInk };
  const notifications = status.notifications
    ? { value: 'Allowed', color: colors.present }
    : { value: 'Allow', color: colors.brandInk };

  return (
    <Screen>
      {rules.error && !rules.data ? <Banner tone="error">{messageOf(rules.error)}</Banner> : null}
      {rules.data && !allowed ? <Banner tone="info">Not available for your company</Banner> : null}

      {allowed ? (
        <>
          <View style={styles.toggle}>
            <Text style={styles.toggleLabel}>Automatic check-in</Text>
            <Switch
              accessibilityLabel="Automatic check-in"
              value={status.on}
              disabled={busy || (!status.on && !status.backgroundLocation)}
              onValueChange={(on) => void (on ? switchOn() : switchOff())}
              trackColor={{ false: colors.line, true: colors.brand }}
              thumbColor={colors.raised}
            />
          </View>
          {note ? <Banner tone={note.tone}>{note.text}</Banner> : null}

          <Section>Needed</Section>
          <Group>
            <ListRow
              label="Location · all the time"
              value={location.value}
              valueColor={location.color}
              // Once allowed, only the system can take it back: open the app's settings page.
              onPress={() =>
                void (status.backgroundLocation || locationBlocked ? Linking.openSettings() : allowLocation())
              }
            />
            <ListRow
              label="Notifications"
              value={notifications.value}
              valueColor={notifications.color}
              last={Platform.OS !== 'android'}
              onPress={() => void (status.notifications ? Linking.openSettings() : allowNotifications())}
            />
            <BackgroundRow last />
          </Group>
          {Platform.OS === 'android' ? <Small>{batteryTip()}</Small> : null}
        </>
      ) : null}
    </Screen>
  );
}

/** Shown before the phone's own question (Google Play requires it, and staff should know). */
function explainLocation(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      'Location when the app is closed',
      'Vision uses this phone’s location even when the app is closed, to check you in when you arrive at the office. Your location is sent only with a check-in or check-out.\n\nOn the next screen choose "Allow all the time".',
      [
        {
          text: 'Privacy policy',
          onPress: () => {
            resolve(false);
            void Linking.openURL(PRIVACY_URL);
          },
        },
        { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Continue', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/** Each maker hides the switch somewhere else, so the line names the maker's own words. */
function batteryTip(): string {
  const m = maker();
  if (/xiaomi|redmi|poco/.test(m)) return 'Battery: Autostart on, Battery saver "No restrictions"';
  if (/vivo|iqoo/.test(m)) return 'Battery: "High background power consumption" and Auto-start on';
  if (/oppo|realme|oneplus/.test(m)) return 'Battery: allow background running and Auto launch';
  if (/samsung/.test(m)) return 'Battery: "Unrestricted", not in "Sleeping apps"';
  return 'Battery: "Unrestricted" or "Don\'t optimise"';
}

const styles = StyleSheet.create({
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    minHeight: 56,
    paddingHorizontal: 14,
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.cardLine,
  },
  toggleLabel: { fontFamily: fonts.bodySemi, fontSize: 16, color: colors.ink },
});

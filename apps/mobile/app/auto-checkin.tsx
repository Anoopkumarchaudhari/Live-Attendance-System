import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, Platform, StyleSheet, Text, View } from 'react-native';
import * as IntentLauncher from 'expo-intent-launcher';
import { useRouter } from 'expo-router';
import { messageOf } from '../src/api/errors';
import { useApiData } from '../src/api/useApiData';
import {
  askForBackgroundLocation,
  askForNotifications,
  autoStatus,
  turnAutoOff,
  turnAutoOn,
  type AutoStatus,
} from '../src/auto/setup';
import { punchMode, type MyRules } from '../src/punch/today';
import { useUser } from '../src/session/SessionContext';
import { Banner, Body, Button, Card, Loading, Screen, Title } from '../src/ui/components';
import { colors, space } from '../src/ui/theme';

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
  const router = useRouter();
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
    const result = await askForBackgroundLocation();
    setLocationBlocked(result === 'blocked');
    await refreshStatus();
    setBusy(false);
  }

  async function allowNotifications() {
    setBusy(true);
    const granted = await askForNotifications();
    if (!granted) {
      setNote({ tone: 'info', text: 'Notifications are off. You can turn them on later in the phone settings for Vision.' });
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
          ? { tone: 'success', text: 'Automatic check-in is on. When you arrive at work, Vision checks you in and tells you.' }
          : { tone: 'error', text: 'Allow location "all the time" first (step 1).' },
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
    setNote({ tone: 'info', text: 'Automatic check-in is off. Check in with the button on Today.' });
    await refreshStatus();
    setBusy(false);
  }

  return (
    <Screen>
      <Button label="‹ Back" variant="secondary" onPress={() => router.back()} />
      <Title>Automatic check-in</Title>
      <Body>
        When you arrive at work on a working day, Vision checks you in by itself, even with the
        app closed, and tells you with a notification. You still check out yourself.
      </Body>
      <Body muted>
        Vision looks at your location only when you arrive near the office. It does not track
        where you go.
      </Body>

      {rules.error && !rules.data ? <Banner tone="error">{messageOf(rules.error)}</Banner> : null}
      {rules.data && !allowed ? (
        <Banner tone="info">
          {rules.data.wifiPunch
            ? 'Your company records your attendance another way, so automatic check-in is not available.'
            : 'Your company has not turned on automatic check-in. Only your employer can turn it on.'}
        </Banner>
      ) : null}

      {allowed ? (
        <>
          <Step
            n={1}
            title='Location: "Allow all the time"'
            done={status.backgroundLocation}
            text={
              Platform.OS === 'android'
                ? 'Tap the button. On the page that opens, tap Location, then choose "Allow all the time".'
                : 'Tap the button, then choose "Change to Always Allow".'
            }
          >
            {locationBlocked ? (
              <Button label="Open settings" onPress={() => void Linking.openSettings()} />
            ) : (
              <Button label="Allow location" busy={busy} onPress={() => void allowLocation()} />
            )}
          </Step>

          <Step
            n={2}
            title="Notifications"
            done={status.notifications}
            text='So Vision can tell you "Checked in at 9:02" and remind you to check out.'
          >
            <Button label="Allow notifications" variant="secondary" busy={busy} onPress={() => void allowNotifications()} />
          </Step>

          {Platform.OS === 'android' ? <BatteryStep /> : null}

          {note ? <Banner tone={note.tone}>{note.text}</Banner> : null}

          {status.on ? (
            <>
              <Banner tone="success">Automatic check-in is on for you on this phone.</Banner>
              <Button label="Turn off automatic check-in" variant="secondary" busy={busy} onPress={() => void switchOff()} />
            </>
          ) : (
            <Button
              label="Turn on automatic check-in"
              variant="checkin"
              tall
              busy={busy}
              disabled={!status.backgroundLocation}
              onPress={() => void switchOn()}
            />
          )}
        </>
      ) : null}
    </Screen>
  );
}

function Step({
  n,
  title,
  text,
  done,
  children,
}: {
  n: number;
  title: string;
  text: string;
  done: boolean;
  children?: React.ReactNode;
}) {
  return (
    <Card>
      <View style={styles.stepHead}>
        <Text style={[styles.badge, done && styles.badgeDone]}>{done ? '✓' : String(n)}</Text>
        <Text style={styles.stepTitle}>{title}</Text>
      </View>
      {done ? <Body muted>Done.</Body> : <Body>{text}</Body>}
      {done ? null : children}
    </Card>
  );
}

/**
 * The step the app cannot check. Each maker hides the switch somewhere else, so the
 * sentence names the maker's own words, and the button opens the nearest page Android
 * offers. Xiaomi's Autostart page has its own address, tried first.
 */
function BatteryStep() {
  const constants = Platform.constants as { Manufacturer?: string; Brand?: string };
  const maker = `${constants.Manufacturer ?? ''} ${constants.Brand ?? ''}`.toLowerCase();
  const xiaomi = /xiaomi|redmi|poco/.test(maker);
  const tip = xiaomi
    ? 'On Xiaomi, Redmi and POCO phones: turn on Autostart for Vision, and set Battery saver to "No restrictions".'
    : /vivo|iqoo/.test(maker)
      ? 'On Vivo phones: in Battery, allow Vision "High background power consumption", and turn on Auto-start.'
      : /oppo|realme|oneplus/.test(maker)
        ? 'On Oppo, Realme and OnePlus phones: in Battery, allow Vision to run in the background, and turn on Auto launch.'
        : /samsung/.test(maker)
          ? 'On Samsung phones: in Battery, set Vision to "Unrestricted", and make sure it is not in "Sleeping apps".'
          : 'In Battery settings, set Vision to "Unrestricted" or "Don\'t optimise".';

  async function openAutostart() {
    try {
      await IntentLauncher.startActivityAsync('android.intent.action.MAIN', {
        packageName: 'com.miui.securitycenter',
        className: 'com.miui.permcenter.autostart.AutoStartManagementActivity',
      });
    } catch {
      await Linking.openSettings();
    }
  }

  async function openBattery() {
    try {
      await IntentLauncher.startActivityAsync('android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS');
    } catch {
      await Linking.openSettings();
    }
  }

  return (
    <Card>
      <View style={styles.stepHead}>
        <Text style={styles.badge}>3</Text>
        <Text style={styles.stepTitle}>Battery</Text>
      </View>
      <Body>Some phones stop apps in the background to save battery, and then automatic check-in cannot run.</Body>
      <Body>{tip}</Body>
      {xiaomi ? <Button label="Open Autostart" variant="secondary" onPress={() => void openAutostart()} /> : null}
      <Button label="Open battery settings" variant="secondary" onPress={() => void openBattery()} />
      <Button label="Open Vision's settings" variant="secondary" onPress={() => void Linking.openSettings()} />
    </Card>
  );
}

const styles = StyleSheet.create({
  stepHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  badge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    textAlign: 'center',
    textAlignVertical: 'center',
    lineHeight: 28,
    fontWeight: '700',
    color: colors.onFill,
    backgroundColor: colors.brand,
    overflow: 'hidden',
  },
  badgeDone: { backgroundColor: colors.present },
  stepTitle: { fontSize: 18, fontWeight: '700', color: colors.ink, flexShrink: 1 },
});

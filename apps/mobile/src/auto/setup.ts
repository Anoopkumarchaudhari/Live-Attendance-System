import * as Location from 'expo-location';
import type { MyRules } from '../punch/today';
import { isAutoOn, saveAutoContext, setAutoOn } from './context';
import { askForNotifications, notificationsAllowed, remindLateReason } from './notify';
import { backgroundLocationAllowed, ensureRegistered, unregisterAll } from './registration';

/**
 * Turning automatic check-in (app closed) on and off, and keeping it in step with the
 * rules. The PERSON chooses it, on their own phone, after the company allows it: it asks
 * for "Allow all the time" location, which nobody should be given without asking.
 */

export interface AutoStatus {
  /** The person turned it on, on this phone. */
  on: boolean;
  /** "Allow all the time" is granted. Without it, nothing runs with the app closed. */
  backgroundLocation: boolean;
  notifications: boolean;
}

export async function autoStatus(userId: string): Promise<AutoStatus> {
  const [on, backgroundLocation, notifications] = await Promise.all([
    isAutoOn(userId),
    backgroundLocationAllowed(),
    notificationsAllowed(),
  ]);
  return { on, backgroundLocation, notifications };
}

export type AskResult = 'granted' | 'denied' | 'blocked';

/**
 * "Allow all the time". The ordinary location permission first: Android grants the
 * background one only on top of it. On Android 11 and later the system opens the
 * permission page and the person picks "Allow all the time" there.
 *
 * `explain` tells the person what the location is for and answers whether they agreed. It
 * comes before any system prompt, and saying no asks for nothing.
 */
export async function askForBackgroundLocation(explain: () => Promise<boolean>): Promise<AskResult> {
  try {
    if (await backgroundLocationAllowed()) return 'granted';
    if (!(await explain())) return 'denied';
    let foreground = await Location.getForegroundPermissionsAsync();
    if (!foreground.granted && foreground.canAskAgain) {
      foreground = await Location.requestForegroundPermissionsAsync();
    }
    if (!foreground.granted) return foreground.canAskAgain ? 'denied' : 'blocked';

    let background = await Location.getBackgroundPermissionsAsync();
    if (!background.granted && background.canAskAgain) {
      background = await Location.requestBackgroundPermissionsAsync();
    }
    if (background.granted) return 'granted';
    return background.canAskAgain ? 'denied' : 'blocked';
  } catch {
    return 'denied';
  }
}

export { askForNotifications };

/** On, for this person. Needs "Allow all the time"; notifications are asked but optional. */
export async function turnAutoOn(userId: string, rules: MyRules): Promise<boolean> {
  if (!(await backgroundLocationAllowed())) return false;
  await saveAutoContext(userId, rules);
  await setAutoOn(userId);
  await ensureRegistered(rules);
  return true;
}

export async function turnAutoOff(): Promise<void> {
  await setAutoOn(null);
  await unregisterAll();
  await remindLateReason(null);
}

/**
 * Called whenever the Today screen has fresh rules: keeps what the background reads up to
 * date, moves the geofence if the office area moved, and stops everything if the company
 * turned automatic check-in off.
 */
export async function syncAuto(userId: string, rules: MyRules): Promise<void> {
  try {
    await saveAutoContext(userId, rules);
    if (!(await isAutoOn(userId))) return;
    if (rules.wifiPunch) await ensureRegistered(rules);
    else await unregisterAll();
  } catch {
    // The next sync tries again; nothing on screen depends on this.
  }
}

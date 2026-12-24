import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import { LATE_REASON_ALERT_MINUTES } from '@liveattendance/shared';

/**
 * Notifications made ON THE PHONE (phase 5): "Checked in at 9:02" after an automatic
 * check-in, and "Forgot to check out?" at the moment the server's own reminder would come.
 * Local only: no push server, no Firebase. Leave decisions and other news from the owner
 * need push, which waits for a Firebase project (DEVELOPMENT.md, phase 5).
 *
 * Every function here swallows its errors. A notification that cannot be shown (the
 * person said no to notifications) must never stop the check-in it is about.
 */
const CHANNEL = 'attendance';
const REMINDER_ID = 'vision-checkout-reminder';

let prepared: Promise<void> | null = null;

/** Once per JS runtime: how notifications show while the app is open, and the channel. */
export function prepareNotifications(): Promise<void> {
  prepared ??= (async () => {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL, {
        name: 'Attendance',
        description: 'Automatic check-in and check-out reminders',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }
  })().catch(() => undefined);
  return prepared;
}

export async function notificationsAllowed(): Promise<boolean> {
  try {
    return (await Notifications.getPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

export async function askForNotifications(): Promise<boolean> {
  try {
    await prepareNotifications();
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) return true;
    if (!current.canAskAgain) return false;
    return (await Notifications.requestPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

export async function notifyNow(title: string, body: string): Promise<void> {
  try {
    await prepareNotifications();
    await Notifications.scheduleNotificationAsync({
      content: { title, body },
      trigger: Platform.OS === 'android' ? { channelId: CHANNEL } : null,
    });
  } catch {
    // Nothing to do: see the note at the top.
  }
}

/**
 * "Forgot to check out?" a full day plus the company's grace after the check-in, as the
 * server's reminder job does (closeOpenShifts.job.ts). Scheduled under one id, so doing it
 * again replaces it rather than adding a second. A grace of 0 is the company switching
 * the reminder off.
 */
export async function scheduleCheckoutReminder(
  firstIn: string,
  minFullDayMinutes: number,
  graceMinutes: number,
): Promise<void> {
  try {
    if (graceMinutes <= 0) return cancelCheckoutReminder();
    const at = new Date(new Date(firstIn).getTime() + (minFullDayMinutes + graceMinutes) * 60_000);
    if (at.getTime() <= Date.now()) return;
    await prepareNotifications();
    await Notifications.cancelScheduledNotificationAsync(REMINDER_ID).catch(() => undefined);
    await Notifications.scheduleNotificationAsync({
      identifier: REMINDER_ID,
      content: {
        title: 'Forgot to check out?',
        body: 'You are still checked in. Open Vision to check out, or tell your manager what time you left.',
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: at,
        ...(Platform.OS === 'android' ? { channelId: CHANNEL } : {}),
      },
    });
  } catch {
    // See the note at the top.
  }
}

/** Hours after the app was last seen with an unsent punch. Two, in case one is swiped away. */
const UNSENT_HOURS = [2, 12] as const;
const unsentId = (hours: number) => `vision-unsent-${hours}`;

/**
 * "A punch is not sent yet", for a phone whose maker stops Vision in the background: the
 * phone's own alarm shows it with the app closed, well before the punch is too old to
 * send. Set again (same ids) whenever the app is opened with one waiting; gone once sent.
 */
export async function remindUnsent(waiting: boolean): Promise<void> {
  try {
    await Promise.all(UNSENT_HOURS.map((h) => Notifications.cancelScheduledNotificationAsync(unsentId(h))));
    if (!waiting) return;
    await prepareNotifications();
    for (const hours of UNSENT_HOURS) {
      await Notifications.scheduleNotificationAsync({
        identifier: unsentId(hours),
        content: { title: 'A punch is not sent yet', body: 'Open Vision while you have internet to record it.' },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: new Date(Date.now() + hours * 3_600_000),
          ...(Platform.OS === 'android' ? { channelId: CHANNEL } : {}),
        },
      });
    }
  } catch {
    // See the note at the top.
  }
}

const lateId = (minutes: number) => `vision-late-reason-${minutes}`;
let lateChain: Promise<void> = Promise.resolve();

/**
 * "Why were you late?", twice after a late check-in at `firstIn`, by the phone's own alarm
 * with the app closed or not. null: written, or not asked for, so none. Same ids each time,
 * and one call after another, so doing it again never adds a third.
 */
export function remindLateReason(firstIn: string | null): Promise<void> {
  lateChain = lateChain
    .then(async () => {
      await Promise.all(LATE_REASON_ALERT_MINUTES.map((m) => Notifications.cancelScheduledNotificationAsync(lateId(m))));
      if (!firstIn) return;
      await prepareNotifications();
      for (const minutes of LATE_REASON_ALERT_MINUTES) {
        const at = new Date(new Date(firstIn).getTime() + minutes * 60_000);
        if (at.getTime() <= Date.now()) continue;
        await Notifications.scheduleNotificationAsync({
          identifier: lateId(minutes),
          content: { title: 'Why were you late?', body: 'Your check-in is saved. Open Vision and write the reason.' },
          trigger: {
            type: Notifications.SchedulableTriggerInputTypes.DATE,
            date: at,
            ...(Platform.OS === 'android' ? { channelId: CHANNEL } : {}),
          },
        });
      }
    })
    // See the note at the top.
    .catch(() => undefined);
  return lateChain;
}

export async function cancelCheckoutReminder(): Promise<void> {
  try {
    await Notifications.cancelScheduledNotificationAsync(REMINDER_ID);
  } catch {
    // See the note at the top.
  }
}

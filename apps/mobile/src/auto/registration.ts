import * as BackgroundTask from 'expo-background-task';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import type { MyRules } from '../punch/today';
import { cancelCheckoutReminder, remindUnsent } from './notify';

/**
 * The ways Vision wakes up with the app closed (phase 5):
 *
 *   OFFICE_GEOFENCE_TASK  Android's geofence (iPhone's region monitoring) around the office
 *                         area. Arriving inside it wakes the app, usually within a minute
 *                         or two. The phone does the watching, cheaply, and no location is
 *                         collected while the person is anywhere else.
 *   PERIODIC_TASK         every 15 minutes or more, when the system allows (Android
 *                         WorkManager). The backstop: sends queued punches, checks in on
 *                         office Wi-Fi when there is no area drawn or the geofence was
 *                         missed, and puts the geofence back after a restart (Android
 *                         forgets geofences when the phone reboots).
 *
 *   QUEUE_TASK            for everyone, automatic check-in or not, and only while a punch is
 *                         waiting on the phone: sends it when there is signal, so it does not
 *                         wait for the app to be opened again. No location.
 *
 * The first two run the same code (attempt.ts); the tasks themselves are defined in tasks.ts, which
 * the app's entry file loads before anything else.
 */
export const OFFICE_GEOFENCE_TASK = 'vision-office-geofence';
export const PERIODIC_TASK = 'vision-periodic-check';
export const QUEUE_TASK = 'vision-punch-queue';

/**
 * Android's geofences are unreliable below about 100 m: the phone's own fix wanders that
 * much indoors. So the wake-up circle can be larger than the office area, and attempt.ts
 * checks the real area before it checks anyone in.
 */
const MIN_GEOFENCE_RADIUS_M = 100;

export async function backgroundLocationAllowed(): Promise<boolean> {
  try {
    return (await Location.getBackgroundPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

/**
 * The region this JS process last registered. The Today screen syncs on every return to
 * the front; restarting an unchanged geofence each time is wasted work. A new process
 * (the periodic task after a reboot, when Android has forgotten the geofence) starts with
 * nothing here, so it registers again.
 */
let registeredRegion: string | null = null;

/**
 * Makes the registrations match the rules: the geofence on the person's own office area
 * (a group may have its own), or none when no area is drawn; the periodic check always.
 * Safe to call again and again: starting geofencing again replaces the regions.
 */
export async function ensureRegistered(rules: MyRules): Promise<void> {
  if (!(await backgroundLocationAllowed())) return;

  const { lat, lng, radiusM } = rules.geofence;
  const geofencing = await Location.hasStartedGeofencingAsync(OFFICE_GEOFENCE_TASK).catch(() => false);
  if (lat !== null && lng !== null) {
    const region = `${lat},${lng},${Math.max(radiusM, MIN_GEOFENCE_RADIUS_M)}`;
    if (!(geofencing && registeredRegion === region)) {
      await startGeofence(lat, lng, radiusM);
      registeredRegion = region;
    }
  } else if (geofencing) {
    await Location.stopGeofencingAsync(OFFICE_GEOFENCE_TASK);
    registeredRegion = null;
  }

  if (!(await TaskManager.isTaskRegisteredAsync(PERIODIC_TASK))) {
    await BackgroundTask.registerTaskAsync(PERIODIC_TASK, { minimumInterval: 15 });
  }
}

let queueTask: Promise<void> = Promise.resolve();

/** QUEUE_TASK and its reminders on while a punch is waiting, off when none is. One at a time. */
export function keepQueueTask(waiting: boolean): Promise<void> {
  queueTask = queueTask
    .then(async () => {
      await remindUnsent(waiting);
      if ((await TaskManager.isTaskRegisteredAsync(QUEUE_TASK)) === waiting) return;
      if (waiting) await BackgroundTask.registerTaskAsync(QUEUE_TASK, { minimumInterval: 15 });
      else await BackgroundTask.unregisterTaskAsync(QUEUE_TASK);
    })
    // The open app still sends the queue; nothing on screen depends on this.
    .catch(() => undefined);
  return queueTask;
}

function startGeofence(lat: number, lng: number, radiusM: number): Promise<void> {
  return Location.startGeofencingAsync(OFFICE_GEOFENCE_TASK, [
    {
      identifier: 'office',
      latitude: lat,
      longitude: lng,
      radius: Math.max(radiusM, MIN_GEOFENCE_RADIUS_M),
      notifyOnEnter: true,
      notifyOnExit: false,
    },
  ]);
}

/** Everything off: turning automatic check-in off, or signing out. */
export async function unregisterAll(): Promise<void> {
  registeredRegion = null;
  if (await Location.hasStartedGeofencingAsync(OFFICE_GEOFENCE_TASK).catch(() => false)) {
    await Location.stopGeofencingAsync(OFFICE_GEOFENCE_TASK).catch(() => undefined);
  }
  if (await TaskManager.isTaskRegisteredAsync(PERIODIC_TASK).catch(() => false)) {
    await BackgroundTask.unregisterTaskAsync(PERIODIC_TASK).catch(() => undefined);
  }
  await cancelCheckoutReminder();
}

import * as BackgroundTask from 'expo-background-task';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import type { MyRules } from '../punch/today';
import { cancelCheckoutReminder } from './notify';

/**
 * The two ways Vision wakes up with the app closed (phase 5):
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
 * Both run the same code (attempt.ts); the tasks themselves are defined in tasks.ts, which
 * the app's entry file loads before anything else.
 */
export const OFFICE_GEOFENCE_TASK = 'vision-office-geofence';
export const PERIODIC_TASK = 'vision-periodic-check';

/**
 * Android's geofences are unreliable below about 100 m: the phone's own fix wanders that
 * much indoors. A larger wake-up circle costs nothing, because the server still judges the
 * punch by the real area: a wake-up a little early only means a check that refuses.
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

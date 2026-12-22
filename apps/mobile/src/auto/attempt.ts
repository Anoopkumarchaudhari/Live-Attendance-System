import * as Location from 'expo-location';
import * as SecureStore from 'expo-secure-store';
import type { Coordinates } from '@liveattendance/shared';
import { api, session } from '../api/client';
import { ApiError, isUnreachable } from '../api/errors';
import type { Notices } from '../notices/types';
import { enqueue, flush, outbox, queueOf } from '../punch/outbox';
import { newPunch, sendPunch } from '../punch/punch';
import { punchMode, todayState, type AttendanceResponse, type MyRules } from '../punch/today';
import { storage } from '../session/storage';
import { formatTime, localDateOf } from '../ui/format';
import { currentWifi } from '../wifi/currentWifi';
import { TRIED_KEY, isAutoOn, loadAutoContext, saveAutoContext, triedKeyFor } from './context';
import { notifyNow, scheduleCheckoutReminder } from './notify';
import { ensureRegistered } from './registration';
import { autoCheckInAllowed } from './window';

/**
 * THE CHECK-IN MADE WITH THE APP CLOSED (phase 5). Woken by the office geofence or by the
 * periodic check (registration.ts), with no screen and nobody to ask.
 *
 * It does what the in-app automatic check-in does, with the same rules, and one more
 * duty: saying what happened in a notification, because nobody is looking at the app.
 *
 *   - Only for the person who turned it on, on this phone, still signed in.
 *   - Only when the company allows it (Office Wi-Fi rule), on phone punches, on a working
 *     day inside the arrival window (window.ts), not on a holiday, with nothing today yet.
 *   - Once a day, shared with the in-app one (TRIED_KEY).
 *   - The periodic check only tries with a reason to think they are at work: on one of
 *     the office's Wi-Fi names, or inside the area by GPS. A geofence entry is the reason.
 *   - The server judges it as any punch. A late check-in needs a reason, which only the
 *     person can give: they get a notification asking them to open the app.
 *
 * Never throws: a background task that throws is retried by nobody and logged nowhere.
 */
export type Trigger = 'geofence' | 'periodic';

const POSITION_TIMEOUT_MS = 15_000;

export async function backgroundCheck(trigger: Trigger, now = new Date()): Promise<void> {
  try {
    await run(trigger, now);
  } catch {
    // See above: nothing useful to do with it here.
  }
}

async function run(trigger: Trigger, now: Date): Promise<void> {
  const context = await loadAutoContext();
  const user = await storage.getUser();
  if (!context || !user || user.id !== context.userId) return;
  if (!(await isAutoOn(user.id))) return;
  if (!(await storage.getRefreshToken())) return;

  // A fresh JS runtime has no device token in memory: the app's session does this at launch.
  session.setDeviceToken(await storage.getDeviceToken());

  // Whatever is queued from an offline day goes first, in order, as the app would send it.
  await flush(user.id);

  let rules: MyRules = context.rules;
  try {
    rules = await api<MyRules>('/me/rules');
    await saveAutoContext(user.id, rules);
  } catch (err) {
    if (!isUnreachable(err)) return;
  }
  if (trigger === 'periodic') await ensureRegistered(rules).catch(() => undefined);

  if (!rules.wifiPunch || punchMode(rules) !== 'phone') return;
  if (!autoCheckInAllowed(rules, now, rules.timezone)) return;

  let attendance: AttendanceResponse;
  try {
    attendance = await api<AttendanceResponse>('/me/attendance');
  } catch {
    // Without the day there is no knowing whether they already checked in: wait for the
    // next wake-up rather than guess.
    return;
  }

  const key = triedKeyFor(user.id, attendance.today);
  if ((await SecureStore.getItemAsync(TRIED_KEY)) === key) return;

  const notices = await api<Notices>('/me/notices').catch(() => null);
  if (notices?.holidays.some((holiday) => holiday.daysAway === 0)) return;

  const { pending, held } = queueOf(outbox.getSnapshot().entries, user.id);
  const queued = [...pending, ...held].map((entry) => ({
    direction: entry.direction,
    punchedAt: entry.punchedAt,
    workDate: localDateOf(entry.punchedAt, rules.timezone),
  }));
  if (todayState(attendance, queued).kind !== 'not_started') return;

  const wifi = await currentWifi();
  const coords = await backgroundPosition();
  if (!coords) return;

  if (trigger === 'periodic') {
    const onOfficeName = wifi !== null && (rules.officeWifiNames ?? []).includes(wifi.ssid);
    if (!onOfficeName && !insideArea(coords, rules)) return;
  }

  // Marked before sending, as the in-app one does: whatever happens, not again today...
  await SecureStore.setItemAsync(TRIED_KEY, key);
  const punch = newPunch('in', coords, wifi);
  const at = formatTime(punch.punchedAt, rules.timezone);

  try {
    const result = await sendPunch(punch);
    await notifyNow(
      'Checked in',
      result.wifi
        ? `Checked in automatically at ${at}, on the office Wi-Fi (${result.wifi.network}).`
        : `Checked in automatically at ${at}.`,
    );
    await scheduleCheckoutReminder(
      punch.punchedAt,
      rules.minFullDayMinutes,
      rules.checkoutReminderMinutes ?? 0,
    );
  } catch (err) {
    if (isUnreachable(err)) {
      await enqueue(punch, user.id);
      await notifyNow(
        'Checked in',
        `Checked in automatically at ${at}. Saved on your phone; it is sent by itself when you have signal.`,
      );
      return;
    }
    if (err instanceof ApiError && err.code === 'LATE_REASON_REQUIRED') {
      await notifyNow(
        'Check in with a reason',
        'You arrived after the half-day time, so checking in needs a reason. Open Vision to check in.',
      );
      return;
    }
    if (err instanceof ApiError && (err.code === 'LOW_GPS_ACCURACY' || err.code === 'OUTSIDE_GEOFENCE')) {
      // ...except this: the server needed a better position than the phone had. A later
      // wake-up, further inside, may do better, so the day is not used up.
      await SecureStore.deleteItemAsync(TRIED_KEY);
    }
  }
}

/** A position without showing anything: a recent fix, or a rough new one. */
async function backgroundPosition(): Promise<Coordinates | null> {
  try {
    if (!(await Location.getBackgroundPermissionsAsync()).granted) return null;
    const fix =
      (await Location.getLastKnownPositionAsync({ maxAge: 5 * 60_000 })) ??
      (await Promise.race([
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), POSITION_TIMEOUT_MS)),
      ]));
    if (!fix) return null;
    return {
      lat: fix.coords.latitude,
      lng: fix.coords.longitude,
      accuracy: Math.min(fix.coords.accuracy ?? 100_000, 100_000),
    };
  } catch {
    return null;
  }
}

/**
 * Inside the area by GPS, by the server's own test (geo.service.ts): within the radius,
 * with a fix no worse than the radius plus 25 m. Only to decide whether to try.
 */
export function insideArea(coords: Coordinates, rules: Pick<MyRules, 'geofence'>): boolean {
  const { lat, lng, radiusM } = rules.geofence;
  if (lat === null || lng === null) return false;
  if (coords.accuracy > radiusM + 25) return false;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat - coords.lat);
  const dLng = toRad(lng - coords.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(coords.lat)) * Math.cos(toRad(lat)) * Math.sin(dLng / 2) ** 2;
  const distance = 2 * 6_371_008.8 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  return distance <= radiusM;
}

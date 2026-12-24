import * as Location from 'expo-location';
import type { Coordinates } from '@liveattendance/shared';

/**
 * A position for a punch, or the reason there isn't one, in words the person can act on.
 *
 * `blocked` is the case that matters most: once someone taps "Don't allow" twice,
 * Android stops asking, and the only way back is the app's settings page. The screen
 * shows an "Open settings" button for it, so a refusal is never a dead end.
 */
export type PositionResult =
  | { ok: true; coords: Coordinates }
  | { ok: false; reason: 'denied' | 'blocked' | 'services_off' | 'timeout' | 'failed'; message: string };

/** A fix this recent is as good as a new one, and it's instant. */
const FRESH_MS = 30_000;
const FIX_TIMEOUT_MS = 20_000;
/** For a quick punch: any fix from the last ten minutes, or a rough one within 8 s. */
const QUICK_MAX_AGE_MS = 10 * 60_000;
const QUICK_TIMEOUT_MS = 8_000;

/**
 * `quick`: when the place will not be decided by GPS (office Wi-Fi the server may trust,
 * or a check-out the owner lets off the area), speed beats precision. The position is
 * still sent and recorded. If the server does need GPS after all, it refuses a weak fix
 * with LOW_GPS_ACCURACY and the caller asks again without `quick`.
 *
 * `ask: false`: never show the permission prompt. For the automatic check-in, which must
 * not pop a dialog at someone who only opened the app.
 */
export async function positionForPunch(
  opts: { quick?: boolean; ask?: boolean } = {},
): Promise<PositionResult> {
  try {
    return await readPosition(opts);
  } catch {
    // The phone's location service itself failed. An answer like the others, never a throw:
    // a tap must always end in something the person can read.
    return {
      ok: false,
      reason: 'failed',
      message: "Your phone could not give its location. Turn Location off and on, then try again.",
    };
  }
}

async function readPosition(opts: { quick?: boolean; ask?: boolean }): Promise<PositionResult> {
  const { quick = false, ask = true } = opts;
  let permission = await Location.getForegroundPermissionsAsync();
  if (!permission.granted && permission.canAskAgain && ask) {
    permission = await Location.requestForegroundPermissionsAsync();
  }
  if (!permission.granted) {
    return permission.canAskAgain
      ? {
          ok: false,
          reason: 'denied',
          message: 'Vision needs your location to check you in. Tap the button again and choose Allow.',
        }
      : {
          ok: false,
          reason: 'blocked',
          message:
            'Location is switched off for Vision. Open settings, tap Permissions → Location, and choose "Allow only while using the app".',
        };
  }

  if (!(await Location.hasServicesEnabledAsync())) {
    return {
      ok: false,
      reason: 'services_off',
      message: "Your phone's location (GPS) is off. Turn on Location from the quick settings, then try again.",
    };
  }

  const recent = quick
    ? await Location.getLastKnownPositionAsync({ maxAge: QUICK_MAX_AGE_MS })
    : await Location.getLastKnownPositionAsync({ maxAge: FRESH_MS, requiredAccuracy: 100 });
  const fix =
    recent ??
    (await Promise.race([
      Location.getCurrentPositionAsync({
        accuracy: quick ? Location.Accuracy.Balanced : Location.Accuracy.High,
      }),
      new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), quick ? QUICK_TIMEOUT_MS : FIX_TIMEOUT_MS),
      ),
    ]));
  if (!fix) {
    return {
      ok: false,
      reason: 'timeout',
      message: 'Could not get your location in time. Step near a window or outside, then try again.',
    };
  }

  return {
    ok: true,
    coords: {
      lat: fix.coords.latitude,
      lng: fix.coords.longitude,
      // A phone that reports no accuracy gets the worst one, so the server answers with
      // its readable "GPS signal too weak" rather than trusting an unknown fix.
      accuracy: Math.min(fix.coords.accuracy ?? 100_000, 100_000),
    },
  };
}

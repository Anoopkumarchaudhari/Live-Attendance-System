/**
 * Geofencing (§6.3). Pure functions — no I/O, no clock.
 */

/**
 * IUGG mean Earth radius. The spherical model is accurate to a few tenths of a
 * percent, which at geofence scale (10–500 m) is under a metre — far below the 5–20 m
 * a phone's GPS actually delivers. A geodesic model would be false precision here.
 */
const EARTH_RADIUS_M = 6_371_008.8;

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;

export interface LatLng {
  lat: number;
  lng: number;
}

/** Great-circle distance in metres. */
export function haversineMeters(a: LatLng, b: LatLng): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;

  // atan2 rather than asin: numerically stable for antipodal points, where asin's
  // argument can exceed 1 through rounding and return NaN.
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export interface GeofenceRules {
  lat: number | null;
  lng: number | null;
  radiusM: number;
  strict: boolean;
}

export interface Coordinates extends LatLng {
  /** Metres, from the browser Geolocation API. */
  accuracy: number;
}

export type GeofenceVerdict =
  | { ok: true; flagged: boolean; distance: number | null; accuracy: number; radius: number }
  | {
      ok: false;
      code: 'LOW_GPS_ACCURACY' | 'OUTSIDE_GEOFENCE';
      distance: number | null;
      accuracy: number;
      radius: number;
    };

/**
 * Tolerance above the radius before a reading is rejected as too imprecise (§6.3).
 * A fix accurate to ±80 m cannot say anything useful about a 50 m fence.
 */
export const GPS_ACCURACY_TOLERANCE_M = 25;

/**
 * ALWAYS RETURNS THE MEASURED DISTANCE, on every path.
 *
 * "You are 34 m away, you need to be within 50 m" is actionable — the person walks
 * closer. "Location verification failed" is not, and generates a support ticket
 * instead of a punch.
 */
export function verifyPunch(coords: Coordinates, rules: GeofenceRules): GeofenceVerdict {
  // No fence configured yet. A company that has not drawn one on the map should not
  // have its staff locked out; the owner sets it in Phase 8's rules screen.
  if (rules.lat === null || rules.lng === null) {
    return { ok: true, flagged: false, distance: null, accuracy: coords.accuracy, radius: rules.radiusM };
  }

  const distance = haversineMeters(coords, { lat: rules.lat, lng: rules.lng });

  if (coords.accuracy > rules.radiusM + GPS_ACCURACY_TOLERANCE_M) {
    // Checked before the fence test: with a reading this vague, "inside" and
    // "outside" are both unsupported claims, and flagging someone on one would be
    // an accusation the data cannot back.
    return {
      ok: false,
      code: 'LOW_GPS_ACCURACY',
      distance,
      accuracy: coords.accuracy,
      radius: rules.radiusM,
    };
  }

  if (distance > rules.radiusM) {
    // Default is flag-and-allow, not rejection (geofence_strict defaults to false).
    // Phone GPS lands within 5–20 m, the same order as a 50 m fence, so hard
    // rejection turns ordinary measurement error into someone unable to start work.
    return rules.strict
      ? {
          ok: false,
          code: 'OUTSIDE_GEOFENCE',
          distance,
          accuracy: coords.accuracy,
          radius: rules.radiusM,
        }
      : { ok: true, flagged: true, distance, accuracy: coords.accuracy, radius: rules.radiusM };
  }

  return { ok: true, flagged: false, distance, accuracy: coords.accuracy, radius: rules.radiusM };
}

/** The message the client shows. Says what to do next, per the error conventions. */
export function geofenceMessage(verdict: GeofenceVerdict): string {
  if (verdict.ok) return '';
  if (verdict.code === 'LOW_GPS_ACCURACY') {
    return (
      `Your location is only accurate to about ${Math.round(verdict.accuracy)} m, which is ` +
      `too imprecise for a ${verdict.radius} m area. Move into the open, wait a few ` +
      `seconds for the signal to settle, and try again.`
    );
  }
  return (
    `You are about ${Math.round(verdict.distance ?? 0)} m away. You need to be within ` +
    `${verdict.radius} m of the office to record attendance.`
  );
}

import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking } from 'react-native';
import * as Location from 'expo-location';
import { useFocusEffect } from 'expo-router';

export interface Fix {
  lat: number;
  lng: number;
  accuracy: number;
}

/** Why there is no position to show: not allowed yet, or location is off on the phone. */
export type FixProblem = 'denied' | 'off' | null;

/**
 * Where the phone is, for the Live screen's "Where you are" card, as the website's
 * watchPosition does it. ONLY WHILE IT IS LOOKED AT: the watch starts when Live is on
 * screen with the app in front, and stops the moment either changes, so it costs no
 * battery the rest of the day. It never asks for permission by itself: `allow` does,
 * from a button the person presses.
 */
export function useLiveFix(active: boolean) {
  const [fix, setFix] = useState<Fix | null>(null);
  const [problem, setProblem] = useState<FixProblem>(null);
  const [attempt, setAttempt] = useState(0);
  const [inFront, setInFront] = useState(AppState.currentState === 'active');

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => setInFront(next === 'active'));
    return () => subscription.remove();
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!active || !inFront) return;
      let alive = true;
      let watch: Location.LocationSubscription | null = null;
      let state: FixProblem | undefined;

      /** Denied, off, or fine: read again every few seconds, since Android tells nothing. */
      const read = async (): Promise<FixProblem> => {
        if (!(await Location.getForegroundPermissionsAsync()).granted) return 'denied';
        return (await Location.hasServicesEnabledAsync()) ? null : 'off';
      };

      void (async () => {
        state = await read();
        if (!alive) return;
        setProblem(state);
        if (state) {
          setFix(null);
          return;
        }
        const last = await Location.getLastKnownPositionAsync({ maxAge: 60_000 });
        if (last && alive) setFix(fixOf(last));
        const started = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.High, timeInterval: 5_000, distanceInterval: 3 },
          (position) => {
            if (alive) setFix(fixOf(position));
          },
        );
        if (alive) watch = started;
        else started.remove();
      })().catch(() => {
        if (alive) setProblem('off');
      });

      /*
       * Location switched off (or the permission taken away) with Live open: the watch
       * just goes quiet, and the last distance would stay on screen as if current.
       * Android sends no event for the switch, so it is read the moment the quick
       * settings panel closes (AppState 'focus', Android only) and every second as a
       * fallback. Any change starts over: no position when off, a fresh watch when on.
       */
      const check = () => {
        void read()
          .then((next) => {
            if (alive && state !== undefined && next !== state) setAttempt((n) => n + 1);
          })
          .catch(() => {});
      };
      const poll = setInterval(check, 1_000);
      const panel = AppState.addEventListener('focus', check);

      return () => {
        alive = false;
        clearInterval(poll);
        panel.remove();
        watch?.remove();
      };
    }, [active, inFront, attempt]),
  );

  const allow = useCallback(async () => {
    const result = await Location.requestForegroundPermissionsAsync();
    if (result.granted) setAttempt((n) => n + 1);
    else if (!result.canAskAgain) await Linking.openSettings();
  }, []);

  return { fix, problem, allow };
}

function fixOf(position: Location.LocationObject): Fix {
  return {
    lat: position.coords.latitude,
    lng: position.coords.longitude,
    accuracy: Math.min(position.coords.accuracy ?? 100_000, 100_000),
  };
}

/** Metres between two points, by the server's own formula (geo.service.ts). */
export function distanceMetres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_008.8 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

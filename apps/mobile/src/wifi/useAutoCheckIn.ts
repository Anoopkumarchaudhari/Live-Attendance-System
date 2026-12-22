import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type { WifiEvidence } from '@liveattendance/shared';
import { currentWifi, onNetworkChange } from './currentWifi';
import { TRIED_KEY, triedKeyFor } from '../auto/context';

/**
 * CHECK IN BY ITSELF ON OFFICE WI-FI (phase 4): opening the app, coming back to it, or
 * joining the Wi-Fi while it is open, on one of the office's Wi-Fi names, with no check-in
 * today, checks the person in. No tap.
 *
 * ONCE A DAY, and the record of it is kept on the phone, so it never fires twice: not
 * after a check-out (`enabled` is false then), not after a refusal (the person decides
 * what to do), not on every reopening. The server still enforces one arrival a day by
 * derivation; this is about not surprising anyone.
 *
 * THE APP ONLY TAPS FOR THEM. Whether the Wi-Fi is really the office's is the server's
 * decision, from routers it trusts; a name match here only decides to try.
 *
 * Only while the app is open (phase 5 does it with the app closed).
 */
export function useAutoCheckIn({
  enabled,
  names,
  userId,
  today,
  run,
}: {
  /** Everything else allows it: Wi-Fi on in the rules, phone punches, nothing today yet. */
  enabled: boolean;
  names: readonly string[];
  userId: string;
  /** The company's date, from the server. */
  today: string | null;
  run: (wifi: WifiEvidence) => void;
}) {
  // The latest values for the listeners below, which are set up once per enable.
  const key = triedKeyFor(userId, today ?? '');
  const latest = useRef({ names, run, key });
  latest.current = { names, run, key };
  const checking = useRef(false);

  useEffect(() => {
    if (!enabled || !today || names.length === 0) return;

    async function check() {
      if (checking.current || AppState.currentState !== 'active') return;
      checking.current = true;
      try {
        const { key } = latest.current;
        if ((await SecureStore.getItemAsync(TRIED_KEY)) === key) return;
        const wifi = await currentWifi();
        if (!wifi || !latest.current.names.includes(wifi.ssid)) return;
        // Marked BEFORE the punch: whatever happens next, it is not tried again today.
        await SecureStore.setItemAsync(TRIED_KEY, key);
        latest.current.run(wifi);
      } catch {
        // Nothing to do: the CHECK IN button is right there.
      } finally {
        checking.current = false;
      }
    }

    void check();
    const offNetwork = onNetworkChange((wifi) => {
      if (wifi) void check();
    });
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') void check();
    });
    return () => {
      offNetwork();
      appState.remove();
    };
  }, [enabled, today, names.join('\n')]);
}

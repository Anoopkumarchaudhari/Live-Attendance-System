import NetInfo, { NetInfoStateType, type NetInfoState } from '@react-native-community/netinfo';
import { Bssid, Ssid, type WifiEvidence } from '@liveattendance/shared';

/**
 * The Wi-Fi network the phone is joined to, as evidence for a punch (migration 0046), or
 * null. The server decides whether it is the office's; this only reads it.
 *
 * ANDROID tells an app the network name and the router's address (BSSID) only while it
 * holds the location permission and location is switched on. Without them it answers
 * "<unknown ssid>" and 02:00:00:00:00:00, which are dropped here. The location
 * permission is the one a punch already asks for, so nothing new is asked.
 *
 * IPHONE needs the "Access Wi-Fi Information" entitlement, which needs a paid Apple
 * developer account, so `shouldFetchWiFiSSID` is left off for now (NetInfo warns that
 * turning it on without the entitlement leaks memory). On an iPhone this returns null
 * and the punch is judged by GPS, as it is on the website.
 */
export function wifiOf(state: NetInfoState): WifiEvidence | null {
  if (state.type !== NetInfoStateType.wifi || !state.isConnected) return null;
  const details = state.details as { ssid?: string | null; bssid?: string | null } | null;
  const rawSsid = details?.ssid ?? '';
  // Some Android versions wrap the name in quotes.
  const name = rawSsid.replace(/^"(.*)"$/, '$1');
  if (!name || name === '<unknown ssid>') return null;

  const ssid = Ssid.safeParse(name);
  const bssid = Bssid.safeParse(details?.bssid ?? '');
  return ssid.success && bssid.success ? { ssid: ssid.data, bssid: bssid.data } : null;
}

/** The network right now. Never throws: no Wi-Fi reading means a GPS punch. */
export async function currentWifi(): Promise<WifiEvidence | null> {
  try {
    return wifiOf(await NetInfo.fetch('wifi'));
  } catch {
    return null;
  }
}

/** Calls back whenever the phone joins or leaves a network while the app is open. */
export function onNetworkChange(listener: (wifi: WifiEvidence | null) => void): () => void {
  return NetInfo.addEventListener((state) => listener(wifiOf(state)));
}

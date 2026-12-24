import * as SecureStore from 'expo-secure-store';
import { SessionUser } from '@liveattendance/shared';
import { answers } from '../api/answers';

/**
 * What the app keeps on the phone between launches. All of it is in the Android
 * Keystore / iOS Keychain through expo-secure-store, never in plain storage.
 *
 *   refresh token: the session. Removed on sign-out.
 *   device token:  which phone this is (migration 0032). KEPT on sign-out on purpose,
 *                  exactly as the website's device cookie is: the case it exists for is
 *                  one phone signing in as several people, one after another.
 *   user:          the last known account, so the app can open without a signal and
 *                  still say whose phone this is. Not a secret, but small, and keeping
 *                  it beside the token means one is never left behind without the other.
 */
const KEYS = {
  refresh: 'vision.refreshToken',
  device: 'vision.deviceToken',
  user: 'vision.user',
} as const;

export const storage = {
  getRefreshToken: () => SecureStore.getItemAsync(KEYS.refresh),
  setRefreshToken: (token: string) => SecureStore.setItemAsync(KEYS.refresh, token),

  getDeviceToken: () => SecureStore.getItemAsync(KEYS.device),
  setDeviceToken: (token: string) => SecureStore.setItemAsync(KEYS.device, token),

  async getUser(): Promise<SessionUser | null> {
    const raw = await SecureStore.getItemAsync(KEYS.user);
    if (!raw) return null;
    // Parsed, not cast: a value written by an older version of the app must not
    // become a half-shaped user.
    try {
      const parsed = SessionUser.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  },
  setUser: (user: SessionUser) => SecureStore.setItemAsync(KEYS.user, JSON.stringify(user)),

  /** Sign-out. The device token stays — see above. */
  async clearSession(): Promise<void> {
    await Promise.all([
      SecureStore.deleteItemAsync(KEYS.refresh),
      SecureStore.deleteItemAsync(KEYS.user),
      answers.forget(),
    ]);
  },
};

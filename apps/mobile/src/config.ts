import Constants from 'expo-constants';

/**
 * Where the app's servers are, read from app.config.ts's `extra`, which is fixed into
 * the build. Trailing slashes are trimmed so `${API_URL}/auth/...` never doubles one.
 */
const extra = (Constants.expoConfig?.extra ?? {}) as { apiUrl?: string; webUrl?: string };

export const API_URL = (extra.apiUrl ?? 'https://vision303.duckdns.org/api').replace(/\/+$/, '');
export const WEB_URL = (extra.webUrl ?? 'https://vision303.duckdns.org').replace(/\/+$/, '');
export const PRIVACY_URL = `${WEB_URL}/privacy`;

/** What people read in Profile, and what phase 2's update check compares. */
export const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';

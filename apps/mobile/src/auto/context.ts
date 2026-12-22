import * as SecureStore from 'expo-secure-store';
import type { MyRules } from '../punch/today';

/**
 * WHAT THE BACKGROUND CHECK-IN NEEDS TO KNOW, kept on the phone (phase 5). With the app
 * closed there is no screen state to read: the last rules seen, and whether this person
 * turned automatic check-in on. Refreshed every time the Today screen loads the rules, and
 * by the background check itself when it has signal.
 *
 * Small and not secret (the rules are what /me/rules shows the person), kept beside the
 * session in SecureStore so it goes with it.
 */
const CONTEXT_KEY = 'vision.autoContext';
/** Holds the user id it was turned on for: a shared phone's next person starts with it off. */
const ON_KEY = 'vision.autoOn';

export interface AutoContext {
  userId: string;
  rules: MyRules;
  savedAt: string;
}

export async function saveAutoContext(userId: string, rules: MyRules): Promise<void> {
  const context: AutoContext = { userId, rules, savedAt: new Date().toISOString() };
  await SecureStore.setItemAsync(CONTEXT_KEY, JSON.stringify(context));
}

export async function loadAutoContext(): Promise<AutoContext | null> {
  try {
    const raw = await SecureStore.getItemAsync(CONTEXT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AutoContext;
    return typeof parsed.userId === 'string' && parsed.rules ? parsed : null;
  } catch {
    return null;
  }
}

export async function isAutoOn(userId: string): Promise<boolean> {
  return (await SecureStore.getItemAsync(ON_KEY)) === userId;
}

export async function setAutoOn(userId: string | null): Promise<void> {
  if (userId) await SecureStore.setItemAsync(ON_KEY, userId);
  else await SecureStore.deleteItemAsync(ON_KEY);
}

/** Shared with the in-app automatic check-in (useAutoCheckIn): once a day, either way. */
export const TRIED_KEY = 'vision.autoCheckin';

export const triedKeyFor = (userId: string, today: string) => `${userId}|${today}`;

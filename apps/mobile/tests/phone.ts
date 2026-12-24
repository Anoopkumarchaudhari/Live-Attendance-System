import { beforeEach, vi } from 'vitest';

/**
 * A pretend phone: the native modules the app's logic uses, over plain objects a test can
 * set and read. Every test starts with a fresh one and freshly loaded app modules (they
 * keep state, as on a real phone), so load them inside the test with `await import(...)`.
 */
type Fix = { coords: { latitude: number; longitude: number; accuracy: number | null } };

const fresh = () => ({
  files: {} as Record<string, string>,
  diskFull: false,
  secure: {} as Record<string, string>,
  notifications: [] as string[],
  /** Set for later, by id: shown by the phone itself, app open or not. */
  scheduled: new Map<string, Date>(),
  /** Android settings pages opened, in order; `noPage` ones do not exist on this phone. */
  opened: [] as string[],
  noPage: (_page: string): boolean => false,
  tasks: new Set<string>(),
  /** The app is in front, and who is told when the network changes. */
  front: 'active',
  network: new Set<(state: object) => void>(),
  wifi: null as { ssid: string; bssid: string } | null,
  lastKnown: null as Fix | null,
  currentFix: async (): Promise<Fix | null> => null,
  background: true,
  /** Every permission question the system was asked to show. */
  asked: [] as string[],
  requests: [] as { path: string; body: unknown }[],
  /** The server. Throw for no signal. */
  reply: (_path: string): { status?: number; body: unknown } => {
    throw new Error('no signal');
  },
});

export const phone = fresh();

beforeEach(() => {
  Object.assign(phone, fresh());
  vi.resetModules();
  vi.useRealTimers();
});

vi.stubGlobal('fetch', async (url: string, init: { body?: string }) => {
  const path = url.replace('https://test/api', '');
  phone.requests.push({ path, body: init.body ? JSON.parse(init.body) : null });
  const { status = 200, body } = phone.reply(path);
  return new Response(JSON.stringify(body), { status });
});

vi.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'doc/',
  cacheDirectory: 'cache/',
  makeDirectoryAsync: async () => undefined,
  deleteAsync: async (path: string) => {
    for (const file of Object.keys(phone.files)) if (file.startsWith(path)) delete phone.files[file];
  },
  readAsStringAsync: async (path: string) => {
    const text = phone.files[path];
    if (text === undefined) throw new Error('ENOENT');
    return text;
  },
  writeAsStringAsync: async (path: string, text: string) => {
    // As on Android: the path is a link, so %2F in a name is a folder, and it isn't there.
    if (decodeURIComponent(path) !== path) throw new Error('ENOENT');
    if (phone.diskFull) throw new Error('ENOSPC');
    phone.files[path] = text;
  },
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => phone.secure[key] ?? null,
  setItemAsync: async (key: string, value: string) => {
    phone.secure[key] = value;
  },
  deleteItemAsync: async (key: string) => {
    delete phone.secure[key];
  },
}));
vi.mock('expo-crypto', () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock('expo-constants', () => ({
  default: { expoConfig: { version: '1.0.0', extra: { apiUrl: 'https://test/api', webUrl: 'https://test' } } },
}));
vi.mock('expo-application', () => ({ nativeBuildVersion: '9' }));
vi.mock('expo-location', () => ({
  Accuracy: { Balanced: 3, High: 4 },
  getForegroundPermissionsAsync: async () => ({ granted: true, canAskAgain: true }),
  requestForegroundPermissionsAsync: async () => {
    phone.asked.push('foreground');
    return { granted: true, canAskAgain: true };
  },
  getBackgroundPermissionsAsync: async () => ({ granted: phone.background, canAskAgain: true }),
  requestBackgroundPermissionsAsync: async () => {
    phone.asked.push('background');
    phone.background = true;
    return { granted: true, canAskAgain: true };
  },
  hasServicesEnabledAsync: async () => true,
  getLastKnownPositionAsync: async () => phone.lastKnown,
  getCurrentPositionAsync: () => phone.currentFix(),
  hasStartedGeofencingAsync: async () => true,
  startGeofencingAsync: async () => undefined,
  stopGeofencingAsync: async () => undefined,
}));
vi.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
  setNotificationHandler: () => undefined,
  setNotificationChannelAsync: async () => undefined,
  cancelScheduledNotificationAsync: async (id: string) => void phone.scheduled.delete(id),
  scheduleNotificationAsync: async (n: { identifier?: string; content: { title: string }; trigger: { date?: Date } | null }) => {
    if (n.identifier && n.trigger?.date) phone.scheduled.set(n.identifier, n.trigger.date);
    else phone.notifications.push(n.content.title);
  },
}));
vi.mock('expo-background-task', () => ({
  registerTaskAsync: async (name: string) => void phone.tasks.add(name),
  unregisterTaskAsync: async (name: string) => void phone.tasks.delete(name),
}));
vi.mock('expo-task-manager', () => ({
  isTaskRegisteredAsync: async (name: string) => phone.tasks.has(name),
}));
vi.mock('@react-native-community/netinfo', () => ({
  NetInfoStateType: { wifi: 'wifi' },
  default: {
    addEventListener: (tell: (state: object) => void) => {
      phone.network.add(tell);
      return () => phone.network.delete(tell);
    },
    fetch: async () =>
      phone.wifi
        ? { type: 'wifi', isConnected: true, details: phone.wifi }
        : { type: 'cellular', isConnected: true, details: null },
  },
}));
vi.mock('react-native', () => ({
  AppState: {
    get currentState() {
      return phone.front;
    },
    addEventListener: () => ({ remove: () => undefined }),
  },
  Platform: { OS: 'android', constants: { Manufacturer: 'realme', Brand: 'realme' } },
  Linking: { openSettings: async () => void phone.opened.push('app settings') },
  StyleSheet: { create: (styles: unknown) => styles },
}));
vi.mock('expo-intent-launcher', () => ({
  startActivityAsync: async (action: string, params: { className?: string } = {}) => {
    const page = params.className ?? action;
    if (phone.noPage(page)) throw new Error('No Activity found');
    phone.opened.push(page);
  },
}));
vi.mock('../src/ui/components', () => ({ ListRow: () => null }));

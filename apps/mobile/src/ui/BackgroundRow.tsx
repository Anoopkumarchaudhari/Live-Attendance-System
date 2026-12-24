import { Linking, Platform } from 'react-native';
import * as IntentLauncher from 'expo-intent-launcher';
import { ListRow } from './components';
import { colors } from './theme';

export function maker(): string {
  const constants = Platform.constants as { Manufacturer?: string; Brand?: string };
  return `${constants.Manufacturer ?? ''} ${constants.Brand ?? ''}`.toLowerCase();
}

/**
 * The makers' own "start by itself" pages. They stop background apps on top of Android's
 * battery rule, and each hides the switch somewhere else. Not official addresses: they move
 * between versions, so each is tried in turn and the app's settings page is the fallback.
 */
const AUTOSTART: { makers: RegExp; pages: [packageName: string, className: string][] }[] = [
  {
    makers: /xiaomi|redmi|poco/,
    pages: [['com.miui.securitycenter', 'com.miui.permcenter.autostart.AutoStartManagementActivity']],
  },
  {
    makers: /oppo|realme|oneplus/,
    pages: [
      ['com.oplus.safecenter', 'com.oplus.safecenter.startupapp.view.StartupAppListActivity'],
      ['com.coloros.safecenter', 'com.coloros.safecenter.startupapp.StartupAppListActivity'],
      ['com.coloros.safecenter', 'com.coloros.safecenter.permission.startup.StartupAppListActivity'],
    ],
  },
  {
    makers: /vivo|iqoo/,
    pages: [
      ['com.vivo.permissionmanager', 'com.vivo.permissionmanager.activity.BgStartUpManagerActivity'],
      ['com.iqoo.secure', 'com.iqoo.secure.ui.phoneoptimize.BgStartUpManager'],
    ],
  },
];

/** Android's own question ("Let app always run in background?"), then the maker's switch. */
export async function allowBackground(packageName: string): Promise<void> {
  try {
    // Answers at once, with nothing shown, when it is already allowed.
    await IntentLauncher.startActivityAsync('android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', {
      data: `package:${packageName}`,
    });
  } catch {
    // The maker's page below still helps.
  }
  const own = AUTOSTART.find((entry) => entry.makers.test(maker()));
  for (const [app, page] of own?.pages ?? []) {
    try {
      await IntentLauncher.startActivityAsync('android.intent.action.MAIN', { packageName: app, className: page });
      return;
    } catch {
      // Not on this version: the next one.
    }
  }
  await Linking.openSettings();
}

/** Lets Vision send saved punches and check in while it is closed. The app can't read the switch. */
export function BackgroundRow({ last = false }: { last?: boolean }) {
  if (Platform.OS !== 'android') return null;
  return (
    <ListRow
      label="Run in background"
      value="Allow"
      valueColor={colors.brandInk}
      onPress={() => void allowBackground('in.vision303.attendance').catch(() => undefined)}
      last={last}
    />
  );
}

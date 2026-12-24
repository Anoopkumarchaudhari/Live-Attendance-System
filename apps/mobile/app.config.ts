import type { ExpoConfig } from 'expo/config';

/**
 * Vision: the one place the app's identity is written down.
 *
 * `android/` and `ios/` are generated from this file by `expo prebuild` and are not
 * committed (see .gitignore). Change things here, never in the generated projects.
 *
 * TWO NUMBERS MOVE ON EVERY RELEASE, and in step:
 *   - `version`: what people read ("1.0.0").
 *   - `android.versionCode` / `ios.buildNumber`: what the phone compares. Must only go
 *     UP. Android refuses to install a build whose code isn't higher than the
 *     installed one, which is what makes the in-app update (phase 2) safe.
 */
const VERSION = '1.0.11';
const VERSION_CODE = 12;

/**
 * Fixed forever once the first .apk reaches staff. Android treats a different ID as a
 * different app, and every phone would have to uninstall and reinstall.
 */
const APP_ID = 'in.vision303.attendance';

const config: ExpoConfig = {
  name: 'Vision',
  slug: 'vision',
  scheme: 'vision',
  version: VERSION,
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  // The website's maskable icon (apps/web/public/icons/maskable-512.png): the same eye
  // on white people already see on the installed website, with the eye inside Android's
  // adaptive-icon safe area, so no launcher shape (circle, squircle) cuts it. 512 px is
  // more than Android draws (432 px at most); the iPhone build will want a 1024 version.
  // The golden iris (1.0.5), drawn for the Golden look. icon.png is the old blue eye.
  icon: './assets/icon-golden.png',
  android: {
    package: APP_ID,
    versionCode: VERSION_CODE,
    adaptiveIcon: { foregroundImage: './assets/icon-golden.png', backgroundColor: '#140D03' },
    // Exactly what phase 1 uses. Each later phase adds its own permission here, with its
    // reason, so the install screen never asks for something the app doesn't do yet.
    permissions: [
      'ACCESS_COARSE_LOCATION',
      'ACCESS_FINE_LOCATION',
      // Phase 2: "Update now" hands the downloaded .apk to Android's installer.
      'REQUEST_INSTALL_PACKAGES',
      // Phase 4: the office Wi-Fi name and router address. Android also needs the fine
      // location above, granted, before it will tell an app either.
      'ACCESS_WIFI_STATE',
      'ACCESS_NETWORK_STATE',
      // Phase 5: checking in with the app closed. "Allow all the time" is asked for only
      // when the person turns automatic check-in on, on its own screen, with the reason;
      // nobody who leaves it off is ever asked. Android also needs it to name the Wi-Fi
      // from the background.
      'ACCESS_BACKGROUND_LOCATION',
      // "Checked in at 9:02" and "Forgot to check out?" (Android 13+ asks for it).
      'POST_NOTIFICATIONS',
      // Scanning a company's QR to join it. Asked for only on that screen.
      'CAMERA',
      // "Run in background: Allow": one tap instead of a walk through the battery settings.
      'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
    ],
    blockedPermissions: [
      // Added by Expo's defaults and not used: updates download to the app's own cache
      // folder, which needs no storage permission, and nothing draws over other apps.
      // Each one is a line on the install screen that makes staff wonder what Vision reads.
      'READ_EXTERNAL_STORAGE',
      'WRITE_EXTERNAL_STORAGE',
      'SYSTEM_ALERT_WINDOW',
      // The camera module's default. Vision never records sound.
      'RECORD_AUDIO',
    ],
  },
  ios: {
    bundleIdentifier: APP_ID,
    buildNumber: String(VERSION_CODE),
    supportsTablet: false,
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    /*
     * Inter, the app's one face (the Golden look, 1.0.3): close to the iPhone's system
     * face, with clear figures for times and money. One file per weight: Android picks a
     * custom font by file name and ignores fontWeight. Licence: assets/fonts/OFL.txt.
     */
    [
      'expo-font',
      {
        fonts: [
          './assets/fonts/Inter_400Regular.ttf',
          './assets/fonts/Inter_500Medium.ttf',
          './assets/fonts/Inter_600SemiBold.ttf',
          './assets/fonts/Inter_700Bold.ttf',
        ],
      },
    ],
    [
      'expo-location',
      {
        // Shown by iOS in the permission prompt, so it is written for the employee.
        locationWhenInUsePermission:
          'Vision uses your location when you check in or out, to confirm you are at work.',
        // Phase 5, only if the person turns automatic check-in on.
        locationAlwaysAndWhenInUsePermission:
          'With automatic check-in on, Vision checks your location only when you arrive near the office, to check you in. It does not track where you go.',
        locationAlwaysPermission:
          'With automatic check-in on, Vision checks your location only when you arrive near the office, to check you in. It does not track where you go.',
        motionUsagePermission: false,
        // Background location for the office geofence. No foreground service: geofencing
        // does not need one, and there is no "Vision is using your location" notification.
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: false,
        isIosBackgroundLocationEnabled: true,
      },
    ],
    [
      'expo-camera',
      {
        cameraPermission: 'Vision uses the camera to scan your company’s QR code when you join.',
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    // Phase 5: a check every 15 minutes or so with the app closed (Android WorkManager).
    'expo-background-task',
    // Phase 5: local notifications only. No push server yet, so no google-services.json.
    'expo-notifications',
    // Phase 6: release builds signed with Vision's own key, never the debug one.
    './plugins/withReleaseSigning.js',
    // Phase 6: on Windows, a CMake whose ninja can use paths over 260 characters.
    './plugins/withLongPathCmake.js',
    // Phase 6: no R8 code shrinking. It broke WorkManager at start-up in the first build.
    './plugins/withoutCodeShrinking.js',
    // The pre-start screen in bronze, so opening never flashes white.
    './plugins/withBronzeStart.js',
  ],
  extra: {
    /*
     * The API the app talks to. EXPO_PUBLIC_API_URL overrides it for development: on a
     * phone `localhost` is the phone itself, so point it at the PC's LAN address, e.g.
     * http://192.168.1.20:4000/api.
     */
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? 'https://vision303.duckdns.org/api',
    /** The website, for the flows the app sends people to (password reset, face). */
    webUrl: process.env.EXPO_PUBLIC_WEB_URL ?? 'https://vision303.duckdns.org',
  },
};

export default config;

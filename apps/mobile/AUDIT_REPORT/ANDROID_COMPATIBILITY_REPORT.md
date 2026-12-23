# Android compatibility report

**A successful build says nothing about compatibility.** This app was run on one phone only.

## 1. Platform levels

| Item | Value | Note |
|---|---|---|
| minSdk | 24 (Android 7.0) | Covers practically every staff phone |
| targetSdk | 36 (Android 16) | Current |
| compileSdk | 37 | |
| ABIs | armeabi-v7a, arm64-v8a | No x86/x86_64, so no Android emulator or Chromebook. Acceptable for staff phones |
| Orientation | Portrait locked (`screenOrientation=1`) | Deliberate |
| Dark mode | Not supported (`userInterfaceStyle: 'light'` + `expo-system-ui`) | Deliberate; the light theme holds on a dark-mode phone |
| Edge-to-edge | SDK 58 default; the navy header runs under the status bar ✔ | Keyboard resize doesn't apply (VIS-011) |
| Signing | v2 only | Installs on 7.0+ ✔; no v3 for key rotation (VIS-056) |

## 2. Runtime permissions

| Permission | Flow | Status on the test phone |
|---|---|---|
| Location (fine/coarse) | asked at the first punch, never by itself | granted |
| Background location ("Allow all the time") | asked only when the person turns on Automatic check-in, on its own screen | granted |
| Notifications (13+) | asked in the auto check-in setup | granted |
| Install unknown apps | at the first "Update now", with an explanation first | not tested |
| Battery optimisation / Autostart | the setup screen gives maker-specific steps (Xiaomi, Vivo, Oppo/realme/OnePlus, Samsung) ✔ | not tested |

Denial paths were not exercised: revoking permissions on the owner's phone would turn off their
automatic check-in.

## 3. Tested vs not tested

| Configuration | Status | Note |
|---|---|---|
| 360×800 dp, 480 dpi, Android 16, gesture nav, font 1.0 | **TESTED** | realme RMX5108 |
| Small screens (360×640 dp, e.g. budget phones) | NOT TESTED | High risk: the header (about 165 dp) plus the tab bar (about 90 dp) leave about 385 dp, so the tiles certainly need a scroll whenever a banner is shown (VIS-009, VIS-024) |
| Large phones / tablets | NOT TESTED | `supportsTablet: false` (iOS); on Android tablets the app stretches in portrait. No layout max-width found |
| Other aspect ratios (18:9, 20:9, foldables) | NOT TESTED | |
| Landscape | n/a | locked |
| Densities other than 480 dpi | NOT TESTED | |
| 3-button navigation | NOT TESTED | the tab bar's bottom inset should be checked |
| Font scale 1.3× / 2.0× | NOT TESTED | fixed boxes likely clip: Live disc, badge, punch tile, step badges (TYPOGRAPHY §2) |
| Keyboard (sign-in, leave, late reason) | NOT TESTED | VIS-011 predicts overlap |
| Dark mode on the system | NOT TESTED | the app forces light |
| Android 7–9 (minSdk range) | NOT TESTED | no old device or emulator |
| OEM background limits (Xiaomi, Vivo, Oppo) | NOT TESTED | the auto check-in depends on them; DEVELOPMENT.md phase 5 is still "not yet on a real phone" for these makers |

## 4. Known compatibility risks

1. **Small screens:** the header and stacked banners push Check in off-screen (VIS-009, VIS-024).
2. **OEM battery killers:** the periodic task and the geofence can be stopped on MIUI or FuntouchOS. The setup screen helps, but nothing confirms it worked.
3. **Android 7–8:** `expo-background-task` uses WorkManager (fine); geofence behaviour differs. Untested.
4. **Developer verification for sideloaded apps** (Google, rolling out 2026–2027): unverified apps get an extra "advanced" install flow. DEVELOPMENT.md tracks this; it isn't done yet.

## 5. Needed before claiming compatibility

- Install the Android Emulator package with a 360×640 dp, API 26 image and a 600 dp tablet image. Note: the APK is ARM-only, so build an x86_64 variant for the emulator, or use ARM system images.
- Test on at least one Xiaomi/Redmi and one Vivo phone for the background check-in.
- One pass at font scale 2.0 and with 3-button navigation.

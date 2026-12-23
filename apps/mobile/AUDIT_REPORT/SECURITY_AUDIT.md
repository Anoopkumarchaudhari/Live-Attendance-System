# Security and privacy audit

**Scope:**
- The shipped APK, via `aapt2` and `apksigner` (merged manifest in `appendix/D_merged_manifest_aapt2.txt`);
- the source of `apps/mobile`;
- the server contract where the app depends on it.

The API's own security is not in scope.

## 1. Manifest

| Item | Finding | Verdict |
|---|---|---|
| `debuggable` | absent (false) | ✔ |
| Cleartext traffic | no `usesCleartextTraffic`, no `networkSecurityConfig`; targetSdk 36 means cleartext is refused | ✔ |
| Backup | `allowBackup=true`, with `fullBackupContent` and `dataExtractionRules` that **include only shared prefs and exclude `SecureStore`**. Files (the outbox) are not backed up | ✔ (low residue: other shared prefs such as notification/task-manager state are backed up) |
| Exported components | `MainActivity` (launcher + `vision://` scheme). The others exported (`SystemJobService` with `BIND_JOB_SERVICE`, `DiagnosticsReceiver` and `ProfileInstallReceiver` with `DUMP`, `FirebaseInstanceIdReceiver` with `c2dm.SEND`) are permission-guarded | ✔ |
| FileProvider | `FileSystemFileProvider`, `exported=false`, `grantUriPermissions=true`, paths `files/.` and `cache/.` | ✔ (only explicitly granted URIs are readable) |
| Deep links | `vision://`, not verified, no https App Links. Routes are guarded by session state, so a link can only open screens the user may already see | ✔ low risk |
| WebView | none | ✔ |

## 2. Permissions (merged manifest)

| Permission | Needed? | Note |
|---|---|---|
| FINE / COARSE / BACKGROUND location | yes | background asked only when auto check-in is turned on, on its own screen ✔ |
| ACCESS_WIFI_STATE, ACCESS_NETWORK_STATE, INTERNET | yes | |
| POST_NOTIFICATIONS, RECEIVE_BOOT_COMPLETED, WAKE_LOCK, VIBRATE | yes | |
| REQUEST_INSTALL_PACKAGES | yes for self-update | **not allowed on Google Play** for this use |
| FOREGROUND_SERVICE | declared, never started | harmless; can be blocked |
| USE_BIOMETRIC, USE_FINGERPRINT | **no** | from expo-secure-store → block (VIS-035) |
| `c2dm.permission.RECEIVE`, install-referrer | **no** (no push yet, no Play) | block until push exists |
| about 18 launcher-badge permissions (Samsung/HTC/Sony/Huawei/Oppo/…) | **no** | from expo-notifications' badge lib → block |

## 3. Data at rest

| Data | Where | Verdict |
|---|---|---|
| Refresh token, device token | `expo-secure-store` (Android Keystore) | ✔ |
| Once-a-day flags, auto check-in context | SecureStore | ✔ |
| Offline punch queue (time, coords, Wi-Fi BSSID) | JSON in the app's private documents folder, two files | ✔ private storage; not encrypted (acceptable: app-private, not backed up) |
| Downloaded update APK | app cache | ✔ |
| Logs | no `console.log` of tokens or responses found in app code | ✔ |
| Secrets in the bundle | none (string scan of the Hermes bundle) | ✔ |

## 4. Authentication and session

- **Login and storage:** email + password. A native session returns the refresh token in the body only for body-token sessions, so a website cookie session can never be turned into one. ✔
- **Access token:** 15 minutes. Refresh is **single-flight**: two 401s cause one refresh. The server's sliding refresh doesn't lock users out (appendix B §0). ✔
- **Offline:** never signs out. Only a 401 or an inactive account/company ends the session. ✔
- **Server-revoked session:** the app returns to sign-in, but the geofence and the WorkManager job stay registered (VIS-015).
- **Authorization:** decided by the server on every request (rule 1, "the server is the judge"). The app makes no security decisions. ✔

## 5. Network

- **HTTPS everywhere.** The base URL is fixed at build time and refuses a dev URL in release builds (`build-apk.ps1`). ✔
- **No certificate pinning.** This is acceptable for most apps. The production host is a free DuckDNS name (VIS-019): losing or hijacking that name would redirect the whole fleet, and every phone would need an update to move.
- **No request timeout** (VIS-003). This is a reliability problem, not a security one.

## 6. In-app update path (the most sensitive flow)

`src/update/install.ts`:

1. The release URL comes from `/api/app/version`.
2. The file is downloaded to the cache, and its MD5 is compared with the server's value.
3. The installer is opened through a `content://` URI. ✔

What protects users today: Android refuses an update signed with a different key **for the same
package**.

What's missing (VIS-017):

- **No https or host check** on `release.url`.
- **The MD5 comes from the same server.** It catches corruption, not tampering.
- **A different package can be installed.** An APK with *another* package name would install as a new app, with the user prompted to "install".

Exploiting this needs the developer console or API to be compromised, so it's MEDIUM. To fix it:

- accept only `https://` URLs on the app's own host;
- after download, read the archive's package name and signer (`PackageManager.getPackageArchiveInfo`) and refuse anything but `in.vision303.attendance` signed with `b553add5…`.

## 7. Privacy

- The app collects:
  - precise location at each punch, and in the background on arrival;
  - the Wi-Fi SSID and BSSID;
  - work times.
- The in-app copy explains the background-location use well ("does not track where you go").
- **There's no privacy notice or link in the app** (VIS-036). Add one before wide rollout, including
  retention and who sees the location. India's DPDP Act expects notice and purpose limitation; confirm
  with counsel.

## 8. Limits of this review

- **APK inspection is static.** It shows declarations, not behaviour.
- **Not done on traffic:** no dynamic interception (proxy or MITM), so headers and payloads on the wire are not verified.
- **No root-level checks** of the on-device storage.
- **The server's authorization was not tested.** The app relies on it entirely.
- **"No obvious issue found" does not mean secure.** The items marked ✔ are only what was checked.

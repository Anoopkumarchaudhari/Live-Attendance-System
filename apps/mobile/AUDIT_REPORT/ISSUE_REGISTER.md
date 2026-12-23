# Issue register: Vision 1.0.2 (build 3)

Audit date 2026-12-23. Source at commit `e36c2d0`. APK `dist/apk/vision-1.0.2.apk`
(SHA-256 `56cd9ca8…bf32`), byte-identical to the Gradle release output, with no source file newer than it.

## How to read the evidence column

| Tag | Meaning |
|---|---|
| **[Device]** | Seen on the test phone: realme RMX5108, Android 16 (API 36), 1080×2400 at 480 dpi (360×800 dp), font scale 1.0, gesture navigation. |
| **[Code-V]** | The lead auditor read the code path and confirmed it. |
| **[Code-A]** | Reported with file:line by the code-review pass in `appendix/A_*` or `appendix/B_*`. The lead auditor did not re-trace it. |
| **[APK]** | From `aapt2`, `apksigner` or the bundle strings of the shipped APK. |

**Status**:
- **CONFIRMED:** the defect is shown by evidence.
- **POTENTIAL:** a risk that needs a runtime check.
- **REC:** a recommendation, not a defect.

**Effort**: S = under half a day, M = 1–3 days, L = more than 3 days.

---

## CRITICAL

### VIS-001 · A cold start without signal hides Check in, while the app says you can check in
- **Screen / file:** Live: `app/(tabs)/index.tsx:91`, `:363-368`, `:432`; `src/api/useApiData.ts` (no cache)
- **Status / evidence:** CONFIRMED [Code-V]. Not reproduced on the device, because that needs airplane mode on the owner's phone.
- **Description:**
  - `today` is computed only from `attendance.data` (`index.tsx:91`).
  - `useApiData` keeps nothing between launches. When the app is started with no signal, the `/me/attendance` request fails, so `today === null`.
  - The punch card, including both CHECK IN and CHECK OUT, is drawn only inside `{today ? … : null}` (`:432`).
  - At the same time `:363` shows the banner *"You are offline. You can still check in: it is saved on this phone."*
- **User impact:**
  - The phone is offline at the gate (basement, lift, dead zone), the person opens Vision, and they cannot check in. The screen tells them they can.
  - This is the exact case the offline queue (Phase 3) was built for.
- **Technical impact:** The offline queue works only if the attendance call succeeded earlier in the same process.
- **Fix:**
  - Keep the last good `/me/attendance` response on the phone (one JSON file, like the outbox) and render from it when the fetch fails.
  - If there is no cached copy, still render the punch tiles with an "unknown" day state. The server decides anyway (rule 1).
- **Effort:** S–M
- **Verify:** Force-stop the app, turn airplane mode on, open Vision, tap Check in. The punch must appear as queued. Turn airplane mode off and the punch must arrive with its original time.

---

## HIGH

### VIS-002 · The Dashboard counts every half day twice
- **Screen / file:** Dashboard ring: `app/(tabs)/dashboard.tsx:576-583`. The same bug is in the website: `apps/web/components/console/dashboard/EmployeePanels.tsx:155-162`.
- **Status / evidence:** CONFIRMED [Device] [Code-V]
  - The device shows **"Present 5 · Half day 2 · 100 % · 7 of 7 days"** (screenshots 07 and 09).
  - Attendance shows 3 Present + 2 Half day = 5 days (screenshot 01).
  - The server's `presentDays` already includes half days: `apps/api/src/services/payroll.service.ts:444` (`presentDays += 1; // present_days includes half days`).
  - The app adds `halfDays` again: `counted = present + half + leave + absent`, and `attended = presentDays + halfDays`.
  - Payroll labels the same number correctly as "Working days 5" (screenshot 09).
- **User impact:**
  - Staff see more days than they worked, and two screens disagree ("Present 5" against 3 P rows).
  - When the percentage drops below 100 %, it will be wrong.
  - This undermines trust in the figures their pay depends on.
- **Fix:**
  - Use `present = presentDays - halfDays` for the "Present" slice and `attended = presentDays` (website and app).
  - Also audit `apps/api/src/services/leaderboard.service.ts:78,86`, which uses `presentDays + halfDays`.
- **Effort:** S
- **Verify:** On an account with 3 P + 2 H days, the ring shows Present 3, Half day 2, 5 of 5.

### VIS-003 · No network timeout: a punch, the queue or sign-out can hang forever
- **File:** `src/api/client.ts:74` (bare `fetch`, no `AbortController`). The outbox flush is single-flight (`src/punch/outbox.ts:192-198`).
- **Status / evidence:** CONFIRMED [Code-V] that no timeout exists. The resulting hang is POTENTIAL, because it needs a network that black-holes traffic.
- **Description:** React Native's OkHttp client has no read timeout. On "connected, no internet" Wi-Fi, which is common on office captive portals, the request never settles. Because the flush is single-flight, every later flush waits behind it: the 1-minute timer, Send now, the background task and the next punch.
- **User impact:** An endless spinner on the punch tiles. Queued punches age towards the 23-hour give-up.
- **Fix:** Add an `AbortController` with a 15–20 s timeout in `api()`, and map the abort to the existing "unreachable" error so the queue keeps the punch.
- **Effort:** S
- **Verify:** Put the phone on a hotspot with no upstream connection and tap Check in. Within 20 s the punch must show as saved on the phone.

### VIS-004 · Notices are polled every 60 s, even when the app is in the background
- **File:** `src/ui/shell.tsx:22` (`NOTICES_POLL_MS = 60_000`) and `:37` (`setInterval`). There is no AppState check, no jitter and no backoff.
- **Status / evidence:** CONFIRMED [Code-V]. The load estimate is arithmetic, not a measurement.
- **Impact at the target of 100,000 employees** (memory: *highly scalable attendance system*):
  - about **1,667 req/s** to `/me/notices` while the apps are alive;
  - plus about 333 req/s of access-token churn, including about 111 refreshes/s;
  - plus synchronised spikes at shift start.
  - It also uses battery and data on every phone.
- **Fix:**
  - Poll only while `AppState === 'active'`.
  - Use 5 minutes with ±20 % jitter, and refetch on focus and on resume.
  - Back off when a request fails.
- **Effort:** S
- **Verify:** With the app in the background, `adb shell dumpsys netstats` or the server logs show no `/me/notices` calls from that device.

### VIS-005 · The background task calls the network every 15 minutes, 24 hours a day, before its cheap local checks
- **File:** `src/auto/attempt.ts:58-71`.
  - It runs `flush()`, `/me/rules` and possibly a token refresh, and only then checks `wifiPunch`, the working window (`:71`) and the once-a-day key (`:83`).
- **Status / evidence:** CONFIRMED [Code-V]
- **Impact:** At 100k phones with auto check-in on, about 222 req/s around the clock and about 444 req/s in working hours, mostly for nights, weekends and days already checked in. It also costs battery on every phone.
- **Fix:** Use the cached `context.rules` first, and return early when outside the window, already tried today, or not a working day. Fetch `/me/rules` at most once a day, or when the cached copy is older than N hours.
- **Effort:** S
- **Verify:** Server logs for one test phone show no `/me/rules` calls between the absent cutoff and two hours before the next start.

### VIS-006 · Tab screens never reload when you come back to them
- **File:** `src/api/useApiData.ts:28-34` (loads once on mount). Used by `dashboard.tsx:74` and `attendance.tsx:19`. Tabs stay mounted.
- **Status / evidence:** CONFIRMED [Code-V]. It wasn't reproduced on the device, because that would need a punch.
- **User impact:** After checking in on Live, the Dashboard can still say "Not checked in yet / Go and check in" until a pull-to-refresh. Staff may tap Check in again or raise a complaint.
- **Fix:** Add `useFocusEffect(() => reload())` in `useApiData`. That is one place and fixes every screen.
- **Effort:** S
- **Verify:** Open Dashboard, go to Live, check in, return to Dashboard. It must show "You are checked in" without a pull.

### VIS-007 · No automated tests at all
- **File:** `apps/mobile`: 0 `*.test.*` or `*.spec.*` files, and no `test` script in `package.json`.
- **Status / evidence:** CONFIRMED [Code-V]
- **Description:**
  - The riskiest logic has no test that fails when it breaks:
    - the outbox ordering, the hold behind a late check-in and the 23-hour give-up (`src/punch/outbox.ts`);
    - `todayState` (`src/punch/today.ts`);
    - the time window (`src/auto/window.ts`);
    - the retry classification (`src/api/errors.ts`).
  - DEVELOPMENT.md says these were "run under Node with fake storage" once. Those scripts are not in the repo.
- **Fix:** Add `jest` (`jest-expo`) with one focused suite per module above. No UI tests are needed at first.
- **Effort:** M
- **Verify:** `pnpm --filter @liveattendance/mobile test` runs in CI and fails when, for example, the 23 h constant is changed.

### VIS-008 · Form fields have no accessible name; errors and successes are never announced
- **File:** `src/ui/components.tsx:203-210`. The `Field` label is a sibling `Eyebrow` with no `accessibilityLabel` on the `TextInput`. Used by `sign-in.tsx:62-71`, the leave form and the sheets.
- **Status / evidence:** CONFIRMED [Code-V]. A grep finds 0 uses of `accessibilityLiveRegion` or `announceForAccessibility`.
- **User impact:**
  - TalkBack reads the email and password fields as "Edit box".
  - A refused punch ("outside the office area") is silent for screen-reader users.
- **Fix:**
  - Pass `accessibilityLabel={label}` in `Field`.
  - Add `accessibilityLiveRegion="polite"` (or `"assertive"` for errors) on `Banner`.
- **Effort:** S
- **Verify:** Turn TalkBack on: the fields are read as "Email, edit box", and a punch result is spoken.

### VIS-009 · Banners stack above the punch card and push Check in, and the punch result, off-screen
- **File:** `app/(tabs)/index.tsx:363-430`. Everything renders before the card at `:432`, and the result note is at `:370-380`.
- **Status / evidence:** CONFIRMED [Device] [Code-A]
  - On the device, one auto-check-in banner already pushes the tiles down to y ≈ 1330 of 2400 (screenshot 04).
  - The header uses about 22 % of the screen (VIS-024).
  - With an announcement, a holiday banner and a "you did not check out" card, the tiles fall below the fold.
- **User impact:** The one button the app exists for needs a scroll, and a refusal can appear where the person isn't looking.
- **Fix:**
  - Render the punch card first, with the result note directly under the tiles.
  - Move notices below the card, or collapse them into a single row.
- **Effort:** S–M
- **Verify:** With 3 notices active, the tiles are fully visible on a 360×640 dp screen without scrolling.

### VIS-010 · Text down to 9 sp
- **File:**
  - `dashboard.tsx:761` ("Late", 9 sp) and `:543` (status letters, about 9.3 sp);
  - `shell.tsx:371` (Live label, 10 sp), `:343` (tab labels, 11 sp) and `:315` (badge, 11 sp).
- **Status / evidence:** CONFIRMED [Code-A] [Device] (calendar letters and the "Late" tag in screenshot 06).
- **Fix:** Set a floor of 12 sp for any label and 14 sp for body text, using type tokens (see TYPOGRAPHY_AND_SPACING_AUDIT.md).
- **Effort:** S
- **Verify:** A grep for `fontSize:` values under 12 returns nothing.

### VIS-011 · No keyboard avoidance (late-reason sheet, sign-in, leave form)
- **File:** `src/ui/sheets.tsx:9-25`, `app/sign-in.tsx`, `leave.tsx:208-218`. The manifest has `windowSoftInputMode=adjustResize`, but under SDK 58 edge-to-edge that resize doesn't happen.
- **Status / evidence:** POTENTIAL [Code-A]. Not seen on the device, because it needs a late check-in.
- **User impact:** On the late check-in path the reason field and **Submit** can sit under the keyboard. The person cannot finish the check-in.
- **Fix:** Wrap sheets and forms in `KeyboardAvoidingView` (`behavior="padding"`) and add the bottom inset in `Sheet`.
- **Effort:** S
- **Verify:** Trigger a late check-in on a 360×640 dp screen: Submit stays visible while the keyboard is open.

---

## MEDIUM

| ID | Screen / file | Issue | Status / evidence | Fix | Effort |
|---|---|---|---|---|---|
| VIS-012 | `src/api/errors.ts:53-54`, `outbox.ts:233-239` | A queued punch refused with **403** (e.g. scan-only company) is retried for 23 h and blocks the punches behind it. The person is then told it "stayed on the phone more than a day", not the real reason. | CONFIRMED [Code-V] (403 is in `isRetryable`) | Treat 403 as a final refusal unless the code is a session code. | S |
| VIS-013 | `app/_layout.tsx:35` | The **forced-update** screen replaces the whole app, including the screen that drains the offline queue. The server doesn't refuse old builds; it only sends a header (`appendix B`, M-2). Queued punches can expire unsent. | CONFIRMED [Code-V] | Keep the outbox flush running in the root provider, not on the Live screen. | S |
| VIS-014 | `SessionContext.tsx:60`, `index.tsx:363` | "You are offline" never clears after an offline launch, until the next reload. | CONFIRMED [Code-A] | Clear `offline` on the first successful API call or NetInfo reconnect. | S |
| VIS-015 | `SessionContext.tsx:69` | A session the **server** revoked goes to sign-in, but only `signOut` (`:101`) calls `turnAutoOff()`. The geofence and the 15-minute WorkManager job stay registered and keep waking the phone. | CONFIRMED [Code-V] | Call `turnAutoOff()` in the `onEnded` handler too. | S |
| VIS-016 | `src/api/client.ts:122` (`payload as T`) | Responses are cast, not validated. The types are hand-copied in `today.ts`, `punch.ts`, `notices/types.ts`, `leave.tsx` and `dashboard.tsx`, which breaks rule 2 "one contract". A server change becomes a runtime crash or a wrong display (VIS-002 is that kind of drift). | CONFIRMED [Code-A] | Import response schemas from `@liveattendance/shared` and `parse()` at least the punch/attendance/rules responses. | M |
| VIS-017 | `src/update/install.ts:37-77` | The in-app update downloads and opens **any** URL the server returns. Only the MD5 is checked (from the same server), with no `https:` or host check. Android's same-key protection covers only the same package name, so a different-package APK would install as a new app. Exploiting this needs the console or server to be compromised. | CONFIRMED [Code-V] | Require `https://` and the app's own host, and check the downloaded package name and signer before handing it to the installer. | S–M |
| VIS-018 | `plugins/withoutCodeShrinking.js`; APK | **R8 is off.** The APK is **55.8 MB** (dex 28 MB uncompressed across 3 files), there's no obfuscation, and unused code ships: `react-native-reanimated` and `worklets` (about 7 MB of `.so`) arrive through `expo-router` and are never imported. The root cause was one missing keep rule (WorkManager's `WorkDatabase_Impl`). | CONFIRMED [APK] [Code-V] | Turn R8 back on with `-keep class androidx.work.impl.WorkDatabase_Impl { <init>(); }` (plus Room's `*_Impl`), then test the launch on the device. | M |
| VIS-019 | `app.config.ts:131`, `src/config.ts:9` | Production depends on a **free DuckDNS hostname**, and its certificate (and the whole fleet) depends on that free service. There's no certificate pinning. | REC [Code-A] | Move to an owned domain before wide rollout. Any domain change needs an app update, so do it early. | M |
| VIS-020 | Live: `index.tsx` (banner) | The banner "Checked in automatically at 12:02 pm. Saved. It will show on your day in a moment." is **still shown at 12:31**, long after the day showed the check-in. | CONFIRMED [Device] (screenshot 04) | Drop the note once `/me/attendance` contains the punch, or after 60 s. | S |
| VIS-021 | Dashboard calendar: `dashboard.tsx` (~437-560) | **Calendar columns don't line up.** The first and last weeks lay out their cells at a different pitch (about 129 px) from full weeks (about 122 px). For example "1" (Tue) sits about 30 px left of "8" (Tue) below it. | CONFIRMED [Device] (screenshot 06) | Render leading and trailing empty cells, so every row has 7 equal-flex cells. | S |
| VIS-022 | Live punch tiles | The **disabled** CHECK IN tile is bright white with dark text and looks like the active button; the active CHECK OUT is dark red. A new user reads it the wrong way round. The disabled state is exposed correctly to TalkBack (`enabled=false`). | CONFIRMED [Device] (screenshot 04) | Give the disabled tile a muted look (grey ink, no border emphasis, "Done at 12:02" caption). | S |
| VIS-023 | More menu: `shell.tsx` (sheet) | **SIGN OUT sits on top of the More tab** (x 618–1008, y 2153–2297 against More at 858–1062, 2184–2328). A double tap on More opens "Sign out of Vision?". This happened during this audit; the confirmation dialog prevented an actual sign-out. | CONFIRMED [Device] (screenshot 17) | Move Sign out out of the tab bar's zone (to the top of the list or into Profile). | S |
| VIS-024 | Shell header: `src/ui/shell.tsx` | The header (logo, name, company) takes **about 535 of 2400 px (22 %)** on every tab and never collapses. Content gets about 540 dp of 800. | CONFIRMED [Device] | Show the name and company on Dashboard/Live only, or collapse the header on scroll. | M |
| VIS-025 | Cold start | **3 s of blank grey screen with a spinner** before the shell appears. There's no branded splash, and the status-bar icons are white on light grey while loading, so they're unreadable. Content appears in ≤ 5.7–6.0 s. | CONFIRMED [Device] (screenshot 16, PERFORMANCE_AUDIT.md) | Configure `expo-splash-screen` with the logo; keep it until the session restore resolves. Render the cached day (VIS-001). | S |
| VIS-026 | Wording across screens | The same thing has different names: "Clock in / Clock out" (Dashboard) vs "Check in / Check out" (everywhere else); "Live" vs "Today" (`auto-checkin.tsx:95`); "Present 5" (Dashboard) vs "Working days 5" (Payroll); `rules.tsx:99` says salary details are "on your profile" (they are not). | CONFIRMED [Device] [Code-A] | One glossary; replace the outliers. | S |
| VIS-027 | Contrast (`appendix/C_contrast_ratios.txt`) | Below WCAG AA 4.5:1:<br>• success banner 4.08–4.21 (the check-in confirmation)<br>• warn banner 4.27–4.40<br>• Present/Holiday chips 3.99/3.78<br>• Live label 3.16–4.15<br>• past holidays 2.13–2.28<br>• input border 2.01<br>• update progress track 1.03<br>• **Absent and Leave use the same colour** (ratio 1.00 between them, so they can't be told apart): `dashboard.tsx:575-580`, `status.ts:16-17` | CONFIRMED [Code-A] (computed) | Darken the ink tokens; give Leave its own hue. | S |
| VIS-028 | Small touch targets | Bell 40×40 dp; menu Close 24×24 dp; month title 32 dp tall; sign-in links, leave chips and calendar cells 27–44 dp (Android minimum 48 dp). | CONFIRMED [Device: uiautomator] [Code-A] | `hitSlop` or a 48 dp minimum on `Pressable`s. | S |
| VIS-029 | Missing "Try again" | Errors without a retry button: `index.tsx:366`, `attendance.tsx:32`, `holidays.tsx:72`, `announcements.tsx:36`, and `auto-checkin.tsx:101/112` (a dead end). | CONFIRMED [Code-A] | Use the same `ErrorState` (message plus Try again) everywhere. | S |
| VIS-030 | `dashboard.tsx:183,195` (also Holidays, Payroll) | When switching months, the title changes before the data, so the old month's figures sit under the new month's name. There's no guard against an older response arriving last. | CONFIRMED [Code-A] | Key the data by month and ignore stale responses. | S |
| VIS-031 | `auto-checkin.tsx:39-71,92-98` | The handlers have no `try/finally`: a thrown error leaves buttons busy forever. One shared `busy` flag spins every button. | CONFIRMED [Code-A] | `try/finally` and a busy flag per step. | S |
| VIS-032 | `sheets.tsx:161-166` | The four time-step buttons ("−1 h", "−15 m"…) leave about 28 dp for a label that needs about 40 dp, so labels wrap or clip at font scale 1.0. | CONFIRMED [Code-A] | 2×2 grid or shorter labels. | S |
| VIS-033 | `index.tsx` (932 lines), `dashboard.tsx` (833 lines) | God components: data loading, the punch flow, the queue, GPS, banners and layout sit in one file. The punch pipeline is duplicated in `attempt.ts:110-144`, haversine twice (`useLiveFix.ts:87`, `attempt.ts:176`), and fix→coords three times. | CONFIRMED [Code-A] | Pull `punchFlow` (shared by the tap and the background) and one `geo.ts`. Split Dashboard by card. No rewrite. | M |
| VIS-034 | Design-system drift | 21 fixed font sizes with no type-scale tokens; at least 12 heading styles; the Card re-implemented by hand about 8 times; duplicate `Row` (`payroll.tsx:165`); a hand-built danger button (`shell.tsx:256,409`); weeks start on **Sunday** on Dashboard (`dashboard.tsx:437`) but **Monday** in the leave picker (`Calendar.tsx:44`); field labels in system `monospace` (`theme.ts:73`). | CONFIRMED [Code-A] | See TYPOGRAPHY_AND_SPACING_AUDIT.md tokens. | M |
| VIS-035 | Merged manifest | Permissions beyond what DEVELOPMENT.md lists:<br>• `USE_BIOMETRIC`, `USE_FINGERPRINT` (from expo-secure-store)<br>• `c2dm RECEIVE` (FCM, not used)<br>• install-referrer<br>• about 18 launcher-badge permissions (Samsung, HTC, Sony, Huawei, Oppo…) | CONFIRMED [APK] | Add them to `blockedPermissions` after a device test. | S |
| VIS-036 | Privacy | No privacy notice or link anywhere in the browsed screens, although the app collects precise **background** location, Wi-Fi BSSID and work times. Many policies and laws expect one (e.g. India's DPDP Act). | CONFIRMED [Device] (absence across all screens browsed) | Add a "Privacy" row in Profile linking to a hosted notice; show it before the first location prompt. | S |

---

## LOW

| ID | Where | Issue | Evidence |
|---|---|---|---|
| VIS-037 | Live "Where you are" | "Allowed radius 55 / m" breaks between number and unit. | [Device] (screenshot 03): use a non-breaking space |
| VIS-038 | Attendance chips | "P Present", "H Half day": the letter repeats the word. | [Device] |
| VIS-039 | Attendance row | "4:48 PM **+273m**": an unexplained late figure; "4h 33m late" reads better. | [Device] (screenshot 02) |
| VIS-040 | Dashboard / Rules | "A full day is **07:44 hours**" (Dashboard) vs "7h 44m" (Rules). | [Device] |
| VIS-041 | Dashboard pay card vs Payroll | PF/Allowance show "₹0.00" on Dashboard but "—" on Payroll for the same "no salary set" state. | [Device] (screenshots 08, 10) |
| VIS-042 | Payroll | Zero values (Absent 0, Leave 0) are drawn in alarm red. | [Device] (screenshot 09) |
| VIS-043 | Payroll | **Download slip** is offered when no salary is set; it opens an empty slip on the website. | [Device] |
| VIS-044 | Hours chart | Bars have no day labels, so you can't tell which bar is which day. | [Device] (screenshot 08) |
| VIS-045 | More menu, Profile, sign-in | "By Anoop Kumar / By JB Crownstone PVT LTD" credits in a staff-facing menu look unprofessional; move them to Profile → About. | [Device] (screenshot 11) |
| VIS-046 | Sign-out dialog | The native AlertDialog uses teal Material buttons, a colour not in the palette. | [Device] (screenshot 17) |
| VIS-047 | Live check-out tile | A lighter square box is drawn around the check-out icon. | [Device] (screenshot 04) |
| VIS-048 | Live | The screen re-renders every second during the 60 s cooldown and every 30 s otherwise (`index.tsx:80,96-99`). Only the clock text needs it. | [Code-V] |
| VIS-049 | `format.ts:5-33` | A new `Intl.DateTimeFormat` is built on every call. | [Code-A] |
| VIS-050 | `leave.tsx:44` | Falls back to the UTC date when the company date is missing (wrong day between 00:00 and 05:30 IST). | [Code-A] |
| VIS-051 | `UpdateContext.tsx:89-93`, `profile.tsx:37-38` | Says "Vision is up to date" when the check failed offline. | [Code-A] |
| VIS-052 | `index.tsx:199,639`; `attempt.ts:83,106` | A double tap, or overlapping background runs, can start two check-ins. The server dedupes by derivation, so the data stays right. | [Code-A] |
| VIS-053 | `attempt.ts:68` | The periodic task re-registers the geofence before checking that the company still has auto check-in on (`:70`). | [Code-A] |
| VIS-054 | `attempt.ts:124-130` | An offline background check-in schedules no "Forgot to check out?" reminder. | [Code-A] |
| VIS-055 | `scripts/new-signing-key.ps1:289` | Writes `gradle.properties` as ASCII, which breaks a non-ASCII keystore password. | [Code-A] |
| VIS-056 | APK signing | Signed with v2 only (no v3). This is fine for minSdk 24, but v3 is needed for **key rotation** later. | [APK] |

---

## What is done well (confirmed, keep it)

- **Security basics:**
  - The refresh and device tokens are in SecureStore (Keystore).
  - Nothing sensitive is logged; the bundle string scan finds no secrets and no development hosts.
  - Backup rules include only shared prefs and exclude `SecureStore`, so the outbox files aren't backed up. [APK]
- **Network:** No cleartext. There's no `usesCleartextTraffic` and no `networkSecurityConfig`, so with targetSdk 36 cleartext is refused. [APK]
- **Exported components:** Only `MainActivity` (launcher plus the `vision://` scheme) is exported without a permission. Every other exported component requires a system permission (`BIND_JOB_SERVICE`, `DUMP`, `c2dm.SEND`). [APK]
- **Signing:** Release key RSA-4096, SHA-256 `b553add5…3f1f74`, which matches `release-key.sha256`. The build script refuses a debug-signed release. [APK]
- **Punch integrity:**
  - `clientEventId` and `punchedAt` are fixed at the tap, and the server dedupes them.
  - The two-file outbox write survives a crash mid-write.
  - Refresh is single-flight, and an offline phone is never signed out. [Code-A]
- **Real-world behaviour on the device:**
  - The automatic check-in worked today (12:02 PM, inside the 55 m area).
  - Three cold starts produced no crash, and the session was kept across a process kill.
  - The sign-out confirmation works. [Device]
- **Static checks:** `tsc --noEmit` passes and ESLint passes with 0 warnings. [Run]
- **Copy:** The wording is plain and kind, with a clear "what to do next" in most refusals.

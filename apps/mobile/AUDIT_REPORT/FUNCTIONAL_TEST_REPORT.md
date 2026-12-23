# Functional test report

**Device:** realme RMX5108, Android 16 / API 36, 360×800 dp, font scale 1.0, gesture navigation, Wi-Fi on.
**Build:** the installed 1.0.2 (versionCode 3), identical to `dist/apk/vision-1.0.2.apk`.
**Account:** a real employee account on the production API, already checked in today by the app's
automatic check-in (12:02 PM).

**Rule followed:** nothing that writes data was tapped (check-out, leave, late reason, sign-out, update
install, reset password). Those items are **NOT TESTED**, not PASS.

## A. Static and build checks (run)

| Check | Result | Detail |
|---|---|---|
| `tsc --noEmit` (mobile) | **PASS** | exit 0, 9 s |
| ESLint `apps/mobile --max-warnings=0` | **PASS** | 0 problems |
| Unit / UI tests | **FAIL** | none exist (VIS-007) |
| APK signature (`apksigner verify`) | **PASS** | v2, 1 signer, SHA-256 `b553add5…3f1f74` = `release-key.sha256` |
| Source ↔ APK identity | **PASS** | dist APK = Gradle output (same SHA-256); no source file newer than the APK; current UI strings present in the Hermes bundle |
| Manifest review (`aapt2`) | done | see SECURITY_AUDIT.md |
| Bundle secrets scan | **PASS** | no keys, tokens or LAN/dev hosts (`localhost:8081` is React Native's own Metro default) |
| Gradle clean / debug / release rebuild | **NOT TESTED** | not rebuilt: the shipped release output was inspected instead; a rebuild needs about 6–8 GB RAM on a 14 GB PC that has had memory-exhaustion crashes |
| Android Lint (Gradle) | **NOT TESTED** | same reason; ESLint covers the JS |
| R8 / ProGuard | n/a | R8 is off (VIS-018) |
| `expo-doctor` | **NOT TESTED** | not re-run (DEVELOPMENT.md reports 20/20) |

## B. Feature checklist (device)

| # | Feature / element | Status | Evidence / note |
|---|---|---|---|
| 1 | App installed, version 1.0.2 (3) | PASS | `dumpsys package` |
| 2 | Cold start without crash (×3) | PASS | `am start -W`: COLD 409 / 350 / 356 ms to first frame; `logcat -b crash` empty |
| 3 | Session kept across a process kill | PASS | every cold start opened signed in |
| 4 | Automatic check-in (app or background) | PASS (result seen) | banner "Checked in automatically at 12:02 pm", the Attendance row "Today · 12:02 PM – still in"; the trigger itself wasn't watched |
| 5 | Stale auto-check-in banner clears | **FAIL** | still shown 29 min later (VIS-020) |
| 6 | Attendance: month list loads, scrolls, last row clears the tab bar | PASS | screenshots 01–02 |
| 7 | Attendance: previous/next month | NOT TESTED | not tapped |
| 8 | Live: "Where you are" distance and area | PASS | "16 m · Inside the allowed area · radius 55 m · ±5 m" |
| 9 | Live: CHECK IN disabled after check-in | PASS | uiautomator `enabled=false` |
| 10 | Live: disabled state readable as disabled | **FAIL** | the disabled tile looks active (VIS-022) |
| 11 | Live: CHECK OUT | NOT TESTED | writes data |
| 12 | Late-reason prompt | NOT TESTED | needs a late check-in |
| 13 | Dashboard loads (today, alerts, calendar, tiles, ring, hours, pay) | PASS | screenshots 05–08 |
| 14 | Dashboard attendance counts correct | **FAIL** | Present 5 / 7 of 7 vs 3 P + 2 H (VIS-002) |
| 15 | Dashboard calendar grid aligned | **FAIL** | VIS-021 |
| 16 | "Go and check out" goes to Live | NOT TESTED | not tapped |
| 17 | Payroll loads, empty-salary message | PASS | screenshot 09 |
| 18 | Payroll "Download slip" | NOT TESTED | opens the website |
| 19 | More menu opens, lists 7 items + Sign out | PASS | screenshot 11 |
| 20 | Sign-out asks for confirmation; Cancel keeps the session | PASS | triggered by a double tap on More (VIS-023); Cancel kept the session |
| 21 | Sign out completes and revokes | NOT TESTED | writes data |
| 22 | Rules screen | PASS | loads: days off, start 12:01 PM, half-day 12:15 PM, absent 6:00 PM, Asia/Kolkata |
| 23 | Holidays screen + year navigation | PASS (load) / NOT TESTED (navigation) | |
| 24 | Notifications screen | NOT TESTED | the capture during the faulty run showed the menu; not repeated |
| 25 | Leave screen loads, empty state | PASS | "You have not asked for leave yet." |
| 26 | Apply for leave (form, validation, submit) | NOT TESTED | writes data |
| 27 | Profile (details, version 1.0.2 build 3) | PASS | screenshot kept out of the report (personal data) |
| 28 | Check for updates | NOT TESTED | |
| 29 | Automatic check-in setup screen: steps reflect granted permissions | PASS | location "Done", notifications "Done" |
| 30 | Reset password | NOT TESTED | opens the website |
| 31 | Notification bell | NOT TESTED | |
| 32 | Pull to refresh | NOT TESTED | |
| 33 | Back navigation | NOT TESTED | |
| 34 | Offline check-in after an offline cold start | **FAIL (code)** | VIS-001; confirmed by reading code, not run (needs airplane mode) |
| 35 | Offline queue sends when back online | NOT TESTED | airplane mode not toggled on the owner's phone |
| 36 | Stalled network (captive portal) | NOT TESTED | VIS-003 predicts a hang |
| 37 | Permission denial flows | NOT TESTED | the permissions are granted on this phone; not revoked |
| 38 | Forced update / optional update card | NOT TESTED | needs a published newer build |
| 39 | Background → foreground (×2) | PASS | HOT 127 / 89 ms, state kept |
| 40 | Sign-in screen, pending screen | NOT TESTED | the account is signed in; code review only (appendix A §1.2–1.3) |

**Totals (section B):** 17 PASS · 5 FAIL (1 by code only) · 19 NOT TESTED · 0 BLOCKED. Item 23
counts once in each of PASS (load) and NOT TESTED (navigation).

## C. Runtime scenarios from the brief

| Scenario | Status |
|---|---|
| Installation | NOT TESTED (already installed; no reinstall on the owner's phone) |
| First launch | NOT TESTED (needs a fresh install) |
| App restart | PASS (items 2–3) |
| Background / foreground | PASS (item 39) |
| Network disconnection / slow network | NOT TESTED (items 34–36) |
| Permission denial | NOT TESTED |
| App termination | PASS (`am kill` ×4, recovered each time) |
| Recovery after failure | NOT TESTED |

## D. Regression testing

No baseline suite exists. FINAL_RELEASE_CHECKLIST.md lists the device checks to repeat after each
fix; VIS-007 adds the unit-level guard.

## E. How to reproduce

- The screenshot and UI-dump helper used here is a 15-line bash script around `adb exec-out screencap` and `uiautomator dump`. Every tap avoided write actions.
- **Lesson from this audit:** a tap sent while the More sheet was already open landed on SIGN OUT. Always dump the UI and check the screen state before tapping.

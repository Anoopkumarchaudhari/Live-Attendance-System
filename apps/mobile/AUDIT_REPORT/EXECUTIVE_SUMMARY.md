# Executive summary: Vision 1.0.2 (build 3)

**Verdict: REJECTED for release to the whole workforce.** The path back is short: the Phase 1 fixes are
mostly small (S) changes.

## What was reviewed

| | |
|---|---|
| App | Vision, `in.vision303.attendance`, versionName 1.0.2, versionCode 3 |
| Stack | React Native 0.88 + Expo SDK 58 (Expo Router, Hermes), TypeScript strict. **Not a native Kotlin app**: there are no Activities, Fragments, ViewModels or XML layouts of its own, so those parts of the brief were mapped to their React Native equivalents. |
| Distribution | A sideloaded `.apk` from the company's own server with in-app "Update now". **Not on Google Play.** |
| Source | `apps/mobile` at commit `e36c2d0`, about 10,000 lines of TS/TSX in 54 files |
| APK | `dist/apk/vision-1.0.2.apk`, 55.8 MB, SHA-256 `56cd9ca8…bf32`. Identical to the Gradle release output; no source file is newer, so **source and APK match**. |
| Device | realme RMX5108, Android 16 (API 36), 360×800 dp, with 1.0.2 installed and signed in as a real employee account |
| Load assumed | The product goal of **100,000+ employees** on one API |

## Verdict in one paragraph

The core idea works on a real phone. Automatic check-in recorded today's arrival at 12:02 with no tap.
Every screen loads, three cold starts produced no crash, and the session survives a process kill. Security
basics are sound: tokens are in Keystore, there's no cleartext, exports are tight and the release signing
key is checked.

But the app fails at the job it exists for in one common situation. **Opened with no signal, it hides the
Check-in button while telling the person they can check in** (VIS-001). It also **shows wrong attendance
figures**: every half day is counted twice on the Dashboard (VIS-002, seen on the device). There are
**no automated tests**, and its polling would put about 1,900 requests per second on the API at the target
scale even with every phone idle (VIS-004/005). A reviewer can't approve an attendance app that can block
check-in and misstate attendance.

## Scores (out of 10)

| Category | Score | Why, in short |
|---|---:|---|
| UI/UX | 6 | Clear, kind copy and a consistent website look. But the header eats 22 % of every screen, the disabled tile looks active, notices push Check in down, and data goes stale between tabs |
| Typography | 5 | One deliberate type pair (Barlow / Barlow Condensed), but 21 hardcoded sizes with no scale, and text down to 9 sp |
| Spacing and layout | 6 | Generous and mostly even, but no spacing tokens for cards and a misaligned calendar grid |
| Design system | 5 | Theme colour tokens exist, but there are 11 hardcoded colours, the Card is rebuilt about 8 times, there are contrast failures, and Absent and Leave share a colour |
| Functionality | 5 | Auto check-in, history, payroll and rules work. Offline cold start is broken, the counts are wrong, stale data, a hang-forever network layer |
| Architecture | 6 | Sensible module split (api / session / punch / auto / update). Two god components and duplicated punch logic |
| Code quality | 6 | Strict TS and lint-clean, with unusually good "why" comments. But responses are cast instead of validated, and there are swallowed errors in setup |
| Performance | 5 | Measured: 0.35–0.41 s to first frame, but about 3 s blank and ≤ 6 s to content; 184 MB PSS; 7.9 % janky frames; a 55.8 MB APK with R8 off |
| Security | 7 | Strong token handling, backup rules and exports. The update accepts any URL, extra permissions, a free DNS host, no pinning |
| Accessibility | 3 | Unlabelled inputs, nothing announced, 9–11 sp text, contrast failures, targets under 48 dp |
| Compatibility | 4 | Only one phone tested. Portrait-locked, no tablet layout, font scaling and other densities not tested on a device, no keyboard avoidance |
| Testing quality | 1 | Zero tests. Several phases' "done when on a phone" criteria are still unchecked in DEVELOPMENT.md |
| Production readiness | 4 | Signing, versioning and update rails are good. The blockers above, no splash, no privacy notice |

**No overall average is given.** One CRITICAL and ten HIGH issues block release regardless of the other
scores.

## Critical and high issues

| ID | Sev | Issue | Evidence |
|---|---|---|---|
| VIS-001 | CRITICAL | A cold start with no signal hides Check in while saying "you can still check in" | Code, confirmed |
| VIS-002 | HIGH | The Dashboard double-counts half days ("Present 5, 7 of 7" for 3 P + 2 H) | **Device** and code |
| VIS-003 | HIGH | No network timeout: a punch, the outbox or sign-out can hang forever | Code |
| VIS-004 | HIGH | Notices polled every 60 s even in the background, about 1,667 req/s at 100k | Code |
| VIS-005 | HIGH | The background task calls the API every 15 min, 24/7, before its cheap checks, about 222 req/s | Code |
| VIS-006 | HIGH | Tabs never reload on focus: Dashboard says "not checked in" after a check-in | Code |
| VIS-007 | HIGH | No automated tests | Repo |
| VIS-008 | HIGH | Inputs are unlabelled for TalkBack, and no result is ever announced | Code |
| VIS-009 | HIGH | Banners push the punch tiles and the punch result off-screen | **Device** and code |
| VIS-010 | HIGH | Text down to 9 sp | Code and device |
| VIS-011 | HIGH (potential) | No keyboard avoidance: the late-reason Submit may be under the keyboard | Code |

## Fix first (in this order)

1. **VIS-001**: keep the last attendance response on the phone and always draw the punch tiles.
2. **VIS-002**: one-line fix in the app *and* the website (`presentDays` already includes half days).
3. **VIS-003**: a 20 s request timeout in `api()`.
4. **VIS-006**: reload on focus in `useApiData`.
5. **VIS-004 / VIS-005**: poll only in the foreground with jitter; do the background task's local checks first.
6. **VIS-007**: unit tests for `outbox`, `today`, `window` and `errors` before touching them.
7. **VIS-008 / VIS-010 / VIS-009**: labels and live regions, a 12 sp minimum, the punch card first.

Then rebuild, install over 1.0.2 on the test phone, and re-run FINAL_RELEASE_CHECKLIST.md.

## Report files

| File | Contents |
|---|---|
| APPLICATION_STRUCTURE_AUDIT.md | Map, architecture, dependencies, build and manifest |
| UI_UX_REVIEW.md | Every screen, on the device and in code |
| TYPOGRAPHY_AND_SPACING_AUDIT.md | Type and spacing inventory, proposed tokens |
| FUNCTIONAL_TEST_REPORT.md | Feature checklist: PASS / FAIL / NOT TESTED |
| PERFORMANCE_AUDIT.md | Measured on the device vs inferred |
| SECURITY_AUDIT.md | Manifest, storage, network, update path |
| ACCESSIBILITY_AUDIT.md | TalkBack, targets, contrast |
| ANDROID_COMPATIBILITY_REPORT.md | SDK levels, screens, what wasn't tested |
| ISSUE_REGISTER.md | All 56 issues with evidence, fix, effort, check |
| PRODUCTION_REJECTION_REPORT.md | The reviewer's decision |
| IMPROVEMENT_ROADMAP.md | Phases 1–8 |
| FINAL_RELEASE_CHECKLIST.md | Gate for 1.0.3 |
| appendix/ | Full code-review notes (UI and logic), contrast ratios, the merged manifest |
| screenshots/ | 17 device screenshots (the Profile screen is left out: it shows an email and the company code) |

## Limits of this audit

- **One device only.** There's no emulator in the SDK (the `emulator` package isn't installed), and no other phones or tablets were available.
- **Nothing that writes data was triggered** on the production account: no check-out, leave application, late reason, sign-out or update install.
- **System settings were not changed** on the personal phone: font scale, dark mode, airplane mode.
- **Not run:** Gradle rebuild, Android Lint, Macrobenchmark. See FUNCTIONAL_TEST_REPORT.md.
- **Parts of the findings come from two code-review passes** (tagged [Code-A]). The CRITICAL and HIGH ones were re-checked by the lead auditor in the code ([Code-V]).

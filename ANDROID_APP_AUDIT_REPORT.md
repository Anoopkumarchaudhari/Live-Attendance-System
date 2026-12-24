# Android app audit: Vision 1.0.8 (build 9)

| | |
|---|---|
| Audit date | 24 December 2026 |
| App | Vision, `in.vision303.attendance`, the employee attendance app |
| Source | `apps/mobile` at commit `9ba251c` (no app changes since the 1.0.8 commit `124182d`) |
| Build inspected | `apps/mobile/dist/apk/vision-1.0.8.apk`, 53.9 MiB |
| Source modified | None. This report is the only file added to the project |

Paths are relative to `apps/mobile/` unless they start with `apps/`. `index.tsx` alone means `app/(tabs)/index.tsx`.

## How to read the evidence

| Tag | Meaning |
|---|---|
| **[Run]** | Reproduced by running the app's own modules in Node with the phone's native APIs and the network replaced by stand-ins |
| **[Code]** | The code path was read from start to end. Not seen on a phone |
| **[APK]** | Read from the built APK or merged manifest |
| **[Phone]** | Read from the connected phone without opening the app |
| **[Live]** | Read from the production server's public addresses |
| **[Likely]** | A risk that follows from the code but needs a phone to confirm |

---

## 1. Executive summary

**Verdict: READY AFTER CRITICAL FIXES** for distribution from the company's own server. Build 1.0.8 should not be rolled out as it stands. **It is not ready for Google Play**, where three parts of it conflict with written policy (section 13).

The app is well organised, strictly typed and carefully commented. Its sign-in tokens are stored properly, its release signing is checked, and no crash was recorded on the test phone. The problems are in less common paths, which have no automated tests.

The six problems to fix first:

1. **"Forgot password" does not work from the sign-in screen.** It fails with "Sign in to continue." and no request reaches the server (A-01).
2. **Offline punches can be lost.** Unless automatic check-in is on, a saved punch is sent only while the app is open, and is abandoned after 23 hours. The app tells the person it "sends when you have signal" (A-02).
3. **The privacy policy is wrong about this app.** It says the service "has no background location capability". The app has it. The app also has no privacy link and does not explain background location before asking for it (A-03).
4. **Automatic check-in can record an arrival from outside the office area** (A-04).
5. **If the phone's GPS returns an error, Check in does nothing and says nothing** (A-05).
6. **A night-shift worker who opens the app offline after midnight cannot check out** (A-06).

Most P0 fixes are small. A-02 is medium.

| Severity | Issues |
|---|---:|
| Critical | 3 |
| High | 9 |
| Medium | 13 |
| Low | 12 |
| **Total** | **37** |

### Scope note

The brief assumes a native Kotlin app. Vision is **React Native 0.88 with Expo SDK 58, in TypeScript**. It has no hand-written Kotlin, Activities, Fragments, ViewModels, XML layouts, Compose UI or Room database. Those items were mapped to their equivalents here: screens, hooks, contexts and JSON files.

### Compared with the 23 December audit

`AUDIT_REPORT/` covers version 1.0.2. Its critical issue and most of its high ones are fixed in the 1.0.8 code. Still open from its critical and high list: no tests, background network load, and messages above the punch buttons. The forgot-password fault is new: the in-app reset arrived with 1.0.8.

---

## 2. Overall app quality score: 56 / 100

The score is a weighted judgement, not a measurement.

| Area | Weight | Score | Main reason |
|---|---:|---:|---|
| Functionality | 20 | 55 | Everyday paths are sound; password recovery is broken and face check-in is missing |
| Reliability and offline use | 15 | 50 | Careful queue design, but punches expire and night shifts fail |
| Security | 12 | 72 | Good token storage and signing; phone time and location are trusted |
| UI and UX | 12 | 72 | Consistent look and clear wording; messages push the main buttons down |
| Code quality | 10 | 75 | Strict types, clean lint, good comments; one very large screen |
| Privacy | 8 | 30 | False policy statement, no link, no explanation |
| Performance | 8 | 68 | Smooth on the test phone; needless background and resume traffic |
| Testing | 8 | 15 | No automated tests for the app |
| Accessibility | 4 | 65 | Labels and contrast much improved; charts and calendars are not described |
| Compatibility | 3 | 50 | One phone model observed |

---

## 3. Project architecture review

| Layer | Implementation | Assessment |
|---|---|---|
| Entry | `index.ts` loads the background tasks, then the router | Correct: the tasks must exist before a screen-less start |
| Navigation | Expo Router; `Stack.Protected` guards in `app/_layout.tsx` | Good: session state decides which screens exist |
| State | React contexts for session, update and shell; a hook per request | Proportionate for this size |
| Network | `src/api/client.ts`: one wrapper, 20 s timeout, one shared token refresh | Good |
| Offline queue | `src/punch/outbox.ts`: two JSON files written in turn | Strong design; see A-02, A-12, A-15 |
| Background | `src/auto/`: geofence plus a 15-minute periodic task | Works around Android limits sensibly; see A-04, A-13, A-14 |
| Storage | Secure storage for the session; app-private JSON for the queue and last day | Appropriate. No database |
| Shared contract | Zod schemas from `packages/shared` | Used for sign-in, versions and forms, but most responses are only cast (A-28) |
| Native project | Generated by `expo prebuild`, with four config plugins | Good: nothing is hand-edited |
| Over-the-air updates | None | Every fix needs a new APK |

The app has 56 source files and about 7,700 lines. `index.tsx` is the outlier at 999 lines, holding the punch flow, sheets, GPS card and layout.

---

## 4. Screen-by-screen review

Twenty surfaces were reviewed in code: 16 screens or full-screen states and 4 sheets. **None was opened on the phone for this audit** (section 11 explains why). Visual remarks come from the layout code, computed contrast, and the older 1.0.2 screenshots for structure only.

| # | Screen | Purpose | Condition | Main issues |
|---|---|---|---|---|
| 1 | Opening | Launch animation | Good; respects reduced motion | Can stay forever if secure storage fails (A-18) |
| 2 | Sign in | Email and password | Good | – |
| 3 | Sign in: reset mode | Password recovery | **Broken** | A-01 |
| 4 | Waiting for approval | Pending account | Good | – |
| 5 | No connection | No signal and no saved account | Good; has Try again | – |
| 6 | Please update | Forced update | Good; has a website way out | Stops the offline queue (A-19) |
| 7 | Live | Check in and out | Strong core, several failures around it | A-02, A-05, A-06, A-10, A-16, A-17 |
| 8 | Dashboard | Month summary | Good | Chart has no labels or description (A-23) |
| 9 | Attendance | Month list and calendar | Good | A-09; calendar not described (A-23) |
| 10 | Payroll | Pay and slip | Good layout | Can show another month's figures (A-09); slip offered with no salary set |
| 11 | Rules | Company rules | Good | – |
| 12 | Holidays | Year list | Good | Past rows too faint, 2.66:1 (A-24) |
| 13 | Notifications | Company notices | Good | Badge stays after reading (A-25) |
| 14 | Leave | Apply and track | Works | No withdraw or balance (A-26); next year's holidays not marked (A-27) |
| 15 | Profile | Details, app, sign out | Good | Says "Up to date" when offline (A-21) |
| 16 | Automatic check-in | Set-up | Compact | No explanation before asking for background location (A-03) |
| 17 | Reset password (from More) | Change password while signed in | Good | – |
| 18 | More sheet | Menu | Good | Not scrollable (A-22) |
| 19 | Reason sheet (late, or change) | Explain lateness | Good; checks input first | Not scrollable, no bottom inset (A-22) |
| 20 | Leaving-time sheet | Missed check-out | Good: buttons, no typing | Same (A-22) |

---

## 5. Feature-by-feature functional audit

Status meanings:

- **Verified (run)**: the logic was executed here and behaved correctly.
- **Verified (code)**: read end to end with no fault found. Not seen on a phone.
- **Partial**: works, with a confirmed fault.
- **Not working**: confirmed broken.
- **Not tested** and **Cannot be verified**: no claim is made.

| # | Feature | Status | Notes |
|---|---|---|---|
| 1 | Sign in | Verified (code) | Response validated; readable errors |
| 2 | Show or hide password | Verified (code) | – |
| 3 | Forgot password, signed out | **Not working** | A-01 [Run] |
| 4 | Reset password, signed in | Verified (code) | – |
| 5 | Stay signed in, token refresh | Verified (code) | The server re-issues the same session, so a lost reply does not sign anyone out |
| 6 | Sign out | Partial | A race can leave a token on the phone (A-20) |
| 7 | Pending approval | Verified (code) | – |
| 8 | Check in with GPS | Partial | A-05, A-11 |
| 9 | Check out with confirmation | Partial | A-05, A-11 |
| 10 | 60-second wait before check-out | Verified (code) | – |
| 11 | Late reason at check-in | Verified (code) | Same punch is re-sent with the reason |
| 12 | Change today's late reason | Verified (code) | – |
| 13 | Office Wi-Fi quick punch | Verified (code) | Router trust is decided by the server |
| 14 | Automatic check-in, app open | Partial | One failed try uses up the day (A-14) |
| 15 | Automatic check-in, app closed | Partial | A-04, A-14 [Run] |
| 16 | Automatic check-in set-up | Partial | A-03; buttons can stay busy after an error |
| 17 | Offline punch, day shift | Partial | Saved and shown; lost after 23 hours (A-02) |
| 18 | Offline punch, night shift | **Not working** after midnight | A-06 [Run] |
| 19 | Queue order and late-reason hold | Verified (code) | – |
| 20 | Refused queued punch | Partial | 403 refusals are hidden (A-12) |
| 21 | Where-you-are card | Verified (code) | Runs only while visible |
| 22 | Missed check-out report | Verified (code) | – |
| 23 | "Forgot to check out?" reminder | Partial | Not scheduled after an offline automatic check-in until the app is opened |
| 24 | Important notice on Live | Verified (code) | – |
| 25 | Notifications list and read receipts | Partial | A-25 |
| 26 | Dashboard figures | Verified (code) | The half-day double count is fixed |
| 27 | Attendance list | Partial | A-09 |
| 28 | Attendance calendar | Partial | A-09, A-23 |
| 29 | Payroll figures | Partial | A-09 |
| 30 | Salary slip | Verified (code) | Values escaped; opens the print screen rather than downloading |
| 31 | Rules | Verified (code) | – |
| 32 | Holidays | Verified (code) | – |
| 33 | Apply for leave | Verified (code) | Uses the shared validation |
| 34 | Leave history | Verified (code) | – |
| 35 | Edit own details | Verified (code) | – |
| 36 | Photo status and change request | Verified (code) | Adding a photo is on the website |
| 37 | Check for updates | Partial | A-21 |
| 38 | Download and install update | Not tested | No release is published in production, so there is nothing to update to [Live] |
| 39 | Forced update | Partial | A-19 |
| 40 | Face check-in | **Not built** | Sends people to the website (A-29) |
| 41 | Card-only companies | Partial | Punch buttons can appear if the rules have not loaded (A-16) |
| 42 | Geofence timing and vendor battery limits | Cannot be verified | Needs field use on several phone makes |

**Totals:** 42 features. 21 verified by code, 16 partial, 2 not working, 1 not built, 1 not tested, 1 cannot be verified.

---

## 6. UI/UX review

**What works, with evidence**

- One visual language: dark bronze frame, cream page, gold for actions.
- Every status uses a letter or icon as well as a colour (`src/ui/status.ts`, `components.tsx:211`).
- Error text says what to do next.
- Check in and Check out are both always drawn, so buttons do not move under the thumb.
- Two animations only, both off when the phone asks for less motion.

**What does not**

| Issue | Evidence | ID |
|---|---|---|
| Up to six kinds of message appear above the punch buttons, including the result of the punch itself | `index.tsx:396-462` | A-10 |
| "Offline" stays on screen after the connection returns, until restart | `SessionContext.tsx:62`, `index.tsx:104` | A-17 |
| Changing month shows the old month's figures under the new title while loading, or after an error | `payroll.tsx:49,85` | A-09 |
| The same person can have different initials in the header and on Profile: "Anoop Kumar Chaudhari" gives AC and AK | `shell.tsx:104`, `profile.tsx:81-86` | A-31 |
| Card edges are almost invisible (1.19:1), and card and page nearly match (1.06:1) | Computed | A-24 |
| "Download slip" opens a print dialog; saving a PDF is a further choice inside it | `src/payroll/slip.ts:88` | A-30 |
| English only, for a largely non-technical workforce | No translation layer | A-32 |

**Dark theme:** none. The app is fixed to light (`app.config.ts:30`). This is a deliberate choice, not a defect.

---

## 7. Typography and design system review

| Topic | Finding |
|---|---|
| Font | Inter in four weights, bundled. A good choice for figures |
| Smallest text | 12 sp. The 9–11 sp text from 1.0.2 is gone |
| Sizes in use | 16 different sizes, from 12 to 40, typed in place; no named scale |
| Font scaling | Follows the phone's setting. Fixed-height parts (tiles 92, calendar cells 48, pills 26) may clip at large sizes [Likely] |
| Spacing | A six-step scale exists, but many screens use 10 and 14 directly |
| Corners | About 20 different radius values. `14` is typed 18 times and is not a token |
| Colours | Centralised in `theme.ts` |
| Unused tokens | `danger`, `checkout`, `display`, `displaySemi`, `mono` |
| Stale comments | Several still describe a "navy" header and "light sheet" |

**Contrast, computed from `theme.ts`** (WCAG AA needs 4.5:1 for text, 3:1 for controls)

| Pair | Ratio | Result |
|---|---:|---|
| Main, secondary and small text on the page | 15.1, 7.5, 6.2 | Pass |
| Gold text on the page | 5.4 | Pass |
| Text on Check in and Check out | 6.0, 6.7 | Pass |
| Error, info and warning banners | 4.8, 4.8, 5.9 | Pass |
| Success banner | 4.49 | Fails by a hair |
| Past holiday rows, small text | 2.66 | **Fail** |
| Gold focus ring on a field | 2.14 | **Below 3:1** |

**Recommendation:** keep the Golden identity. Add named text sizes (12, 13, 15, 17, 22, 28, 40) and a `card` radius of 14, then move the repeated card style into the existing `Card` and `Group`. This is tidying, not a redesign.

---

## 8. Code quality review

| Check | Result |
|---|---|
| Strict TypeScript | Clean |
| ESLint, no warnings allowed | Clean |
| Leftover console logging | None |
| Comments | Unusually good: they explain why |
| Very large file | `index.tsx`, 999 lines. `deliver` and `punch` carry the riskiest logic and cannot be tested in place |
| Duplicated logic | Distance formula (`attempt.ts:172`, `useLiveFix.ts:112`), month helpers (`Calendar.tsx:102`, `components.tsx:291`), initials, card styles |
| Error handling | Mostly thorough. The gap is `punch()` (A-05) |
| Memory and lifecycle | Listeners and timers are all removed. No leak found in the code; no profiler was run |
| Concurrency | Three ordering faults: A-09, A-15, A-20 |
| Deprecated APIs | `expo-file-system/legacy` in three files |
| Documentation | `DEVELOPMENT.md` is out of date on fonts, colours, the start screen and "says plainly that location is used only on arrival" |

---

## 9. Security and privacy audit

No claim is made that the app is secure. This was a code, manifest and package review, not a penetration test.

### Findings by severity

| Severity | ID | Finding |
|---|---|---|
| Critical | A-03 | False privacy statement; no disclosure for background location |
| High | A-11 | Punch time and location come from the phone, with no check or flag |
| Medium | A-08 | Production depends on a free DuckDNS name |
| Medium | A-15 | A person's queued punch can be sent as the next person |
| Medium | A-20 | A sign-out race can leave a working token on the phone |
| Low | A-34 | Unused permissions pulled in by libraries |
| Low | A-35 | Last day's attendance stays on the phone after sign-out |
| Informational | – | No certificate pinning, no root detection, and pay screens can be screenshotted. Reasonable for this kind of app |

### Area by area

| Area | Result | Evidence |
|---|---|---|
| Keys and secrets in the app | None found in source | [Code] |
| Refresh and device tokens | In Android Keystore-backed storage | `src/session/storage.ts` |
| Access token | Memory only, 15 minutes | `src/api/client.ts:28` |
| HTTPS | Default address is HTTPS; no cleartext exception in the manifest | [APK] |
| Backup | `allowBackup` is on, but only shared preferences are included, and secure storage is excluded. The punch queue is not backed up | Library backup rules |
| Exported components | `MainActivity` plus four library components. None written by this project | [APK] |
| Deep links | `vision://` opens screens only; the session guards still apply | [Code] |
| WebView | None in the app's own code. The slip uses Android's print renderer, with values escaped | `slip.ts:24` |
| Update file | MD5 catches a broken download. Android's signature check is what blocks a forged one | `install.ts:20-29` |
| Signing | RSA 4096, v2 scheme; matches the recorded fingerprint | [APK] |
| Sensitive logging | None | [Code] |
| Code shrinking | Off on purpose, after it crashed the first build. The code is easy to read once unpacked | `plugins/withoutCodeShrinking.js` |
| Dependencies | 23 advisories on the app's dependency tree: 1 critical, 11 high, 11 moderate | `pnpm audit --prod` |

**About those 23 advisories:** most, including the critical one (`cross-spawn`), are in build and development tools. The rest are in SVG styling helpers (`css-what`, `domutils`). Searches for `cross-spawn` and for two `domutils` functions found nothing in the built bundle, and the app's own code does not use the SVG styling entry point. They matter for the build PC more than for phones.

---

## 10. Performance audit

**Measured on the phone** (realme RMX5108, Android 16), read from its records of recent real use:

| Measure | Value |
|---|---|
| Frames | 776, of which 6.3 % janky |
| Frame time | 8 ms median, 12 ms at 95 %, 19 ms at 99 % |
| Memory in the background | 86 MB PSS |
| Recorded process exits | 13: 11 by the system, 2 by the user, **0 crashes and 0 freezes** |

Launch time was not measured, because the app was not opened.

**Built size:** 53.9 MiB APK; 28 MB of uncompressed Java code because shrinking is off; 3 MB JavaScript.

| Opportunity | Evidence | Gain |
|---|---|---|
| Every 15 minutes, day and night, the periodic task renews the session and reads the rules before checking the time | `attempt.ts:61-71` | At 100,000 phones, about 220 requests a second for nothing (A-13) |
| Each return to the app reads notices twice, plus attendance and rules, even on another tab | `shell.tsx:52`, `index.tsx:352` | Fewer requests at the 09:00 peak (A-33) |
| The profile is read by both the header and Profile | `shell.tsx:78`, `profile.tsx:45` | One request saved |
| High-accuracy GPS plus a check every second while Live is open | `useLiveFix.ts:56,82` | Some battery; stops when the screen is left |
| Lists are drawn in full | `attendance.tsx:43` | No action: at most 31 rows |

---

## 11. Testing and QA results

### Existing tests

**The app has none**: no unit, integration, navigation or UI tests. CI lints and type-checks it. The API has tests for the app's sign-in, releases and office Wi-Fi.

### Commands run for this audit

| Command | Result |
|---|---|
| `npx tsc --noEmit` | **Pass** |
| `npx eslint apps/mobile --max-warnings 0` | **Pass** |
| `npx expo export --platform android` (to a temporary folder) | **Pass**, 3.8 MB bundle |
| `npx expo-doctor` | **Fail**, 19 of 20. Five Expo packages are one patch behind |
| `npx expo install --check` | **Fail**, same five packages |
| `pnpm audit --prod` | **Fail**, 90 advisories in the whole repository, 23 on the app's tree |
| `gradlew :app:lintRelease` | **Fail**: 1 error (A-37) and 38 warnings, mostly about launcher icons. No crash risk was reported |
| `vitest`, 7 API files that need no Docker | **Pass**, 176 tests |
| `vitest`, 4 website files related to the app | **Pass**, 53 tests |
| `apksigner verify`, `zipalign -c -P 16` | **Pass**; the signer matches and 16 KB page alignment is correct |
| Fault scripts against the app's own modules | 10 suspected faults reproduced: A-01, A-02, A-04, A-05, A-06, A-11, A-12, A-14, A-15 and A-20 |

The 229 passing tests cover the server and website, **not the app's own code**.

### Not executed

| What | Why |
|---|---|
| Opening any screen on the phone | It is a real staff phone. Opening Vision on office Wi-Fi can record a real check-in |
| Real punches, leave requests, sign-out | They would change production records |
| 27 API test files, including the app's sign-in tests | They need Docker, which was not running |
| New release build | The existing 1.0.8 APK already matches the source |
| Android emulator tests | No emulator is installed |
| Airplane mode, permission refusal, large text, TalkBack | They need a test phone and a test account |
| Launch time and battery profiling | Same |

---

## 12. Android compatibility review

| Item | Value | Assessment |
|---|---|---|
| Minimum Android | 7.0 (API 24) | Broad. Untested below Android 16 |
| Target | API 36 | Current |
| Processors | arm64-v8a, armeabi-v7a | All ordinary phones; no Intel devices |
| 16 KB memory pages | Aligned | Good |
| Edge-to-edge | On | The header and tabs allow for it; bottom sheets do not (A-22) |
| Predictive back | Turned off | Allowed; the app misses the system back animation |
| Orientation | Portrait | **Ignored on Android 16 for screens 600 dp and wider.** Tablets and foldables can rotate, and no layout has a maximum width [Likely] |
| Notifications, Android 13+ | Asked in context | Good |
| Background location, Android 11+ | Sent to the settings page | Correct flow, no explanation (A-03) |
| Xiaomi, Vivo, Oppo, Samsung battery limits | A tip per maker | Helpful; unproven |

---

## 13. Google Play readiness assessment

The app is currently planned for direct download, so these rules bind only if it goes on Play.

### Actual conflicts with written policy

| Policy | Conflict |
|---|---|
| [Device and Network Abuse](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en) | An app from Play may not update itself by any other route. Vision's "Update now" does exactly that |
| [REQUEST_INSTALL_PACKAGES](https://support.google.com/googleplay/android-developer/answer/12085295?hl=en) | The permission may not be used for self-updates |
| [Background location](https://support.google.com/googleplay/android-developer/answer/9799150?hl=en) and [User Data](https://support.google.com/googleplay/android-developer/answer/10144311?hl=en) | Needs a clear in-app disclosure before the request and an accurate privacy policy inside the app. All three are missing |

### Paperwork still to do

- Background location declaration and demonstration video.
- Data safety form, covering precise location, Wi-Fi details, pay and contact data.
- An app bundle; the project builds only an APK.
- A test account for reviewers.

### Hypothetical risks

- **Account deletion.** "Join your company" opens the website. A reviewer might treat that as creating an account in the app, which brings deletion rules with it.
- **Low functionality for some users.** Face-check companies are sent to the website.

### Outside Play

[Android developer verification](https://developer.android.com/developer-verification) began in four countries on 30 September 2026, with a wider rollout planned for 2027. It covers directly installed apps. Register the app before it reaches India.

---

## 14. Critical bugs and issues

### Critical

**A-01 · "Forgot password" never works when signed out** [Run]
- `src/ui/PasswordReset.tsx:38,44` calls `api()`, which first renews the session. With nobody signed in it stops there: "Sign in to continue.", with zero requests sent.
- The same call through `publicApi()` worked in the test.
- The people who need this feature are exactly those it fails for.

**A-02 · Offline punches are lost if the app is not reopened within 23 hours** [Run]
- `src/punch/useOutbox.ts:17-22` sends the queue only while the app is open. `src/punch/outbox.ts:52,212` abandons anything older than 23 hours.
- Example: an offline check-out on Friday evening, with the app next opened on Monday. It was never sent and is marked too old.
- `index.tsx:151` says "it sends when you have signal", so nobody knows to reopen the app.
- People with automatic check-in on are largely covered, because the periodic task sends the queue.

**A-03 · The privacy statement is false and background location is not explained** [Code]
- `apps/web/app/(marketing)/privacy/page.tsx:44`: "the Service has no background location capability."
- `app.config.ts:56` requests it and `src/auto/registration.ts` uses it. The policy page also does not mention the Wi-Fi name and router address sent with punches.
- There is no privacy link in the app, and `auto-checkin.tsx` asks for "Location · all the time" without saying why.
- Take legal advice on the policy wording.

### High

| ID | Issue | Evidence |
|---|---|---|
| A-04 | **Arrival geofence can check someone in from outside the office.** The wake-up circle is at least 100 m. The periodic path checks the real area first; the arrival path does not. "Outside" is only flagged by default, so the punch is accepted. In the test, a phone 90 m from a 30 m area was checked in | `attempt.ts:100-107`, `registration.ts:31` [Run] |
| A-05 | **A GPS error makes the button do nothing.** The location call can throw, and `punch()` has no `catch`. A failed queue write (full storage) is lost the same way | `location.ts:67`, `index.tsx:225-271` [Run for the throw, Code for the screen] |
| A-06 | **Night shift offline after midnight shows "Not started".** The open shift is discarded because the date changed, so Check out is disabled and Check in is offered | `src/punch/lastDay.ts:33-42`, `today.ts:86` [Run] |
| A-07 | **No automated tests** for code that decides pay-related records | Repository |
| A-09 | **Wrong month under the right title.** Answers are not matched to the month asked for, so a slow one can overwrite a newer one. This includes pay | `src/api/useApiData.ts:25-39` [Code] |
| A-11 | **Phone time and location are trusted.** Any time within 24 hours is accepted without a flag, so changing the phone's clock changes the recorded arrival. Android's mock-location mark is not read. An ordinary punch is also dated after the GPS wait, not at the tap: up to 20 s late, or longer with a permission prompt | `apps/api/src/routes/attendance.routes.ts:160-168`, `punch.ts:42`, `index.tsx:235-253` [Run for the delay, Code for the rest] |
| A-12 | **A permanently refused punch blocks the queue.** A 403 such as "card only" is retried for 23 hours. The reason is hidden and later punches wait behind it | `src/api/errors.ts:54` [Run] |
| A-29 | **Face-check companies cannot use the app to punch** | `today.ts:148`, `index.tsx:471` [Code] |
| A-36 | **Crashes would go unseen.** No error screen and no crash reporting, and direct distribution gives no Play crash data | No match in source [Code] |

---

## 15. Missing features and incomplete work

| Item | State |
|---|---|
| Face check-in | Planned as phase 3b, not started |
| First published release | The server lists none, and the 1.0.8 download address returns 404 [Live] |
| In-app update | Built, never exercised against a published release |
| Push notifications | Deferred; leave decisions are seen only on opening the app |
| Leave: withdraw a request, see the balance, half days | Not in the app |
| Adding or changing the photo | Website only |
| Joining a company | Website only |
| Hindi or other languages | None |
| Phone checks listed in `DEVELOPMENT.md` | Still unticked |

---

## 16. Recommended improvements

### Remaining issues, medium and low

| ID | Severity | Issue | Evidence |
|---|---|---|---|
| A-08 | Medium | A free DuckDNS name is built into every installed app; losing it cuts off every phone | `app.config.ts:131` |
| A-10 | Medium | Messages push the punch buttons and result down | `index.tsx:396-462` |
| A-13 | Medium | Background task calls the server before its cheap checks | `attempt.ts:61-71` |
| A-14 | Medium | One server error uses up the day's automatic check-in, with no notification | `attempt.ts:106,139` [Run] |
| A-15 | Medium | If the next person signs in while a queue is being sent, the rest goes under their account. Rare, and wrong when it happens | `outbox.ts:201-223` [Run] |
| A-16 | Medium | Without loaded rules, punch buttons appear even for card-only or face companies | `index.tsx:380` |
| A-17 | Medium | "Offline" stays after the connection returns | `SessionContext.tsx:62` |
| A-18 | Medium | A secure-storage error at launch leaves the opening animation running forever | `SessionContext.tsx:39-43` [Likely] |
| A-19 | Medium | The forced-update screen stops queued punches being sent | `app/_layout.tsx:36` |
| A-20 | Medium | A session renewal finishing after sign-out saves the token again. Harmless if the server received the sign-out | `client.ts:159-161` [Run] |
| A-21 | Low | "Up to date" is shown when the check failed | `UpdateContext.tsx:89-93`, `profile.tsx:68` |
| A-22 | Medium | Sheets do not scroll, and two leave no room for Android's navigation bar | `sheets.tsx:9-26,192`, `shell.tsx:301` [Likely] |
| A-23 | Medium | Calendar days and the hours chart have no spoken description; the leave calendar reads raw dates and "‹" | `MonthCalendar.tsx:72`, `dashboard.tsx:349`, `Calendar.tsx:61,83` |
| A-24 | Low | Faint past holidays, focus ring and card edges | Section 7 |
| A-25 | Low | The bell badge stays for up to five minutes after reading | `announcements.tsx:20-29` |
| A-26 | Low | Leave cannot be withdrawn and no balance is shown | `leave.tsx` |
| A-27 | Low | The leave calendar marks only this year's holidays, so January is blank in December | `leave.tsx:45` |
| A-28 | Low | Most server answers are cast, not validated | `client.ts:133` |
| A-30 | Low | "Download slip" opens a print dialog, also when no salary is set | `payroll.tsx:114` |
| A-31 | Low | Different initials in two places | `shell.tsx:104`, `profile.tsx:81` |
| A-32 | Medium | English only | – |
| A-33 | Low | Duplicate requests on every return to the app | `shell.tsx:52`, `index.tsx:352` |
| A-34 | Low | Unused fingerprint, install-referrer and launcher-badge permissions | [APK] |
| A-35 | Low | `last-day-<user>.json` is kept after sign-out | `src/punch/lastDay.ts:8` |
| A-37 | Low | Android Lint error: a start-screen colour setting needs Android 12, and the app supports Android 7. Older phones should ignore it, but it fails the lint check | `plugins/withBronzeStart.js`, generated `styles.xml:10` |

---

## 17. Prioritised development roadmap

Complexity: **Low** is up to half a day, **Medium** is one to three days, **High** is more. These are estimates for a developer, including testing. The current implementation of each item is described under its ID in sections 14 and 16.

### P0 – Critical: before any staff rollout

| ID | Why it matters | Recommended solution | Expected result | Files | Complexity |
|---|---|---|---|---|---|
| A-01 | Locked-out staff stay locked out | Use `publicApi` for both calls | Reset works signed in or out | `PasswordReset.tsx` | Low |
| A-02 | Lost punches cost pay | Register a background task for everyone that sends the queue only when something is waiting. Until it ships, change the message to "Open Vision again when you have signal" | A punch leaves the phone without being reopened, when Android allows it | `useOutbox.ts`, `outbox.ts`, `registration.ts`, `tasks.ts`, `index.tsx` | Medium |
| A-03 | Legal exposure and staff trust | Correct the policy. Add a privacy link on sign-in and Profile. Show a short explanation before the background location request | Accurate and informed consent | Website `privacy/page.tsx`, `auto-checkin.tsx`, `sign-in.tsx`, `profile.tsx` | Low, plus legal review |
| A-04 | False attendance records | Apply the same area-or-Wi-Fi test to both wake-ups | No automatic check-in from outside | `attempt.ts` | Low |
| A-05 | The main button appears dead | Return a readable result when location throws; catch and show any other failure | Every tap ends in a message | `location.ts`, `index.tsx` | Low |
| A-06 | Night workers cannot check out | Keep an open shift from yesterday, and count a queued check-in from the previous date | Check out works after midnight offline | `lastDay.ts`, `today.ts` | Low |

### P1 – High priority

| ID | Why it matters | Recommended solution | Expected result | Files | Complexity |
|---|---|---|---|---|---|
| A-07 | Every fault above was in untested code | Add tests for the queue, day state, time window, client and automatic check-in, using the repository's existing test tool | Faults caught before release | `src/**`, CI | Medium |
| A-09 | Wrong pay figures shown | Ignore answers for an older month; clear the figures when the month changes | Title and figures always match | `useApiData.ts` | Low |
| A-11 | Attendance can be faked | Fix the time at the tap. Have the server record the difference from its own clock and flag large ones for the owner. Send Android's mock-location mark | Honest times and visible anomalies | `index.tsx`, `punch.ts`, shared schema, API | Medium |
| A-12 | One refusal hides later punches | Retry 403 only when the account itself is suspended | Reason shown at once, queue moves on | `errors.ts`, `outbox.ts` | Low |
| A-14 | Silent missed check-ins | Keep the day open after server errors; notify on other refusals | Fewer missed arrivals | `attempt.ts` | Low |
| A-15, A-20 | Records or access under the wrong person | Stop the queue and ignore late renewals once the signed-in person changes | Clean hand-over on shared phones | `outbox.ts`, `client.ts`, `SessionContext.tsx` | Medium |
| A-36 | Failures in the field are invisible | Add an error screen with Try again, and report crashes to your own API | Problems are seen and fixed | `app/_layout.tsx`, API | Medium |
| A-08 | One free service can stop the fleet | Move to a domain you own before the first release, because the address is built in | Control of the app's address | `app.config.ts`, server | Medium |
| A-13 | Server load at 100,000 staff | Check the saved time window before any request | Little idle traffic | `attempt.ts` | Low |
| A-29 | Some companies cannot use the app | Build phase 3b, or do not offer the app to those companies yet | A clear offer | New work | High |

### P2 – Medium priority

| ID | Why it matters | Recommended solution | Expected result | Files | Complexity |
|---|---|---|---|---|---|
| A-10 | Main action moves off screen | Draw the punch card first, with its result directly beneath | Check in is always at the top | `index.tsx` | Low |
| A-16 | Wrong buttons offered | Use the rules already saved on the phone when the server is unreachable | Correct mode offline | `index.tsx`, `context.ts` | Low |
| A-17 | Misleading status | Clear the flag after any successful request | Honest status | `SessionContext.tsx`, `client.ts` | Low |
| A-18 | App stuck at launch | Handle the error and show sign-in | Always recoverable | `SessionContext.tsx` | Low |
| A-19 | Punches trapped by an update | Send the queue from the update screen too | No loss on forced update | `_layout.tsx` | Low |
| A-22 | Buttons may be unreachable | Make sheets scroll and add the bottom inset | Works on small screens and large text | `sheets.tsx`, `shell.tsx` | Low |
| A-23 | Screen-reader users miss data | Add a spoken label per day and a chart summary | Usable with TalkBack | Calendars, `dashboard.tsx` | Low |
| A-32 | Many staff may read Hindi more easily | Confirm demand first, then add Hindi | Fewer support calls | All screens | High |
| Update rules | Needed only for Google Play | Make a Play version without the self-updater | Removes two policy conflicts | `app.config.ts`, `src/update` | Medium |

### P3 – Low priority

| ID | Why it matters | Recommended solution | Expected result | Files | Complexity |
|---|---|---|---|---|---|
| A-21 | People believe they are current when the check failed | Say "Could not check" | Honest answer | `UpdateContext.tsx`, `profile.tsx` | Low |
| A-24 | Hard to read outdoors or with weak sight | Darken past holidays, the focus ring and the success text | Meets the contrast guide | `theme.ts`, `holidays.tsx` | Low |
| A-25 | Looks as if notices are still unread | Refresh the badge after reading | Badge clears at once | `announcements.tsx` | Low |
| A-26 | Staff must ask a manager to undo a mistake | Add withdraw and balance; needs API work | Fewer manual corrections | `leave.tsx`, API | Medium |
| A-27 | People may apply for a day that is already a holiday | Load the holidays of the year on screen | Correct marks across New Year | `leave.tsx`, `Calendar.tsx` | Low |
| A-28 | A changed server answer could break a screen | Validate the attendance, rules and salary answers | A readable error instead | `client.ts`, shared schemas | Medium |
| A-30 | A print screen is not what "Download" promises | Offer Share as PDF; hide it when no salary is set | The slip can be sent or saved | `slip.ts`, `payroll.tsx` | Low |
| A-31 | Looks careless | Use one shared initials function | Same initials everywhere | `shell.tsx`, `profile.tsx` | Low |
| A-33 | Doubles some traffic at the morning peak | Read notices once per return, and only what is on screen | Fewer requests | `shell.tsx`, `index.tsx` | Low |
| A-34 | Extra permissions invite questions | Block the unused ones, then test on a phone | Shorter permission list | `app.config.ts` | Low |
| A-35 | Leaves work data on shared phones | Delete the saved day on sign-out | Nothing left behind | `lastDay.ts`, `SessionContext.tsx` | Low |
| A-37 | Lint cannot be used as a release check while it fails | Put the setting in the Android 12 resource folder | Lint passes | `plugins/withBronzeStart.js` | Low |
| Expo patches | Five packages miss the latest fixes | Update them together | Doctor passes 20 of 20 | `package.json` | Low |
| Design tokens | Sizes and corners drift between screens | Name the text sizes and card radius; remove unused tokens | Consistent screens | `theme.ts`, screens | Low |
| Large file | The riskiest logic is hard to test | Move the punch flow out while adding its tests | Testable punch logic | `index.tsx` | Medium |

---

## 18. Final production release verdict

### READY AFTER CRITICAL FIXES

This applies to distribution from the company's own server. **For Google Play the verdict is NOT READY FOR RELEASE.**

| Question | Answer |
|---|---|
| Approve this build for production? | No, not 1.0.8. Yes for a small pilot once P0 is done and checked on a phone |
| Professionally developed? | The code, signing and release checks are. The missing tests and field monitoring are not |
| Biggest reasons to reject? | A-01, A-02 and A-03 |
| Incomplete features? | Face check-in, push notifications, a first published release |
| What could cause crashes? | No crash was found. A drawing error would have no recovery screen, and no one would be told |
| Security issues that could stop release? | A-03 (privacy). A-11 should be settled before pay relies on phone punches |
| Google Play rejection? | Self-update, its install permission, and background location without disclosure |
| Bad reviews? | A dead Check in button, failed password reset, lost offline punches |
| Uninstalls? | "All the time" location with no reason given, and wrong attendance |
| What must be fixed first? | The six P0 items |

### Before rollout

1. Fix P0 and add a test for each.
2. Publish the build and update a phone from an older version.
3. On a test phone with a test account: airplane mode, GPS off, permission refused, after midnight, large text.
4. Pilot with a small group for a week on at least a Xiaomi, a Vivo or Oppo, and a Samsung phone.

**No fixes have been made. Development waits for your approval.**

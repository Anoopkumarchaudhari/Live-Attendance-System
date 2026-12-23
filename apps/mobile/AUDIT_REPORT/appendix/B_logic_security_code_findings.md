# Vision mobile app 1.0.2: architecture, correctness, reliability and security audit (read-only)

Scope: `d:\A1_LIVE_ATTENDANCE\apps\mobile` at commit `e36c2d0` ("app biuld v1.0.2"), plus the generated
`android/` folder (gitignored, last prebuild) and the merged release manifest at
`android/app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml`.
I checked the server contracts in `apps/api/src/routes/{auth,attendance,app}.routes.ts` and
`packages/shared/src/schemas/{auth,appReleases}.ts`.

Method: I read every file in the brief in full (style blocks skimmed). I did not build, run or install anything,
and I did not modify any project file. Labels used below:
- **CONFIRMED**: I traced the code path end to end.
- **POTENTIAL**: the code allows it, but runtime or device behaviour must confirm it.
- **RECOMMENDATION**: an improvement, not a defect.

Line numbers refer to the files as they are at that commit.

---

## 0. What is done well (evidence)

- **Single-flight token refresh.** `src/api/client.ts:135-164` shares one refresh between all concurrent 401s.
  The server does not rotate the refresh token. It is a sliding expiry with the same jti:
  `auth.routes.ts:846-857` and `renewRefreshToken`. So two refreshes at once cannot lock anyone out.
- **An offline phone is never signed out.** `endsSession` (`errors.ts:67-72`) is true only for a 401 or for
  ACCOUNT_NOT_ACTIVE / COMPANY_INACTIVE. A network error leaves the stored session in place (`client.ts:152-158`), and
  `SessionContext.restore` falls back to the cached user (`SessionContext.tsx:57-60`).
- **Secrets stay in SecureStore** (`session/storage.ts`). There is no `console.*` call anywhere in `app/` or `src/`
  (I grepped for it). The Android backup rules from expo-secure-store include only `sharedpref` minus `SecureStore`
  (`secure_store_backup_rules.xml`, `secure_store_data_extraction_rules.xml`). So the outbox file in `files/` is
  **not** backed up, and neither are the tokens. That is good.
- **Cleartext traffic is off in release.** The main manifest has no `usesCleartextTraffic` and targetSdk is 36. Only
  `src/debug/AndroidManifest.xml` allows it. The FileProvider is `exported="false"` and grants per intent.
  `install.ts:72-77` uses a `content://` URI.
- **Punch idempotency is right.** `clientEventId` and `punchedAt` are fixed at the tap (`punch.ts:34-46`), and the
  server answers `duplicate: true` for a repeat. The server deliberately never returns 409 for a second
  check-in: one check-in a day is enforced by derivation (`attendance.routes.ts:345-367`). Double sends are
  therefore data-safe.
- **The outbox design is sound.** Writes are serialized through `change()` (`outbox.ts:107-116`), stored in two
  alternating numbered slots (`outbox.ts:100-104`), sent oldest first and stopped at the first retryable failure,
  with a "held" late check-in that keeps its place (`outbox.ts:210-241`).
- **Timezone handling is consistent.** All "today" and window decisions use the company zone: `user.timezone`,
  `rules.timezone`, or the server's `today` (`window.ts:34-47`, `attempt.ts:71,82,92`, `index.tsx:89`). The phone's
  zone is not used, with one LOW exception (L-9).
- **Release-signing safety.** `withReleaseSigning.js` refuses a release build without the key. `build-apk.ps1:137-146`
  verifies the signer fingerprint against `release-key.sha256` and refuses to overwrite a released file. The key
  password goes through an environment variable, not argv (`new-signing-key.ps1:260-265`).
- **Background tasks are defined before the router** (`index.ts:6-7`, `tasks.ts`), and the background check
  never throws (`attempt.ts:40-46`).
- **The forced update has an escape hatch** (`UpdateViews.tsx:77-81`, a "Check in on the website" link).
  Development builds (BUILD 0) are never forced (`UpdateContext.tsx:49`).
- **Every dependency is justified.** `expo-font` (config plugin), `expo-linking` and `react-native-screens`
  (expo-router peers) and `expo-system-ui` (needed for `userInterfaceStyle` on Android) have no `import`, but all
  are required. No dependency is truly unused.

---

## 1. Findings: HIGH

### H-1: No HTTP timeout anywhere, so a stalled connection can hang a punch, block the whole outbox, and stop sign-out (CONFIRMED in code; runtime effect POTENTIAL)
- **Evidence:**
  - `src/api/client.ts:74`: `response = await fetch(\`${API_URL}${path}\`, {...})`. There is no `AbortController`;
    grepping for `AbortController` in src/ and app/ returns nothing.
  - React Native 0.88's OkHttp client sets `.connectTimeout(0)`, `.readTimeout(0)` and `.writeTimeout(0)`, where
    0 means no timeout (`react-native/ReactAndroid/.../OkHttpClientProvider.kt:52-54`).
  - `outbox.ts:192-198`: `flushing ??= drain(userId)...`. Every later flush returns the same promise while it is
    pending.
- **User impact:**
  - On a half-open connection (weak cell signal, captive portal Wi-Fi, a proxy that never answers), "Recording…"
    spins with no end.
  - Once a queued punch's send hangs, every later flush shares the hung promise: the 1-minute timer, foreground,
    **Send now**, `deliver()` (`index.tsx:142-143` awaits `flush`) and the background task. A check-out tapped
    afterwards also hangs, until the process dies.
  - Sign out (`SessionContext.tsx:95`, awaiting `/auth/logout`) can hang the same way, and the Profile button
    shows no busy state.
- **Technical impact:** a stuck single-flight promise. The background run can also exceed WorkManager's limit.
- **Fix:**
  - In `send()`, add an `AbortController` with a timeout: about 15 s for punches and 10 s for GETs.
  - Map an abort to `ApiError(0, 'NETWORK_UNREACHABLE')`, so the punch goes to the outbox.
  - Race the logout call against a short timeout.
- **Effort:** S.
- **Verify:** point `EXPO_PUBLIC_API_URL` at a TCP blackhole (for example `nc -l` that never answers). Tap Check in
  and confirm it is queued after the timeout. Then tap Send now twice and confirm each attempt ends.

### H-2: Polling at 100k phones: notices every 60 s even in the background, with no jitter or backoff, and reactive token refresh (CONFIRMED)
- **Evidence:**
  - `src/ui/shell.tsx:21`: `const NOTICES_POLL_MS = 60_000;`
  - `shell.tsx:36-39`: `setInterval(() => void reload(), NOTICES_POLL_MS)`. It does **not** check `AppState`,
    unlike `useOutbox.ts:27`. React Native timers keep firing while the process is alive in the background, unless
    the OS freezes it.
  - The access token lasts 15 minutes and there is no proactive refresh (`expiresIn` is ignored, `client.ts:148-149`).
    Each expiry costs a failed 401, then `/auth/refresh`, then the retry (`client.ts:170-182`).
  - Every refresh hits the database: an UPDATE on `refresh_sessions`, `loadCompany(...{skipCache:true})`, a SELECT
    on users, and a SELECT on `refresh_sessions` (`auth.routes.ts:836-913`). That is about 5 queries.
- **Rough rates at N = 100,000 phones with the app open or alive:**

  | Source | Requests per second |
  |---|---|
  | `/me/notices` | 100,000 / 60 ≈ **1,667** |
  | Token expiry: 401 + refresh + retry | 3 × 100,000 / 900 ≈ **333**, of which 111 are refreshes (about 555 DB queries/s) |
  | Shift-start herd: about 6 calls per cold open (refresh?include=me, /app/version, /auth/me, /me/notices, /me/attendance, /me/rules), 40% of staff opening in 10 minutes | 40,000 × 6 / 600 ≈ **400**, spiking at hh:00, plus punches |
  | Raising the minimum version: every phone's next response (within about 60 s, because of the notices poll) triggers `check(true)` → `/app/version` (`UpdateContext.tsx:108-112`) | about **1,667** for one minute |

  The per-process `/app/version` cache absorbs that last spike unless a CDN sits in front.
- **Fix:**
  - Gate the notices poll on `AppState === 'active'` and on screen focus.
  - Raise the interval to 5 minutes, or make it event-driven, and add ±20% jitter.
  - Back off exponentially on `isUnreachable`.
  - Refresh proactively at about 80% of `expiresIn` to avoid the 401 round trip.
  - Server side: cache the company in `/auth/refresh`.
- **Effort:** S (app) / M (server).
- **Verify:** proxy a phone through mitmproxy, background the app for 10 minutes, and count `/me/notices` hits.

### H-3: The background periodic task polls `/me/rules` plus a refresh every 15 minutes, 24/7, on every auto-on phone (CONFIRMED)
- **Evidence:**
  - `attempt.ts:61-65`: `rules = await api<MyRules>('/me/rules')` runs **before** the window check at
    `attempt.ts:71`: `if (!autoCheckInAllowed(rules, now, rules.timezone)) return;`.
  - A cold headless runtime has no access token, so each run does `/auth/refresh` first (`client.ts:171`).
  - Inside the window, it fetches `/me/attendance` (`:75`) and `/me/notices` (`:85`) **before** the
    once-a-day check (`:83`). So it keeps polling all morning even after the check-in.
  - `drain()` rewrites the queue file on every run, even with nothing to change (`outbox.ts:204-206`).
- **Rate:** 100,000 phones × 2 calls / 900 s ≈ **222 req/s around the clock**, plus 111 refreshes/s. Inside the
  window it is about 444 req/s.
- **Impact:** server load and battery, for no benefit outside working hours.
- **Fix:**
  - Run the window check against the cached `context.rules` first.
  - Check `TRIED_KEY` against `localDateOf(now, rules.timezone)` before any network call.
  - Refresh `/me/rules` at most every few hours.
  - Skip the `change()` write when nothing was dropped.
- **Effort:** S.
- **Verify:** add a counter in a debug build, or count server access-log lines per device hash.

### H-4: There are no automated tests for the app (CONFIRMED)
- **Evidence:**
  - No `*.test.*` or `*.spec.*` file exists under `apps/mobile` outside `node_modules`.
  - `package.json` has no `test` script.
  - DEVELOPMENT.md says the outbox was "run under Node with fake storage", but no such test is committed.
  - DEVELOPMENT.md also records phases 2–5 as "Not yet on a real phone". Each status block says so, for example
    lines 197, 285 and 432.
- **Impact:** the riskiest logic has no regression net, even though it is pure and easy to test:
  - outbox ordering, hold, 23 h give-up and the two-slot load;
  - `todayState`;
  - `autoCheckInAllowed`;
  - `isRetryable` and `endsSession`;
  - `decide()` in `UpdateContext.tsx`.
- **Fix:** add Jest (`jest-expo`) unit tests for `src/punch/*`, `src/auto/window.ts`, `src/api/errors.ts` and
  `decide`, mocking `expo-file-system` for the outbox. Add one Maestro or Detox smoke flow covering sign-in →
  check-in offline → back online.
- **Effort:** M.
- **Verify:** `pnpm --filter @liveattendance/mobile test` runs in CI.

---

## 2. Findings: MEDIUM

### M-1: A 403 refusal is retried for 23 h, blocks the punches behind it, and then shows a wrong reason (CONFIRMED)
- **Evidence:**
  - `errors.ts:53-54`: `err.status === 401 || err.status === 403 || ...` counts as retryable.
  - The punch route's 403s are definitive refusals: `SCAN_ONLY` (when the company switches to card scan),
    `PHOTO_KEY_REJECTED` (`attendance.routes.ts:339`), and `ACCOUNT_NOT_ACTIVE`.
  - In `drain()`, a retryable error does `return` (`outbox.ts:233-239`). That stops the line every minute until
    `TOO_OLD` (`outbox.ts:212-217`).
- **User impact:** a queued check-in whose company switched to scan-only holds the check-out behind it for 23
  hours. The person is then told "stayed on the phone for more than a day" instead of the real reason, and the
  check-out may also expire.
- **Fix:** treat 403 as retryable only for auth-type codes (`NOT_AUTHENTICATED`). Treat `SCAN_ONLY` and
  `PHOTO_KEY_REJECTED` as refusals (markFailed with the server message).
- **Effort:** S.
- **Verify:** a unit test with a fake `sendPunch` throwing `ApiError(403,'SCAN_ONLY')`.

### M-2: The forced-update screen stops the offline queue from being sent, but the server does not refuse old builds (CONFIRMED)
- **Evidence:**
  - `app/_layout.tsx:35`: `if (update.state.kind === 'required') return <UpdateRequired />;`. This unmounts
    `(tabs)`, and with it `useOutboxDrain` (`index.tsx:74`).
  - The server only *advertises* the minimum in a header (`app.routes.ts:48-53`). There is no 426 and no refusal
    anywhere (I grepped for `426` and `UPGRADE_REQUIRED`).
- **User impact:** punches queued offline sit unsent while the update screen is shown. If the person cannot
  install the update (unknown-sources blocked by the employer's MDM, no space, a broken download), they use the
  website as told. The queued punches then hit TOO_OLD after 23 h, and the day is wrong.
- **Fix:** keep a headless drain mounted at the root, outside the update gate, for example
  `useOutboxDrain(user.id, …)` in `RootNavigator` when a cached user exists. Show "N punches waiting to send" on
  the update screen.
- **Effort:** S.
- **Verify:** queue a punch in airplane mode, raise the minimum in the dev console, restore signal, and confirm
  the punch arrives.

### M-3: The "You are offline" banner never clears once the app opened offline (CONFIRMED)
- **Evidence:**
  - `SessionContext.tsx:60`: `setState({ kind: 'signedIn', user: cached, offline: isOffline(err) })`.
  - `offline:false` is set only in `restore` success, `signIn` and `reload` (`:53,87,111`). `reload` is called
    only from the pending and unreachable screens.
  - `index.tsx:363-365` shows "You are offline…" whenever `session.offline` is true.
- **User impact:** after signal returns, punches go straight to the server but the screen still says "You are
  offline … saved on this phone". That is misleading for non-technical staff.
- **Fix:** in `SessionProvider`, set `offline:false` after any successful `api()` call (a `session.onOnline` hook
  in `client.ts`), or on a NetInfo connected event plus a successful refresh.
- **Effort:** S.
- **Verify:** launch in airplane mode, turn it off, pull to refresh, and check the banner.

### M-4: Tab screens load once and never refetch on focus, so the Dashboard says "not checked in" after a check-in (CONFIRMED in code)
- **Evidence:**
  - `useApiData` fetches on mount and when `path` changes only (`useApiData.ts:28-34`).
  - `app/(tabs)/_layout.tsx` uses `Tabs`, whose screens stay mounted after the first visit.
  - Only `profile.tsx` and `useLiveFix` use `useFocusEffect`.
  - Dashboard (`dashboard.tsx:74-76`), Attendance, Payroll and Holidays have no focus refetch. Today refetches
    only on `AppState` 'active' (`index.tsx:325-330`) and after a punch.
- **User impact:** stale "Alerts: You have not checked in" or "Day not started" on the Dashboard after punching
  on Live, until pull-to-refresh. The same happens for the late reason, leave status and similar data.
- **Fix:** add a `refetchOnFocus` option to `useApiData` (with `useFocusEffect` and a minimum age, for example 30 s).
- **Effort:** S.
- **Verify:** open Dashboard, go to Live, check in, then go back to Dashboard.

### M-5: The app trusts response shapes without validating them; rule 2 "one contract" is only half applied (CONFIRMED)
- **Evidence:**
  - `client.ts:122`: `return payload as T;`.
  - Hand-written response interfaces duplicate the server:
    - `MyRules` and `AttendanceResponse` (`today.ts:8-52`);
    - `PunchResponse` (`punch.ts:5-14`);
    - `Notices` and `Announcement` (`notices/types.ts`);
    - `LeaveRequest` and `HolidaysResponse` (`leave.tsx:13-29`);
    - `Dashboard` (`dashboard.tsx`).
  - Only the auth and app-version responses are parsed with Zod (`client.ts:148`, `SessionContext.tsx:79`,
    `UpdateContext.tsx:81`).
- **Impact:** a server change (a renamed field, a null where the app expects an array) crashes a screen at render.
  For example `info?.holidays.map` (`index.tsx:401`) or `notices?.holidays.some` (`attempt.ts:86`) would throw on
  `holidays: null`. In the background that failure is silent (`attempt.ts:43`).
- **Fix:** move these response schemas into `@liveattendance/shared` and parse them in `api()` via an optional
  schema argument.
- **Effort:** M.
- **Verify:** typecheck the shared schemas against the API route return types, and add unit tests.

### M-6: In-app update: the app accepts any APK the server names; only the MD5 is checked (CONFIRMED; exploitation needs server or console compromise)
- **Evidence:**
  - `install.ts:40-77`: the app downloads `release.url`, compares `md5` from `/app/version`, then hands the file to
    `android.intent.action.VIEW`.
  - The comment at `install.ts:26-28` relies on "Android itself refuses an update signed with any key but the
    installed app's". That holds only for the **same package name**. An APK with a different `applicationId`
    installs as a *new* app under a fresh signature, after one tap on "Install".
  - The URL is not pinned to the app's own host, and the app does not even check for `https:` (the schema at
    `appReleases.ts:38` is `z.string().url()`). The server-side publish check is the only guard.
- **Impact:** someone who compromises the developer console (or the database row) can push an install prompt for
  any APK to every phone. The prompt is shown inside Vision as "Update now", which staff trust. MITM is not
  practical, because the MD5 travels over the HTTPS-served JSON.
- **Fix:**
  - Require `https:` and the API's own origin in `installRelease`.
  - Better: verify the downloaded APK's package name and signing-cert SHA-256 before launching the installer. That
    needs a small native module calling `PackageManager.getPackageArchiveInfo(path, GET_SIGNING_CERTIFICATES)`,
    compared with `release-key.sha256`, which is already in the repo.
  - Use the SHA-256 the server already stores (`appReleases.ts:50`) instead of MD5 once a native hash is available.
- **Effort:** S (origin check) / M (signature check).
- **Verify:** publish a release pointing at a differently-packaged APK on a staging server; the app must refuse it.

### M-7: `REQUEST_INSTALL_PACKAGES` and self-update are incompatible with Google Play policy (RECOMMENDATION; HIGH if Play distribution is planned)
- **Evidence:** `app.config.ts:46`; `install.ts`.
- **Detail:** Play's Device and Network Abuse policy forbids apps updating themselves outside Play, and
  `REQUEST_INSTALL_PACKAGES` is allowed only for apps whose core purpose is installing packages.
  `ACCESS_BACKGROUND_LOCATION` also needs a Play declaration and a video.
- **Impact:** that is fine for sideloading, but a Play submission would be rejected.
- **Fix:** build a Play flavour without `install.ts` (use the Play in-app updates API) and keep this one for
  sideload.
- **Effort:** M.

### M-8: When the server revokes a session, background geofencing and WorkManager stay registered (CONFIRMED)
- **Evidence:**
  - `client.ts:153-157`: on `endsSession`, the client clears storage and calls `sessionEnded`.
  - `SessionContext.tsx:69` only does `setState({ kind: 'signedOut' })`. `turnAutoOff()` runs only in the
    explicit `signOut` (`:101`).
  - In the background, `attempt.ts:50-53` returns early, so the tasks are never unregistered.
- **Impact:** after a password change, deactivation or revocation, the phone keeps "Allow all the time" location
  wake-ups. That means an office geofence plus a 15-minute WorkManager job, indefinitely, with no user-visible
  feature. The person was told "Signing out turns it off" (DEVELOPMENT.md phase 5). No location is sent, but it
  costs battery and is a privacy-perception risk.
- **Fix:** call `turnAutoOff()` (or `unregisterAll()`) from the `onEnded` handler, and in `attempt.run` when the
  refresh token or user is missing.
- **Effort:** S.
- **Verify:** revoke all sessions from the console, then run `adb shell dumpsys jobscheduler | grep vision`.

### M-9: `index.tsx` (932 lines) and `dashboard.tsx` (833 lines) are god components, with punch logic duplicated in `attempt.ts` (CONFIRMED)
- **What `app/(tabs)/index.tsx` mixes:**
  - three data sources (`:68-72`);
  - outbox overlay and ordering (`:83-90`, `:142-150`);
  - the punch pipeline: Wi-Fi read, quick or precise fix, GPS fallback, offline enqueue, late-reason state
    machine (`:134-244`);
  - a four-variant sheet state machine (`:57-62`, `:246-298`);
  - announcement receipts (`:393`);
  - checkout-claim (`:287`);
  - reminder scheduling (`:312-322`);
  - auto-sync (`:307-310`) and in-app auto check-in (`:332-349`);
  - plus six presentational components and styles.
- **What `dashboard.tsx` mixes:** data, derivations, calendar, ring and bar chart, all in one file.
- **Duplication:**
  - The haversine formula appears twice: `useLiveFix.ts:87-94` and `attempt.ts:176-182`.
  - The fix-to-Coordinates conversion appears three times: `location.ts:83-91`, `useLiveFix.ts:78-84`,
    `attempt.ts:158-162`.
  - The queued-to-`QueuedForToday` mapping appears twice: `index.tsx:84-90` and `attempt.ts:88-93`.
  - The send / isUnreachable→enqueue / LATE_REASON branching is reimplemented in `attempt.ts:110-144`.
- **Impact:** hard to test (H-4), and easy to change one path but not the other.
- **Fix:**
  - Extract `src/punch/usePunchController.ts`, which owns busy, asking, deliver and punch.
  - Extract a pure `src/punch/deliver.ts` shared by the UI and background paths.
  - Move `WhereYouAre`, `FailedPunch` and `DayHeader` to `src/ui/`.
  - Use one `geo.ts`.
- **Effort:** M.

### M-10: Production depends on a free DuckDNS hostname, hardcoded in two places (RECOMMENDATION)
- **Evidence:**
  - `app.config.ts:131,133`: `'https://vision303.duckdns.org/api'`.
  - The fallback is duplicated at `src/config.ts:9-10`.
  - `scripts/build-apk.ps1:164` also hardcodes it.
- **Impact:** every installed APK is welded to a free dynamic-DNS subdomain. If that DuckDNS account is lost or
  compromised (and the new holder gets a valid certificate), or the service goes down, all 100k phones are
  affected, and changing it needs a new APK on every phone. There is also no certificate pinning, and no
  `network_security_config`.
- **Fix:** move to an owned domain before wide rollout. Keep one constant. Consider pinning (with a backup pin)
  only after the domain is stable.
- **Effort:** S (code) / M (operations).

### M-11 (iOS only): SecureStore default accessibility blocks background check-in on a locked iPhone (POTENTIAL)
- **Evidence:** `session/storage.ts:23-27` and `auto/context.ts:25,30,40` call `SecureStore.*ItemAsync` with no
  options. On iOS the default is `WHEN_UNLOCKED`.
- **Impact:** the geofence fires with the phone locked in a pocket, and `getRefreshToken` fails. Android is not
  affected, because Keystore keys work while locked.
- **Fix:** pass `{ keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK }` for the keys the background reads.
- **Effort:** S.

---

## 3. Findings: LOW

- **L-1: "Up to date" is shown when the check actually failed** (CONFIRMED).
  - `UpdateContext.tsx:89-93`: the catch does `return state;`, the current state, often `{kind:'none'}`.
  - `profile.tsx:37-38`: `setUpToDate(result.kind === 'none')`.
  - Offline, Profile → Check for updates says "Vision is up to date."
  - Fix: return a distinct `'unknown'` or throw. Effort S.
- **L-2: Double tap can start two punches** (POTENTIAL).
  - `PunchTile` guards with props from the last render (`index.tsx:639`), and `setBusy` (`:199`) is asynchronous.
    Two taps inside one frame call `punch('in')` twice and make two `clientEventId`s.
  - The server derives `ins[0]`, so the data is safe, but the person can see two notes or two queued entries. The
    check-out Alert can also open twice (`:300-305`).
  - Fix: add a `useRef` in-flight guard. Effort S.
- **L-3: Concurrent background runs race the once-a-day key** (POTENTIAL).
  - There is no mutex around `backgroundCheck`. The geofence ENTER and the periodic task, or the in-app
    `useAutoCheckIn`, can overlap.
  - `TRIED_KEY` is read at `attempt.ts:83` but written only at `:106`, after a fix of up to 15 s. Re-registering
    the geofence in `ensureRegistered` (`attempt.ts:68`, `registeredRegion` is null in a fresh process) can itself
    trigger an initial ENTER while the periodic run is still going.
  - Result: two check-ins and two "Checked in" notifications. The data stays correct by derivation.
  - Fix: a module-level single-flight for `backgroundCheck`, and write `TRIED_KEY` before taking the position.
    Effort S.
- **L-4: The periodic task re-registers the geofence even when the company turned auto check-in off** (CONFIRMED).
  - `attempt.ts:68`, `if (trigger === 'periodic') await ensureRegistered(rules)`, runs before the
    `rules.wifiPunch` check at `:70`.
  - `syncAuto` unregisters on next open (`setup.ts:83`), but the periodic task puts the geofence back.
  - Fix: move `ensureRegistered` after the `wifiPunch` check, or `unregisterAll` there. Effort S.
- **L-5: An offline background check-in gets no "Forgot to check out?" reminder** (CONFIRMED).
  - The unreachable branch at `attempt.ts:124-130` enqueues and notifies, but does not call
    `scheduleCheckoutReminder`. The online branch does (`:118-122`).
  - Fix: schedule it in both branches. Effort S.
- **L-6: The reminder still fires after a check-out made elsewhere** (POTENTIAL).
  - It is cancelled only when the Today screen sees a finished day (`index.tsx:314-322`). A check-out on the
    website or by card scan, with the app unopened, still rings "You are still checked in".
  - Fix: let the periodic task re-check `/me/attendance` near the reminder time and cancel, or move the reminder to
    server push.
- **L-7: A late background arrival loses the arrival time** (RECOMMENDATION).
  - On `LATE_REASON_REQUIRED` the background run only notifies (`attempt.ts:132-137`), and `TRIED_KEY` stays set.
    The later manual tap is stamped with the tap time.
  - The outbox already supports a held late check-in. Enqueueing the punch as held would keep the real arrival
    time, which is what Phase 3's design intends.
- **L-8: `useApiData` responses can arrive out of order** (CONFIRMED).
  - There is no request sequencing (`useApiData.ts:14-26`). Switching month quickly on the Dashboard (`path`
    changes, `dashboard.tsx:74-76`) can let an older response overwrite a newer one.
  - Fix: add a request id ref and ignore stale results. Effort S.
- **L-9: The Leave screen falls back to the UTC date** (CONFIRMED).
  - `leave.tsx:44`: `holidays.data?.today ?? new Date().toISOString().slice(0, 10)`. Before 05:30 IST this is
    yesterday, so the calendar's "today" and past days are off until holidays load or if they fail.
  - Fix: `localDateOf(new Date().toISOString(), user.timezone)`.
- **L-10: The outbox can diverge silently if a write fails** (POTENTIAL).
  - `change()` mutates `entries` before `save()` (`outbox.ts:110-111`). If the write throws (disk full),
    memory and disk differ.
  - `enqueue` then rejects inside `deliver()`, and `punch()` has `try/finally` with no `catch` (`index.tsx:200-243`,
    called via `void punch(...)`). That is an unhandled rejection, and the person sees no message.
  - Fix: build `next` first, assign it after a successful save, and catch in `punch()`.
- **L-11: Swallowed errors.** These catch blocks are empty or return a default; each was reviewed.
  - Justified (best effort or never-throw contract):
    - `client.ts:79` and `:96` (mapped to ApiError);
    - `attempt.ts:43`, `:76`, `:163`;
    - `context.ts:34`;
    - `notify.ts:36`, `:43`, `:55`, `:67`, `:88`, `:101`, `:109`;
    - `registration.ts:36`, `:58`, `:91-95`;
    - `setup.ts:52`, `:84`;
    - `outbox.ts:82`, `:114`, `:194`;
    - `storage.ts:37`;
    - `install.ts:56` (mapped), `:91`;
    - `UpdateContext.tsx:69`, `:89`, `:141`;
    - `UpdateViews.tsx:17`, `:27`;
    - `currentWifi.ts:35`; `useAutoCheckIn.ts:58`;
    - `auto-checkin.tsx:224`, `:232` (fallback to settings);
    - `SessionContext.tsx:95-97`, `:101`; `shell.tsx:62`; `announcements.tsx:24`; `useLiveFix.ts:59`.
  - **The concern:** the background path has no telemetry at all. A failing geofence or periodic run is invisible
    to developers and users. Recommendation: a small ring buffer of the last 20 background outcomes in a file, shown
    on the Automatic check-in screen ("Last check: 09:02, checked in" / "skipped: not a working day"). That makes
    field debugging possible without a crash service.
  - **Unhandled rejections:** `auto-checkin.tsx` `switchOff` has no try/finally, so a `turnAutoOff` throw leaves
    `busy` stuck. Also `punch()` (see L-10).
- **L-12: A refresh collision at launch** (POTENTIAL).
  - `refreshSession('me')` returns an in-flight refresh started without `include` (`client.ts:136`), for example
    by the background task in the same runtime.
  - `restore` then throws "refresh answered without the account" (`SessionContext.tsx:51`). With no cached user,
    the app shows "No connection" falsely.
  - Fix: if `include` differs, chain a second call, or always include `me` on the launch refresh.
- **L-13: R8 and resource shrinking are off** (CONFIRMED).
  - `plugins/withoutCodeShrinking.js` sets `android.enableMinifyInReleaseBuilds=false` (seen in
    `android/gradle.properties`). `shrinkResources` defaults to false (`android/app/build.gradle`).
  - Consequences: a larger APK, unobfuscated Java and Kotlin (there are no secrets in native code, so the security
    impact is small), and no dex optimization.
  - `proguard-rules.pro` keeps `com.swmansion.reanimated.**`, which is not a dependency. That is a template leftover.
  - Fix later: keep rules `-keep class androidx.work.impl.WorkDatabase_Impl { <init>(); }` (or all of
    `androidx.work.impl.**`), then re-enable R8 with a background-task smoke test.
- **L-14: The merged manifest has more permissions than documented** (CONFIRMED).
  - DEVELOPMENT.md (phases 2 and 5) says the manifest gains "exactly" the listed permissions.
  - The merged release manifest also has:
    - `WAKE_LOCK`, `FOREGROUND_SERVICE`;
    - `USE_BIOMETRIC` and `USE_FINGERPRINT` (from expo-secure-store);
    - `com.google.android.c2dm.permission.RECEIVE` and about 20 launcher-badge permissions (Samsung, HTC, Sony,
      Huawei, Oppo and others, from expo-notifications);
    - `BIND_GET_INSTALL_REFERRER_SERVICE` (from expo-application).
  - It also has stale `expo.modules.updates.*` meta-data with expo-updates not installed, and a
    `LocationForegroundService` declared although the foreground service is disabled.
  - Fix: add them to `blockedPermissions` where unused (biometric, fingerprint, c2dm, badge, install-referrer),
    and correct the doc.
- **L-15: The default ABI list is broad.**
  - `android/gradle.properties` has `reactNativeArchitectures=armeabi-v7a,arm64-v8a,x86,x86_64`. Only
    `build-apk.ps1:119` narrows it, so a manual `gradlew assembleRelease` gives a fat APK.
  - Fix: set it in a config plugin.
- **L-16: Signing-script edge cases.**
  - `new-signing-key.ps1:289` writes gradle.properties with `-Encoding ascii`. A non-ASCII password character
    becomes `?` in gradle.properties, but the real character in the keystore, so builds fail with a confusing
    error. Fix: reject non-ASCII passwords.
  - The store and key passwords live in plain text in `%USERPROFILE%\.gradle\gradle.properties`. That is the usual
    practice; document it and restrict the file's ACL.
  - In `withReleaseSigning.js:32`, `wantsRelease` checks task names. An aggregate `assemble` task would skip the
    guard.
- **L-17: Stale comment.** `useOutbox.ts:17-18` says "Nothing runs while the app is in the background". Since
  phase 5 the periodic task flushes the queue (`attempt.ts:59`). Update it.
- **L-18: No React hooks lint rule.**
  - The root ESLint config (`packages/config/eslint.config.mjs`) has no `eslint-plugin-react-hooks`.
  - Hook dependency lists are intentionally partial at `useOutbox.ts:36`, `index.tsx:99`, `UpdateContext.tsx:104`
    and `useAutoCheckIn.ts:76`. That is acceptable, but nothing guards future edits.
  - The stale closure in `UpdateContext.tsx:97-104` (the mount-time `check`, see L-1) is the kind of issue the
    rule would flag.
  - Fix: add the plugin, with targeted disables.
- **L-19: A shared phone keeps the previous user's queued punches** (by design, CONFIRMED).
  - The entries hold coordinates and Wi-Fi BSSIDs, and stay up to 30 days (`outbox.ts:54`). There is a small
    privacy exposure on shared devices.
  - Fix: drop another user's non-failed entries after 23 h, and failed ones after 7 days.
- **L-20: A theoretical cross-user send** (POTENTIAL, very unlikely).
  - `drain(userId)` sends with whatever access token is current (`client.ts:173`).
  - If user A's drain is still looping (for example with a hung fetch, H-1) when user B signs in, A's later
    entries go out under B's token and are recorded as B's attendance.
  - Fix: in `drain`, stop when the session's user changes (`session.currentUserId !== userId`).

---

## 4. Specific questions from the brief: answers

1. **Tokens.**
   - Two 401s at once share one refresh (`client.ts:136`).
   - A 401 arriving after a refresh finishes causes one extra refresh. That is harmless, because the server does no
     rotation or reuse detection.
   - Offline means the person stays signed in. Revoked means signed out (`errors.ts:67-72`).
   - Storage is SecureStore with default options (see M-11 for iOS). Nothing is logged.
   - Server-side note: with no rotation and a sliding expiry, a stolen native refresh token lives indefinitely until
     logout or password change. Consider rotation with a short reuse grace window, now that the client is
     single-flight.
2. **Outbox.**
   - The two-slot write is durable against a crash mid-write.
   - All triggers share one `flushing` promise, so there is no double send in one runtime. Across runtimes the
     `clientEventId` dedupes on the server.
   - Sign-out keeps the queue per user (see L-19 and L-20).
   - On clock changes, the server's 24 h `CLOCK_SKEW` (`attendance.routes.ts:160-168`) is a 400, which counts as
     not retryable, so the entry is marked failed with the server's message. The phone-side 23 h give-up uses the
     phone clock.
   - The main risks are H-1 (a hung single flight) and M-1 (403 blocking).
3. **Background.**
   - Tasks are defined at top level (good).
   - No session means an early return (good), but the tasks are not unregistered after a revocation (M-8).
   - The once-a-day guard is shared, with a race (L-3).
   - Timezones are correct.
   - Notifications are scheduled under a single ID and cancelled on check-out or sign-out (see L-5 and L-6).
   - Scale: see H-3.
4. **In-app update.**
   - Downloads go to the cache, are checked by MD5, and open through `content://` via the FileProvider (good).
   - Authenticity depends on Android's same-package signature check only (M-6).
   - `REQUEST_INSTALL_PACKAGES` is justified for sideloading, not for Play (M-7).
   - The lock-out escape hatch exists, but the queue is not drained while locked out (M-2).
5. **React lifecycle.**
   - Every `AppState`, NetInfo and interval listener has a cleanup (`useOutbox.ts:32-35`, `useAutoCheckIn.ts:72-75`,
     `useLiveFix.ts:30,62-65`, `index.tsx:98,329`, `shell.tsx:38`, `UpdateContext.tsx:102,113`,
     `auto-checkin.tsx:128`).
   - setState after unmount is guarded in `useApiData`, `useLiveFix` and `profile` (React 18+ no longer warns anyway).
   - Double tap: L-2. Swallowed errors: L-11.
6. **Architecture.** See M-5, M-9, M-10, H-4 and L-18. No dependency is unused.
7. **Build and release.**
   - R8 is off (L-13). Hermes is on. ABIs: L-15.
   - Release is not debuggable (AGP default). `allowBackup=true`, but the rules exclude SecureStore, and files are
     not included (good).
   - No cleartext in release (good), and no `networkSecurityConfig`, so there is no pinning (M-10).
   - Exported components: `MainActivity` with the `vision://` scheme. All routes are guarded by
     `Stack.Protected`, and no route acts on parameters, so the risk is low. `SystemJobService` is exported but
     protected by `BIND_JOB_SERVICE`.
   - Signing scripts: L-16.
8. **Scale.** See H-2 and H-3 for the rates.
   - Retries have no jitter or backoff: `FLUSH_EVERY_MS` is a fixed 60 s (`useOutbox.ts:20`) and
     `NOTICES_POLL_MS` is a fixed 60 s.
   - Timer phases are spread by app-open time, so reconnects after an outage are only moderately clustered.
   - The worst herds are at shift start (geofence arrivals plus app opens) and when the minimum version is raised.

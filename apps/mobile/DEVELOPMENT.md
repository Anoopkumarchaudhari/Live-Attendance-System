  # Vision: the employee app (Android first, iPhone later)

The native app employees use to check in and out. It sits next to the web consoles and talks to
the **same API**. Owners and designate owners keep using the website; employees can use either.

- **Name under the icon:** Vision
- **App ID:** `in.vision303.attendance`. It can change until the first `.apk` reaches staff, and
  never afterwards, because a new ID is a different app to Android and every phone would need a
  reinstall.
- **Stack:** React Native + Expo (SDK 58, React Native 0.88, TypeScript strict), Expo Router.
- **Distribution:** a signed `.apk` from our own HTTPS server. No Play Store account. iPhone goes
  through Apple once an Apple Developer account exists (phase 6).

The PC setup for building the `.apk` (JDK 17, Android Studio, SDK on `D:`, signing key) is in
`docs/Vision_APK_Requirements.html`. That file is a local document and is not committed.

---

## The rules this app follows

These come from the project spec (`CLAUDE (1).md`). They apply to the app as much as to the
website.

1. **The server is the judge.** Anyone can unpack an `.apk` and change it, so the app never
   decides anything that matters: geofence, face, late reason, one check-in a day, office Wi-Fi.
   It gathers evidence and the API decides.
2. **One contract.** Requests and responses use the Zod schemas in `@liveattendance/shared`. The
   app never keeps its own copy of a request shape.
3. **A punch is fixed at the tap.** `clientEventId` and `punchedAt` are created when the person
   taps and never change, so a retry or a late delivery can't double a day or move it.
4. **Non-technical users.** Every failure says what to do next. Nothing dead-ends: a refused
   permission shows the way to the switch, and a forced update still leaves a link to the
   website.
5. **Secrets stay in the phone's secure storage.** The refresh token and the device token live
   in Android Keystore / iOS Keychain (`expo-secure-store`), never in plain storage or logs.

## How the app signs in

The website keeps its refresh token in an httpOnly cookie. A native app has no browser cookie
jar it can rely on across restarts, so the API also offers **native sessions**:

| | Website | Vision app |
|---|---|---|
| Marks itself | — | Header `X-Vision-Client: native` |
| Refresh token | httpOnly cookie `la_refresh` | Returned in the body as `refreshToken`, kept in secure storage, sent back in the body of `/auth/refresh` and `/auth/logout` |
| Device identity | httpOnly cookie `la_device` | Returned as `deviceToken`, kept in secure storage, sent as header `X-Vision-Device` |
| Access token | 15 minutes, `Authorization: Bearer` | Same |

**A cookie session can never become a body token.** `/auth/refresh` returns `refreshToken` in
the body only when the token came from the body. If a script injected into the website (XSS)
sent the native header, it would still not get the long-lived token, because the website's
token is in a cookie.

**Signing out keeps the device token.** It identifies the phone, not the person, which is what
the shared-device alert (migration 0032) depends on. The signed value is checked by the same
code as the cookie, so the app can't make up an identity.

## Folder layout

```
apps/mobile/
├─ app/                  Expo Router screens
│  ├─ _layout.tsx        session provider, splash, update check
│  ├─ index.tsx          sends you to sign-in, pending or home
│  ├─ sign-in.tsx
│  ├─ pending.tsx        signed in, waiting for owner approval
│  └─ (tabs)/            the signed-in shell: navy header + tab bar (website layout)
│     ├─ index.tsx       Live: check in/out, where you are, leave
│     ├─ dashboard.tsx   today, alerts, calendar, all screens, the month in figures
│     ├─ attendance.tsx  the month's days
│     ├─ payroll.tsx     the month's pay
│     └─ rules, holidays, announcements, leave, profile, auto-checkin (from More)
├─ src/
│  ├─ api/               fetch wrapper, token refresh, errors
│  ├─ session/           secure storage + session state
│  ├─ punch/             location, punch flow, the offline queue
│  ├─ notices/           shapes of the notices the API sends
│  ├─ update/            "Update now": version check, download, install
│  ├─ wifi/              read the Wi-Fi, check in by itself on office Wi-Fi
│  ├─ auto/              app closed: geofence + periodic task, notifications, setup
│  └─ ui/                theme (website tokens), components, shell, icons, sheets
├─ index.ts              entry: defines the background tasks, then starts the router
├─ assets/              icon.png (the website's maskable icon), logo.png (header mark),
│                        fonts/ (Barlow + Barlow Condensed, the website's faces; OFL)
├─ plugins/              Expo config plugins: release signing, CMake for Windows long paths,
│                        no R8 code shrinking
├─ scripts/              new-signing-key.ps1 (once), build-apk.ps1 (every release)
├─ release-key.sha256    the signing key's public fingerprint (made by new-signing-key.ps1)
├─ app.config.ts         name, ID, version, permissions
└─ metro.config.js       monorepo resolution for @liveattendance/shared
```

## Phases

Build one phase at a time and in order. A phase is done when its **Definition of done** is met,
`pnpm typecheck` is green, and the API tests it touches pass.

### Phase 1: Foundation (sign in, check in/out with GPS, history)

**Goal:** an employee can install the app, sign in once, and check in and out with GPS exactly
as on the website.

API
- Native sessions on `/auth/login/employee`, `/auth/refresh` and `/auth/logout`, as described
  above.
- `X-Vision-Device` accepted by the device service alongside the cookie.

App
- Expo app in the monorepo, using `@liveattendance/shared` directly.
- Sign in (email + password). Stays signed in until **Sign out**.
- Pending-approval screen.
- **Home:** today's state, with **Check in** / **Check out**. GPS through `expo-location`.
  - The late-reason prompt appears when the server asks for one (428).
  - Out-of-range and low-accuracy refusals give readable sentences.
  - Check-out asks "Are you sure?" first, as on the website.
- **History:** this month's days.
- **Profile:** name, company, sign out.
- Rule cases the app can't do yet send the person to the website, never to a dead end:
  - Face check required: phase 3.
  - Card scan only: shows "Your company records you at the gate."

**Status (2026-12-22): code written, not yet run on a phone.**
- Checked: `pnpm typecheck` (all packages), ESLint on every changed file, `expo-doctor` 20/20,
  the Android JS bundle builds (`bundle:android`, 1,261 modules, with `@liveattendance/shared`
  inside it), and `tests/deviceCookie.test.ts` passes (19 tests).
- `apps/api/tests/auth.test.ts`, including `native sessions (the Vision app)`: 60 / 60 pass
  (run 2026-12-22 with Docker).
- Not checked yet:
  - Everything in the list below, which needs JDK 17 + the Android SDK and a USB phone.

**Definition of done**
- [ ] Sign in, close the app, reopen it: still signed in.
- [ ] Check in inside the geofence: today shows the time. Check out: today shows both times.
- [ ] Late check-in asks for a reason and the punch carries it.
- [ ] Outside a strict fence: a readable refusal with the distance.
- [ ] A pending account sees the pending screen and nothing else.
- [ ] Sign out returns to sign-in, and the old refresh token is revoked on the server.
- [ ] API tests for native sessions pass. Web sessions are unchanged.

### Phase 2: "Update now" and app releases

**Goal:** every installed `.apk` can be updated with one tap. This must ship in the **first**
`.apk` given to staff, because a phone without it can only be updated by hand.

**What was built**
- **Database** (migration `0045_app_releases.sql`). These are platform tables like `job_runs`,
  with no company and no RLS.
  - `app_releases`: one row per build. A build number is never reused, even after a
    withdrawal.
  - `app_platforms`: the minimum build per platform.
  - `app_installs`: phones per build. The key is an HMAC of the device ID, so it can't be
    joined to `punches`.
- **API** ([app.routes.ts](../api/src/routes/app.routes.ts),
  [appReleases.service.ts](../api/src/services/appReleases.service.ts)):
  - `GET /api/app/version?platform=android` is public, cached for 60 s, and answers
    `{ platform, latest, minimumVersionCode }`.
  - Every response to the app carries `X-Vision-Min-Version`. The app sends
    `X-Vision-Platform` and `X-Vision-App-Version`.
  - Which build each known phone runs is recorded after the response, at most once every
    6 hours per phone.
- **Developer console** (**App releases** button,
  [AppReleasesPanel.tsx](../web/app/ctrl/[secret]/AppReleasesPanel.tsx)):
  - **Publish** a build. The server downloads the `.apk` once, checks it starts like an
    `.apk`, and computes its size, MD5 and SHA-256 itself.
  - **Withdraw** a broken build.
  - Set the **oldest build allowed**. The page shows how many phones that would force to
    update.
  - Refusals that prevent a lock-out:
    - A minimum no published build meets.
    - Withdrawing the only build that meets the minimum.
    - A build number that isn't higher than every earlier one.
- **App** ([src/update/](src/update/)):
  - Checks at launch and whenever the app comes back to the screen, at most every 3 hours.
    Any response carrying a higher minimum triggers a check at once.
  - **Optional:** an "Update available" card on Today, never while a punch or the late-reason
    prompt is open. **Later** hides it for 24 hours for that build. Profile has **Check for
    updates**, which ignores Later.
  - **Required:** the whole app shows **Please update Vision**, with a progress bar and a
    **Check in on the website** way out.
  - **Install:**
    - Downloads to the app's private cache, checks the MD5, and reuses a good earlier
      download.
    - Opens Android's installer. A one-time note first explains "Allow from this source".
    - On iPhone, it opens the App Store page.
  - Android permissions in the build: location, internet, `REQUEST_INSTALL_PACKAGES`,
    vibrate. Background location, storage and "draw over apps" are blocked.

**Why MD5 and not SHA-256 on the phone:** the checksum's job is to catch a broken download.
Android's file API computes MD5 natively without loading 25 MB into JavaScript. Authenticity
comes from the signing key: Android refuses an update signed with any other key. The server
keeps the SHA-256 for checking by hand.

**Not built yet: over-the-air updates** (`expo-updates`, small fixes without a new `.apk`).
They need an update server: Expo's EAS Update with an Expo account, or a self-hosted one. Each
change means a new `.apk` until one is chosen. The in-app prompt makes that one tap for staff.

**Status (2026-12-22): code written, not yet run on a phone.**
- Checked:
  - `pnpm typecheck` (all packages) and ESLint.
  - `expo-doctor` 20/20 and the Android bundle builds.
  - The generated Android manifest's permissions.
  - API tests without Docker: 256 pass. Web tests: 475 pass.
  - Migration 0045 and every query in `appReleases.service.ts` against PostgreSQL (PGlite),
    as the real app and console roles:
    - Every refusal fires: minimum above latest, the withdraw lock-out, a build number not
      higher, http, a non-App-Store iPhone link.
    - The console role can't write.
    - The checksum constraint holds.
  - `fetchFileFacts` against a local file server: an `.apk`, an HTML page, a 404 and an
    unreachable host.
- `tests/appReleases.test.ts`, the route tests: 11 / 11 pass (run 2026-12-22 with Docker).
- Not checked yet: installing 1.0.1 over 1.0.0 on a real phone.

**How to ship a build**
1. In `app.config.ts`, raise `VERSION` (e.g. `1.0.1`) and `VERSION_CODE` (e.g. `2`).
2. Build the signed release `.apk` with the same key as every earlier build:
   `pnpm --filter @liveattendance/mobile build:apk` (phase 6).
3. Install it over the previous one on a test phone, and check you're still signed in.
4. Upload it to the server under its own name, e.g. `/app/vision-1.0.1.apk`. Never replace an
   existing file.
5. Developer console → **App releases** → **Publish**: build number, version, the link and
   "what's new".
6. Only when a build is broken or unsafe: raise **Oldest build allowed**, after checking the
   phone counts.

**Done when:** installing 1.0.1 over 1.0.0 from the in-app prompt keeps the login and data, and
a raised minimum blocks 1.0.0 with a working way out.

### Phase 3: Parity with the website (without face check-in)

**Status: built, checked off the phone.** Face check-in moved to a later update (see 3b).

What was built:

- **Offline punch queue** (`src/punch/outbox.ts`, `useOutbox.ts`). The rules of
  `apps/web/lib/punchOutbox.ts`: a punch is queued only when the server could not be reached
  (`isUnreachable`: no signal, or 502/503/504 from the proxy), with the id, time, position and
  late reason fixed at the tap. Sent oldest first, one at a time, stopping at the first failure
  that will be retried. Only the signed-in person's punches are sent. A punch still on the phone
  after 23 hours is given up on and the person is told, because the API refuses one older than
  24 hours.
  - Stored as JSON in the app's own documents folder, written to two files in turn with a
    number, so a phone that dies mid-write keeps the previous copy.
  - Sent at launch, when the app comes back to the front, every minute while it is open, and
    by **Send now**. Nothing runs in the background (that is phase 5).
  - **The day is shown with the queue laid over it** (`todayState(data, queued)`): a check-in
    made offline shows "Working" and offers CHECK OUT, so nobody taps CHECK IN twice. A new
    punch made while others are queued goes behind them, never ahead.
  - **One step past the website: a late check-in is held, not lost.** Sent from the queue, a
    check-in can be refused with "a reason is needed" (428), because nobody could be asked
    offline. The website gives that punch up. The app keeps it with its original time, asks for
    the reason on Today, and holds the punches behind it until then, so the check-out never
    arrives first.
  - Any other refusal stays on Today as "not recorded", with the server's reason and "tell your
    manager", until the person taps OK.
- **Leave tab** (`app/(tabs)/leave.tsx`): the person's requests with their status and the
  owner's note, and **Apply for leave** with a calendar (tap the first day, then the last),
  Paid / Unpaid / Sick, and an optional reason. Checked with `LeaveRequestCreate` before
  sending. The year's holidays are listed below, and they are marked on the calendar.
- **Notices** on Today, from `GET /me/notices`: the urgent unread announcement with **I have
  read this**, holidays today or in the next two days, and **What time did you leave?** for a
  day with no check-out. The time is chosen with −1 h / −15 m / +15 m / +1 h buttons, kept
  between the check-in and now (the range the server accepts). There is no keyboard, and no
  12/24-hour mix-up.
- **Notices screen** (`app/announcements.tsx`): every announcement, current first. Opening it
  marks them read.
- **Changing today's late reason** (`PUT /me/attendance/:id/late-reason`), while the server
  allows it (today only).

Not in the app, on purpose:

- **Show my card.** The card's barcode is the employee's ID, which never changes, so a
  screenshot on a phone works like a card lent to a friend. Whether a phone may stand in for the
  card is the owner's rule to make: it needs a Rules switch first, and then a code that changes
  (signed and short-lived) rather than the ID.
- **Join a company by QR.** The QR opens the website's join page, which works from the phone's
  camera without the app.

Checks run: `tsc` and ESLint clean. The Android bundle builds (3.3 MB). The queue was run under
Node with fake storage and network: order, per-person filtering, the hold behind a late
check-in, adding the reason (same id), giving up after 23 hours, and the two-file save all
pass. **Not yet on a real phone.**

**Done when (on a phone):** a punch made in airplane mode shows at once, arrives with its
original time once signal is back, and a late one asks for its reason and then arrives.

### Phase 3b: Face check-in (a later update)

Camera, the same face check and liveness rules the website runs (`apps/web/lib/face.ts`), the
punch photo uploaded to R2 by presigned URL (invariant 9), and face descriptors kept in the
offline queue as the website does. Until then, a company with face check-in on is sent to the
website, as in phase 1.

**Done when:** a company with face check-in on can use the app for every daily task.

### Phase 4: Office Wi-Fi check-in (app open)

**Status: built, checked off the phone.** Needs migration `0046_office_wifi.sql` applied
before the API is deployed.

How it works:

- **The owner adds the Wi-Fi names** on the website: Rules → **10. Office Wi-Fi**. Two switches
  sit there as well:
  - **Office Wi-Fi counts as being at the office.** Off by default. When on, the app checks
    people in by itself.
  - **Check the office area at check-out.** On by default. Off means people can check out
    after they have left.
- **The routers are learned, not typed.** A name proves nothing, because anyone can give a
  hotspot the office's name. The app sends the name and the router's address (BSSID) with
  each punch. A router becomes **trusted** when three different people have checked in on it
  from inside the GPS area, or when the owner types its address in. One person's hotspot never
  reaches three. The owner can see each router ("learning · 2 of 3 people", "trusted") and
  forget one.
- **The punch** (`attendance.routes.ts`): on a trusted router of an office name, the office
  area is not needed. A weak indoor fix or a position outside the area neither refuses nor
  flags the punch. The position is still recorded, and the punch is stored with
  `source = 'wifi'`. The evidence panel then says "On office Wi-Fi". Anything less than a
  trusted router is judged by GPS, as before.
  - Trusted routers are loaded into the rules cache with the rules, so the check is a lookup
    in memory: no extra query, and it still works while the database is down.
  - The learning write happens after the punch is in the outbox, is never waited on, and a
    failed one only loses that one sighting.
- **The app** reads the Wi-Fi with `@react-native-community/netinfo` (`src/wifi/`).
  - Android names the network only while the location permission is granted, which a punch
    already asks for.
  - **Automatic check-in** (`useAutoCheckIn`): when the app opens, comes back to the front, or
    joins a network while open, on one of the office's names, with no check-in today, it checks
    in with no tap. It runs once a day per person, recorded on the phone, so it never repeats:
    not after a check-out, not after a refusal, not on a holiday, not on reopening. It never
    shows a permission prompt.
  - **Quick position:** on an office name, or for a check-out the owner lets off the area, any
    recent rough fix is used, so the punch takes about a second. If the server needed GPS after
    all (router not trusted yet), it takes a proper fix and tries once more by itself.
  - Wi-Fi details are fixed at the tap and kept in the offline queue like the position.

Changed from the plan, on purpose:

- **No "Add this Wi-Fi" button in the app.** The app signs in employees, not owners. Learning
  from three people does the same job without the owner standing in the office, and it is
  safer: a router added from one phone could be that phone's own hotspot.
- **Company-wide, not per group.** Wi-Fi names apply to everyone. Groups (rule variants) can
  come later if a company needs them.
- **Designate Owners can't open the Wi-Fi card.** Its routes are not in the delegate route
  map (`delegateAccess.service.ts`), so they are refused, and the card hides itself for them.
- **iPhone:** reading Wi-Fi there needs Apple's "Access Wi-Fi Information" entitlement, which
  needs a paid developer account. Until then an iPhone punches by GPS.

What it can't defend against: a modified app can report a router address it learned earlier.
That is the same standing as a faked GPS position. Where the face check is on, it still proves
the person.

Checks run:

- `pnpm typecheck` passes for all packages. ESLint is clean.
- API tests without Docker: 256 pass. Website tests: 475 pass.
- `expo-doctor` 20/20. The Android bundle builds. The manifest gains `ACCESS_WIFI_STATE` and
  `ACCESS_NETWORK_STATE`, nothing else.
- **PGlite**, against migration 0046 as the app role with tenant settings: owner-only names
  and routers; a person can record a sighting of themselves only; another company can't touch
  them; trusted after three people; the hotspot stays untrusted; the cache load; forgetting;
  learning stops at 200 addresses per name; removing a name removes everything under it.
- Pure checks of the matcher, the address schema and the app's Wi-Fi reading.
- `tests/officeWifi.test.ts`, with the end-to-end punch cases: 23 / 23 pass (run
  2026-12-22 with Docker). `tests/delegates.test.ts` (41 / 41) now lists the six office
  Wi-Fi routes as owner-only (`OWNER_ONLY_ROUTES`).
- **Not yet on a real phone.**

**Done when (on a phone):** opening Vision on a saved office Wi-Fi records a check-in in about
a second with no tap, a second open does nothing, and a different Wi-Fi falls back to GPS.

### Phase 5: Fully automatic (app closed)

Built, without a custom Kotlin module (see "Changed from the plan" below). What wakes the app
when it is closed:

- **The office geofence** (`expo-location` + `expo-task-manager`): Android's geofence, the
  iPhone's region monitoring, around the person's own office area, at least 100 m (smaller
  ones are unreliable on Android). Arriving starts the check.
- **A periodic check** (`expo-background-task`: WorkManager on Android, BGTaskScheduler on
  iPhone), at most every 15 minutes, when the phone allows it. It catches a missed geofence,
  works for companies with only Wi-Fi names and no area drawn, and puts the geofence back
  after a restart (Android forgets geofences when the phone reboots).

Both run the same check (`src/auto/attempt.ts`), which checks in only when all of these hold:

- the person turned it on, on this phone, and is still signed in;
- the company has office Wi-Fi check-in on (`wifi_punch`), and check-in is by phone, not
  scan-only or face;
- a working day, from two hours before the start of work until the absent cutoff
  (`src/auto/window.ts`, pure, checked), and not a holiday;
- not checked in today, nothing already queued, and not tried yet today (one attempt a day,
  shared with the app-open check of phase 4);
- for the periodic check, the phone is on an office Wi-Fi name or the GPS fix is inside the
  area. The server still decides, with the same rules as a tap: trusted router, area, lateness.

What the person sees:

- "Checked in at 9:02" as a notification. With no signal, the punch waits in the offline
  queue with the time of arrival, and the notification says so.
- A late check-in that needs a reason is not sent; the notification asks them to open Vision.
- "Forgot to check out?" from the phone itself, a full day plus the company's reminder grace
  after the check-in, scheduled however the check-in was made and cancelled at check-out.
- **Setup screen** (Profile → Automatic check-in): location "Allow all the time", then
  notifications, then battery: the maker's own words for Xiaomi / Redmi / POCO (Autostart,
  with a button straight to it), Vivo, Oppo / Realme / OnePlus and Samsung, and a button to
  Android's battery page. Each step shows a tick and re-checks when the person comes back
  from the settings. It says plainly that location is used only on arrival near the office.
- Signing out turns it off and removes the tasks.

Manifest: `ACCESS_BACKGROUND_LOCATION`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED` (for
WorkManager after a restart). No foreground service, so no permanent notification.

**Changed from the plan:**

- **No Kotlin "Wi-Fi connected" receiver.** Since Android 8 an app can't be woken by a
  network change while closed without a foreground service (a permanent notification), and
  custom native code can't be built or checked on this machine yet. The geofence wakes the
  app reliably and the Wi-Fi is read once it is awake.
- **Push notifications (Firebase) deferred.** They need a Firebase project and the server
  sending pushes. Everything above is local notifications from the phone itself. "Your leave
  was approved" waits for push.
- **The iPhone** runs the same code (region monitoring + background task); it needs testing
  once there is an iPhone build (phase 6).

Checks run:

- `pnpm typecheck` passes for all packages. ESLint is clean.
- `expo-doctor` 20/20. The Android bundle builds through the new entry (`index.ts`), with both
  tasks in it. The manifest gains exactly the three permissions above.
- Pure checks of the time window (working days, two hours early, the cutoff, past midnight)
  and of the inside-the-area test (distance and a vague fix).
- **Not yet on a real phone.** Geofence timing, the periodic task and the battery behaviour
  of each maker can only be seen on a phone.

**Done when (on a phone):** on a Xiaomi or Vivo test phone, walking into the office with the
app closed records the check-in within a minute or two and shows the notification.

### Phase 6: Release

Built: everything except the parts that need JDK 17 and the Android SDK, which aren't on
this machine yet, and the parts only the owner of the project can do (marked **You**).

**1. The signing key** (once, ever)

- [plugins/withReleaseSigning.js](plugins/withReleaseSigning.js): Expo's generated project
  signs release builds with the shared *debug* key. The plugin switches the release build to
  Vision's own key and **stops the build with a message when the key isn't set up**, so a
  debug-signed `.apk` can never reach staff (it could never be updated by a correctly signed
  one). Checked against the real generated `build.gradle`; debug builds are untouched.
- [scripts/new-signing-key.ps1](scripts/new-signing-key.ps1) (`pnpm --filter
  @liveattendance/mobile signing-key`):
  - makes the key (PKCS12, RSA 4096, ~27 years) in `%USERPROFILE%\vision-signing\`,
    outside the repo;
  - adds four `VISION_UPLOAD_*` lines to `%USERPROFILE%\.gradle\gradle.properties`;
  - writes the public fingerprint to `release-key.sha256` (commit it).

  It refuses to run twice or to overwrite a key, and asks for the password twice without
  echoing it.
- **You:** run it once JDK 17 / Android Studio is installed, then **back up the `.jks` file
  and the password in two places off the PC** (a USB drive and a password manager). Losing
  either means no phone can ever be updated.

**2. Building a release**

[scripts/build-apk.ps1](scripts/build-apk.ps1) (`pnpm --filter @liveattendance/mobile
build:apk`):

- **Refuses** when:
  - no JDK 17+, no Android SDK or no build-tools;
  - no key or no fingerprint file;
  - `EXPO_PUBLIC_API_URL` is set (it would bake a development address into the app);
  - an `.apk` of this version already exists.
- Also refuses on Windows without long paths (`LongPathsEnabled = 1`, once per PC, as
  administrator; it prints the command) or without the SDK package `cmake;4.4.5`. The C++
  libraries (react-native-worklets, react-native-screens) compile deep inside pnpm's
  `node_modules\.pnpm\…` and pass 260 characters. Android's default CMake 3.22.1 ships a
  ninja that can't use long paths even with the setting on, so
  [plugins/withLongPathCmake.js](plugins/withLongPathCmake.js) makes every C++ module use
  CMake 4.4.5 (ninja 1.13) on Windows. Its header lists the two workarounds that failed.
- Regenerates `android/` from `app.config.ts` (`expo prebuild --clean`). Close any
  terminal sitting inside `android\` first, or the delete fails with EBUSY.
- Builds for ARM phones only (`armeabi-v7a`, `arm64-v8a`): roughly half the size of the
  default build, which also carries emulator code.
- **Checks the signature with `apksigner`** against `release-key.sha256` before the file
  goes anywhere.
- `-PackageOnly` reruns only the check-and-copy step on the last build's `.apk`.
- Writes `dist/apk/vision-<version>.apk` and prints its size, MD5, SHA-256 and the exact
  upload and publish steps.

App icon: the website's maskable icon (the eye on white), as the launcher icon and Android's
adaptive icon; checked in the generated project. `expo-system-ui` added so the app's
light-only style holds on phones in dark mode.

**3. Hosting the `.apk`** (**You**, once per server)

Files live in their own folder, one name per version, never replaced, so they can be
cached forever. The API's "Publish" downloads the file from its public address to compute
the checksums, so upload first, then publish.

Production (Ubuntu, Caddy): make the folder, then add this inside the site block of
`/etc/caddy/Caddyfile`, above `reverse_proxy`, then `caddy validate` and
`systemctl reload caddy`:

```bash
install -d -m 755 /srv/liveattendance/apk
```

```caddyfile
	# Vision .apk downloads (apps/mobile, phase 6). One file per version, never replaced.
	handle_path /app/* {
		root * /srv/liveattendance/apk
		@apk path *.apk
		header @apk {
			Content-Type application/vnd.android.package-archive
			Cache-Control "public, max-age=31536000, immutable"
			defer
		}
		file_server
	}
```

Windows VPS (nginx, shared with other projects): inside **Vision's own** `server` block
only, then `nginx -t` before `nginx -s reload`:

```nginx
    # Vision .apk downloads (apps/mobile, phase 6). One file per version, never replaced.
    location ^~ /app/ {
        alias C:/srv/liveattendance/apk/;
        types { application/vnd.android.package-archive apk; }
        default_type application/octet-stream;
        # add_header here replaces the server block's headers for this location, so the
        # one security header that matters for a download is repeated.
        add_header X-Content-Type-Options nosniff always;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
    }
```

Upload: `scp dist/apk/vision-1.0.0.apk root@<server>:/srv/liveattendance/apk/`, then
check it downloads: `curl -sI https://vision303.duckdns.org/app/vision-1.0.0.apk` should
answer 200 with `application/vnd.android.package-archive`.

**4. Getting it to staff**

- The website's **Get the app** page (`/install`) now carries the Android app once a build is
  published ([AndroidApp.tsx](../web/components/pwa/AndroidApp.tsx),
  [androidApp.ts](../web/lib/androidApp.ts)):
  - **On an Android phone:** a Download button with the version and size, and the five
    steps, each naming the warning the person will meet ("might be harmful", "Allow from
    this source", Play Protect's "Install anyway"). A link opened inside WhatsApp or
    Facebook is told to open in Chrome first, because those often drop downloads.
  - **On a computer:** a QR code of the page and **Print a poster**, for the owner to put in
    front of staff.
  - **On an iPhone:** nothing extra; the website's install steps.
  - **Before the first release:** the page is exactly as it was.
- The QR drawing and poster moved to [components/ui/QrSvg.tsx](../web/components/ui/QrSvg.tsx),
  shared with "QR to join" (its poster is unchanged).

**5. Not done here**

- **Google's developer verification.** Google now requires apps installed outside the Play
  Store to come from a verified developer. It started on 30 September 2026 in Brazil,
  Indonesia, Singapore and Thailand, and is planned worldwide in 2027. No date for India is
  announced. Unverified apps can still be installed through an extra "advanced" flow, which
  staff should not have to face. **You:** register the developer and the app ID
  `in.vision303.attendance` with the signing key's fingerprint in the Android Developer
  Console before it reaches India. See
  [developer.android.com/developer-verification](https://developer.android.com/developer-verification/guides).
- **iPhone.** Needs:
  - an Apple Developer account ($99 a year);
  - an Expo (EAS) cloud build, or a Mac;
  - a 1024 px icon;
  - an unlisted App Store release;
  - a reviewer demo account (owner sign-in needs an emailed code the reviewer can't
    receive).

  Until then iPhones use the website, installed from `/install`.

Checks run:

- `pnpm typecheck` passes for all packages. ESLint is clean, including the plugin.
- Website tests: 483 pass (8 new for the Android download).
- `expo-doctor` 20/20.
- `expo prebuild` with the plugin:
  - release uses `signingConfigs.release`, debug keeps the debug key;
  - the plugin is idempotent and refuses a `build.gradle` it doesn't recognise;
  - the launcher icons are generated.
- Both scripts parse under Windows PowerShell 5.1. Their refusals were run here:
  - the build reads version 1.0.0 / build 1 and stops at the missing key;
  - the key script stops at the missing keytool and creates nothing.
- `/install` screenshotted with a faked published build (headless Chrome), as an Android
  phone and as a Windows PC.
- **First real build, 2026-12-22:**
  - `vision-1.0.0.apk`, built and checked: signer, ID, version, ABIs;
  - the first build (44.3 MB, R8 on) **closed the instant it opened** on a realme P4x
    (Android 16). R8 had removed `androidx.work.impl.WorkDatabase_Impl.<init>`, which
    WorkManager (expo-background-task) creates by reflection at start-up.
    [plugins/withoutCodeShrinking.js](plugins/withoutCodeShrinking.js) turns R8 off; the
    rebuild is 50.7 MB and opens to the sign-in screen on that phone. Crash found with
    `adb logcat -b crash` over USB debugging;
  - toolchain: Android Studio's bundled Java 25 and the SDK in `D:\Android\Sdk`
    (`ANDROID_HOME`);
  - the key was made with `new-signing-key.ps1` and its fingerprint committed in
    `release-key.sha256`.
- **Not yet:** signing in (the production API doesn't have the native-session and
  phase 2–5 routes until this work is deployed), the rest of the app on a phone, and 1.0.1
  over 1.0.0.
- The final manifest carries permissions merged from libraries that the introspected config
  doesn't show. Some need nothing from the person: Firebase messaging, launcher badges,
  install referrer, `WAKE_LOCK`, `FOREGROUND_SERVICE` (declared, never started). Others are
  for features Vision doesn't use: `USE_BIOMETRIC` and `USE_FINGERPRINT` from
  expo-secure-store. Candidates for `blockedPermissions` after a test on a phone.

**Done when:**

- a signed `vision-1.0.0.apk` is downloaded from `/install` on a staff phone and installed
  with the steps on the page;
- `vision-1.0.1.apk`, published from the console, installs over it from the in-app
  "Update now" with the sign-in kept.

### 1.0.1: The website's look

Staff use both the website and the app, so the app now looks like the website does on a
phone (apps/web/components/console/AppShell.tsx), screen by screen:

- **Shell** (`src/ui/shell.tsx`, `app/(tabs)/_layout.tsx`): the navy header with the VISION
  mark, the bell (unread count from `/me/notices`, re-read every minute), the person's name
  in the display face and their company beneath; the navy tab bar Dashboard, Attendance,
  **Live** (the raised disc), Payroll, More. More opens the website's Menu sheet: Rules,
  Holidays, Notifications, Leave, Profile, Automatic check-in, Reset password, Sign out.
  Screens sit on the light sheet with rounded top corners. Live opens first, as the
  website's installed app does.
- **Type and colour** (`src/ui/theme.ts`): the website's light tokens, and its two faces,
  Barlow and Barlow Condensed, built into the app by the `expo-font` plugin. On Android a
  custom font is chosen by file name, so each weight is its own `fontFamily`; `fontWeight`
  is not used.
- **Live**: the website's PunchCard (eyebrow, big time, "7h 11m worked", the two square
  tiles, the faded one white), the "Where you are" card (a GPS watch that runs only while
  Live is on screen with the app in front, and never asks for permission by itself), and
  the Leave card.
- **Dashboard**, **Attendance**, **Payroll**, **Rules**, **Holidays**: the website's screens
  and wording on the same endpoints (`/me/dashboard`, `/me/attendance?from=`,
  `/me/salary?period=`, `/me/rules`, `/me/holidays`). The printable salary slip stays on the
  website: Payroll's "Download slip" opens it there.
- **Credits**: "By Anoop Kumar" and "By JB Crownstone PVT LTD" under the sign-in form, at
  the foot of the Menu sheet and on Profile.
- New native dependencies: `react-native-svg` (the website's icons, the attendance ring) and
  `expo-font`. A new APK is needed; no server change.
- Not carried over yet: the dark theme and the Appearance switch, the Period filter's
  Day/Year/Custom spans (the app moves a month at a time), and push-notification settings.

## Running it

```bash
pnpm install                                   # from the repo root
pnpm --filter @liveattendance/mobile typecheck
pnpm --filter @liveattendance/mobile bundle:android   # checks the JS bundle builds, no Android SDK needed

# With JDK 17 and the Android SDK installed and a phone on USB:
pnpm --filter @liveattendance/mobile android   # builds, installs on the phone, live reload

# A release (phase 6): once, ever, then back the key up
pnpm --filter @liveattendance/mobile signing-key
# every release, after raising VERSION and VERSION_CODE in app.config.ts
pnpm --filter @liveattendance/mobile build:apk
```

Known warning: `pnpm peers check` reports `@react-native/metro-config` 0.89.1 where React
Native's CLI plugin wants 0.88.2. That plugin is only used by `react-native start`, which Expo
replaces, so it doesn't affect the app. It goes away when Expo moves to React Native 0.89.

Point the app at an API with `EXPO_PUBLIC_API_URL`, for example
`EXPO_PUBLIC_API_URL=http://192.168.1.20:4000/api`. On a phone, `localhost` means the phone
itself, so use the PC's LAN address. It defaults to the production API.

## Decisions log

| Date | Decision | Why |
|---|---|---|
| 2026-12-22 | React Native + Expo | One codebase for Android and iPhone, TypeScript like the rest of the repo, reuses `@liveattendance/shared` |
| 2026-12-22 | `.apk` from our own server, no Play Store | No store account needed; updates come from the in-app "Update now" (phase 2) |
| 2026-12-22 | Native sessions return the refresh token in the body, only for body-token sessions | No dependence on the native cookie jar surviving restarts; a web cookie session can never be turned into a body token |
| 2026-12-22 | Keep TypeScript 5.9 although Expo SDK 58 prefers 6.0 (`expo.install.exclude`) | One compiler version for the whole monorepo; the app compiles `@liveattendance/shared` source with the same checker as the API and web |
| 2026-12-22 | Face-check companies are sent to the website in phase 1 | The face check needs the camera and the same models the website runs; doing it halfway would make a refusal the person can't understand |
| 2026-12-22 | Releases are rows the console publishes; the server computes the checksums | A checksum typed by hand with one wrong character would make every phone reject every download |
| 2026-12-22 | The phone verifies MD5; SHA-256 is kept for people | MD5 is what Android's file API computes natively. It catches broken downloads; the signing key handles authenticity |
| 2026-12-22 | Over-the-air updates deferred | They need an update server; until one is chosen, every change is a new `.apk` through the one-tap prompt |
| 2026-12-22 | Office Wi-Fi matched by router BSSID, not public IP | The office IP changes during the day; a BSSID doesn't, and a hotspot named like the office can't copy it |
| 2026-12-22 | Face check-in moved out of phase 3 to a later update | The person's choice; the website keeps serving face-check companies meanwhile |
| 2026-12-22 | A late check-in from the offline queue is held for a reason, not given up | It is somebody's pay and the reason is the only thing missing; the website drops it |
| 2026-12-22 | No "show my card" in the app yet | A static ID on a screen can be screenshotted and shared; the owner should decide, and the code should change |
| 2026-12-22 | Office routers are learned from three different people inside the area, or typed in by the owner | A Wi-Fi name proves nothing, and one person's hotspot must never become trusted |
| 2026-12-22 | Trusted routers live in the rules cache | The punch path gains no query and keeps working offline (invariant 3) |
| 2026-12-22 | No in-app "Add this Wi-Fi" | Owners don't sign in to the app, and a router added from one phone could be its own hotspot |
| 2026-12-22 | Check-out without the area is a company rule (`checkout_location`) | Asked for: people who leave and then remember can still check out |
| 2026-12-22 | App-closed check-in wakes on the office geofence plus a 15-minute periodic task, not a Kotlin Wi-Fi receiver | Android 8+ won't wake a closed app on a network change without a permanent notification; the geofence needs no custom native code |
| 2026-12-22 | Local notifications only; push (Firebase) deferred | Push needs a Firebase project and server work; check-in confirmations and the check-out reminder don't |
| 2026-12-22 | Automatic check-in only on working days, from two hours before the start to the absent cutoff | Being near the office is not arriving for work: a week off, a late visit, a phone left on the desk |
| 2026-12-22 | The person turns it on, on their own phone | It asks for "Allow all the time" location; the company allowing it is not the person agreeing |
| 2026-12-22 | A release build without Vision's key fails instead of using the debug key | One debug-signed .apk in the field could never be updated; every phone would need a reinstall |
| 2026-12-22 | The build checks the .apk's signer against a committed fingerprint | The key file can be swapped or restored wrongly; the fingerprint can't be |
| 2026-12-22 | ARM-only .apk (armeabi-v7a, arm64-v8a) | Every staff phone is ARM; emulator code roughly doubles the download |
| 2026-12-22 | .apk files served by Caddy/nginx from their own folder, not by the API | 25 MB downloads to every phone at once are a web server's job; one file per version can be cached forever |
| 2026-12-22 | The Android download lives on the existing /install page | One link for staff on every device; iPhones and PCs keep the website's install steps |

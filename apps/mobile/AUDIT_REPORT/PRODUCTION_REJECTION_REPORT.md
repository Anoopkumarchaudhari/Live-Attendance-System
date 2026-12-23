# Production approval decision: Vision 1.0.2 (build 3)

## Decision: **REJECTED**

This rejects release to the whole workforce. It isn't a call to rewrite the app: the architecture is
sound, and most blockers are small fixes. 1.0.2 may stay on the existing pilot phones while 1.0.3 is
prepared, because nothing found loses data that is already recorded.

## 1. Why it is rejected

An attendance app has two jobs: record arrival reliably and show the record truthfully. 1.0.2 fails
both in common, reproducible cases:

- **It can't check in when started without signal** (VIS-001), and its banner says it can.
- **It shows wrong attendance counts**: half days are counted twice on the Dashboard (VIS-002, seen on
  the test phone: "Present 5 · 7 of 7 days" against 3 present and 2 half days).

## 2. What makes it unsuitable for production now

- **No automated tests** (VIS-007). The offline queue, the late-reason hold and the time window are
  money-relevant logic with no test that fails when they break.
- **Load the backend can't afford at the target scale.** About 1,667 req/s of notice polling (VIS-004)
  and about 222 req/s of background polling (VIS-005) at 100,000 employees, mostly while nobody looks
  at the app.
- **The network layer can hang forever** (VIS-003). A captive-portal Wi-Fi freezes the punch and the
  whole queue behind it.

## 3. Unacceptable problems

VIS-001 (core function blocked), VIS-002 (wrong figures shown to staff), VIS-007 (no tests).

## 4. Problems that damage user trust

- VIS-002: two screens disagree about the same month ("Present 5" against "Working days 5" and 3 P
  rows).
- VIS-006: the Dashboard says "Not checked in yet" right after a check-in.
- VIS-020: "It will show on your day in a moment" is still shown half an hour later.
- VIS-012: a refused punch is retried for 23 h and then explained with the wrong reason.
- VIS-036: precise background location is collected with no privacy notice in the app.

## 5. Usability problems

- VIS-009: the Check-in button and the punch result can be below the fold.
- VIS-022: the disabled tile looks like the active one.
- VIS-024: the header uses 22 % of every screen.
- VIS-023: a double tap on More opens the sign-out dialog.
- VIS-011: no keyboard avoidance.
- VIS-026: mixed vocabulary.
- VIS-021: the calendar grid is misaligned.

## 6. Performance problems

- **Startup:** measured about 3 s of blank screen and content within ≤ 6 s on a recent phone
  (VIS-025).
- **Size:** a 55.8 MB APK with R8 off (VIS-018).
- **Rendering:** 184 MB PSS and 7.9 % janky frames over a normal browsing session; Live re-renders every
  second (VIS-048).

## 7. Security risks

None is critical. The base is good: Keystore tokens, no cleartext, tight exports, a checked signing
key. Open items:

- VIS-017: the in-app update installs whatever URL the server returns.
- VIS-035: unneeded permissions.
- VIS-019: a free DuckDNS host with no pinning.
- VIS-015: background location tasks survive a server-side sign-out.

## 8. Problematic architectural decisions

- **Rendering depends on a live fetch.** There's no persisted read model, which is the root of VIS-001
  and VIS-025.
- **Timer polling instead of focus/resume refresh** (VIS-004, VIS-006).
- **Type casts instead of the shared Zod contract** (VIS-016). This drift class produced VIS-002.
- **God screens with duplicated punch logic** (VIS-033).
- **R8 turned off** to work around one missing keep rule (VIS-018).

## 9. Must be fixed before reconsideration

| Must | Issue | Proof required |
|---|---|---|
| ✔ | VIS-001 | Airplane-mode cold start → check-in queued → arrives with its original time (device) |
| ✔ | VIS-002 | Counts match Attendance on the device, app *and* website |
| ✔ | VIS-003 | Hotspot with no internet: the punch is saved within 20 s |
| ✔ | VIS-004, VIS-005 | No background `/me/notices`; no night-time `/me/rules` calls (server log for one phone) |
| ✔ | VIS-006 | Dashboard updates after a check-in without a pull |
| ✔ | VIS-007 | Unit tests for outbox, today, window and errors run green |
| ✔ | VIS-008, VIS-010 | TalkBack reads the fields and announces the punch result; no text under 12 sp |
| ✔ | VIS-009, VIS-011 | Tiles visible with 3 notices on a 360×640 dp screen; late-reason Submit visible over the keyboard |

Then repeat FINAL_RELEASE_CHECKLIST.md on at least two phones (one small, one Xiaomi or Vivo for the
background behaviour).

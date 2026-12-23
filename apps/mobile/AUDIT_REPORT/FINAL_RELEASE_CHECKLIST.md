# Final release checklist: gate for 1.0.3

Tick only after doing the check. The "1.0.2" column records today's state.

## Blockers

| ✔ | Check | 1.0.2 |
|---|---|---|
| ☐ | Airplane mode, force-stop, open Vision: the CHECK IN tile is shown; a tap queues the punch; online again, it arrives with the original time (VIS-001) | FAIL (code) |
| ☐ | Dashboard ring equals the Attendance tab (Present = full days only; "N of N" = days attended) on the app **and** website (VIS-002) | FAIL |
| ☐ | A hotspot with no internet: the punch is saved on the phone within 20 s; no endless spinner (VIS-003) | not tested |
| ☐ | App in the background for 10 min: no `/me/notices` calls from that phone in the server log (VIS-004) | FAIL (code) |
| ☐ | Overnight: no `/me/rules` calls from an auto-on phone outside the working window (VIS-005) | FAIL (code) |
| ☐ | Check in on Live, then open Dashboard: "You are checked in" without a pull (VIS-006) | FAIL (code) |
| ☐ | `pnpm --filter @liveattendance/mobile test` exists and passes (VIS-007) | FAIL |
| ☐ | TalkBack: sign-in fields read their names; a punch result is spoken (VIS-008) | FAIL (code) |
| ☐ | No `fontSize` under 12 in `apps/mobile` (VIS-010) | FAIL |
| ☐ | 360×640 dp with 3 notices: the tiles are visible without scrolling (VIS-009) | not tested |
| ☐ | Late check-in: the reason field and Submit stay above the keyboard (VIS-011) | not tested |

## Build and signing

| ✔ | Check | 1.0.2 |
|---|---|---|
| ☐ | VERSION and VERSION_CODE raised in step (1.0.3 / 4) | — |
| ☐ | `pnpm typecheck` and ESLint green | PASS |
| ☐ | `build-apk.ps1` signer check = `release-key.sha256` | PASS |
| ☐ | `aapt2 dump badging`: no debuggable, the permission list as intended (VIS-035) | extra permissions |
| ☐ | No dev URL in the bundle (string scan) | PASS |
| ☐ | Cold start ×3 has no crash; `logcat -b crash` empty | PASS |
| ☐ | If R8 is re-enabled: the app opens and the background task registers (WorkManager) | n/a |

## Install and update path

| ✔ | Check | 1.0.2 |
|---|---|---|
| ☐ | Install over the previous version from the in-app "Update now": still signed in, queue kept | not tested |
| ☐ | A raised minimum blocks the old build, the website way-out works, **and queued punches still send** (VIS-013) | not tested |
| ☐ | Update with a wrong-host or http URL is refused (VIS-017) | FAIL (code) |
| ☐ | The APK downloads from `/install` on a staff phone with the documented steps | not tested |

## Device matrix

| ✔ | Device / setting | Result |
|---|---|---|
| ☐ | realme RMX5108, Android 16, 360×800 dp | partially tested on 1.0.2 |
| ☐ | A small phone, 360×640 dp | — |
| ☐ | Xiaomi/Redmi or Vivo: walk in with the app closed, check-in within 1–2 min, notification | — |
| ☐ | Font scale 2.0 on every screen: no clipped text | — |
| ☐ | 3-button navigation: the tab bar isn't covered | — |
| ☐ | Android 8–9 phone, if any staff use one | — |

## Functional pass (on the device, with a test account, not a real employee)

| ✔ | Flow |
|---|---|
| ☐ | Sign in → close → reopen: still signed in |
| ☐ | Check in inside the area; check out with confirmation; both times shown on Live, Dashboard and Attendance |
| ☐ | Late check-in asks for a reason; the punch carries it |
| ☐ | Outside a strict area: a readable refusal with the distance |
| ☐ | Apply for leave (range, type, reason) → appears under My requests |
| ☐ | Forgotten check-out sheet: the time chosen is accepted |
| ☐ | Sign out → sign-in screen; auto check-in turned off; the old refresh token refused |
| ☐ | A pending account sees only the pending screen |

## Privacy and distribution

| ✔ | Check |
|---|---|
| ☐ | A privacy notice is reachable in the app (VIS-036) |
| ☐ | Developer verification registered for `in.vision303.attendance` (before it applies in India) |
| ☐ | The production domain decision made (VIS-019) |
| ☐ | Google Play is **not** planned. If it ever is: remove self-update and `REQUEST_INSTALL_PACKAGES`, and complete the background-location declaration and Data safety form |

# Performance audit

Measured and inferred results are kept apart. The device is a recent mid-range phone (realme RMX5108,
Android 16). Cheaper staff phones (2–3 GB RAM, older SoCs) will be slower, so treat these figures as
the best case.

## A. Measured on the device

| Metric | Result | Method |
|---|---|---|
| Cold start, first frame | **409 / 350 / 356 ms** | `am kill` (process gone, scheduled work kept) then `am start -W`, ×3 |
| Cold start, what the user sees | **about 3.0 s of grey screen with a spinner**, then the header; the check-in card visible **≤ 5.7–6.0 s** | timed screenshots (screenshot 16) and uiautomator polling. Polling adds delay, so these are upper bounds |
| Warm/hot start (from Home) | **127 / 89 ms** | `am start -W`, HOT |
| Memory after browsing every tab | **PSS 184 MB**, RSS 226 MB (Java heap 14 MB, native heap 18 MB, code 44 MB, graphics 22 MB) | `dumpsys meminfo` |
| Frames over the session (2,518 frames) | **7.94 % janky**; p50 8 ms, p90 12 ms, p95 14 ms, **p99 65 ms**; 139 slow UI-thread frames | `dumpsys gfxinfo` |
| Crashes / ANRs | none | `logcat -b crash`, no ANR dialog |
| APK size | **55.8 MB** download; dex 28 MB uncompressed (3 files), native libs 39 MB (two ABIs), JS bundle 3.0 MB | `unzip -l` |

## B. Inferred from code (not measured)

| Area | Finding | Issue |
|---|---|---|
| Startup | Nothing is drawn until the session restore and the first fetch finish, and there's no cached day. The 3 s blank is mostly network plus JS start | VIS-025, VIS-001 |
| Network requests | Notices every 60 s, in the background too. The background task fetches rules every 15 min, day and night. Expected API load at 100k phones: about 1,667 req/s + about 222 req/s + token churn | VIS-004, VIS-005 |
| Duplicate requests | Dashboard month changes can race (no stale-response guard) | VIS-030 |
| Hanging requests | No timeout, so a spinner can run forever | VIS-003 |
| Re-rendering | Live re-renders the whole 932-line screen every 1 s (cooldown) or every 30 s; only the clock needs it | VIS-048 |
| Object churn | A new `Intl.DateTimeFormat` on every format call (`format.ts`); calendar and list styles built inline | VIS-049 |
| Lists | Month lists are at most 31 rows in a ScrollView. Acceptable at this size; FlatList isn't needed | — |
| Images | Only two small PNGs (icon, logo) and SVG icons. Nothing to optimise | — |
| Battery | GPS runs only while Live is in front (good); a 15-minute WorkManager job; geofence wake-ups. The background network calls in VIS-005 are the avoidable part | VIS-005 |
| Main thread | No synchronous heavy work found; file I/O is async (expo-file-system) | — |
| Size | R8 off (no shrinking); about 7 MB of unused reanimated/worklets native code | VIS-018 |

## C. Not tested

- **Macrobenchmark / Android Profiler traces:** no benchmark module, and the release build isn't profileable.
- **Slower phones:** only one device was available.
- **Battery drain over a working day:** needs a day-long test with `dumpsys batterystats`.
- **Network throughput, slow network:** not throttled on the owner's phone.

## D. Recommendations, in order of payoff

1. Cache the last good day and draw it at once; show a branded splash until the session resolves (VIS-001, VIS-025).
2. Poll only in the foreground, with jitter; check locally first in the background task (VIS-004, VIS-005).
3. A 20 s request timeout (VIS-003).
4. Move the ticking clock into its own small component (VIS-048).
5. Turn R8 back on with the WorkManager/Room keep rules, and check whether expo-router's reanimated can be left out (VIS-018).

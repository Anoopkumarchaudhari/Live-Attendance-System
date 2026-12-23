# Improvement roadmap: towards 1.0.3

**Ground rules:**
- Fix in shared code once; no rewrite.
- Every fix carries the check named in ISSUE_REGISTER.md.
- No new dependency without a reason. The only one proposed is `jest-expo` (dev only).

Effort: S = under half a day, M = 1–3 days.

## PHASE 1: Critical bug fixes (blocks release)

| Change | Files | Issue | Effort |
|---|---|---|---|
| Persist the last good `/me/attendance` and render from it; always draw the punch tiles | `src/api/useApiData.ts` (or a small `src/punch/dayCache.ts`), `app/(tabs)/index.tsx:91,432` | VIS-001 | S–M |
| Count half days once (app **and** website); check the leaderboard | `app/(tabs)/dashboard.tsx:576-583`, `apps/web/components/console/dashboard/EmployeePanels.tsx:155-162`, `apps/api/src/services/leaderboard.service.ts:78,86` | VIS-002 | S |
| 20 s request timeout mapped to "unreachable" | `src/api/client.ts:74` | VIS-003 | S |

- **Priority:** P0.
- **Dependencies:** none.
- **Outcome:** check-in always possible; true counts; no endless spinner.
- **Tests:** a unit test for the timeout mapping. On the device: airplane-mode cold start; a hotspot with no internet; counts against the Attendance tab.

## PHASE 2: Functional corrections

| Change | Files | Issue |
|---|---|---|
| Reload on focus | `src/api/useApiData.ts` (`useFocusEffect`) | VIS-006 |
| Poll notices only while active, every 5 min with jitter and backoff | `src/ui/shell.tsx:22,37` | VIS-004 |
| Background task: local checks first, rules at most daily | `src/auto/attempt.ts:58-85` | VIS-005, VIS-053 |
| 403 is final unless it is a session code | `src/api/errors.ts:53` | VIS-012 |
| Drain the outbox from the root provider, not from Live | `app/_layout.tsx`, `src/punch/useOutbox.ts` | VIS-013 |
| Clear "offline" on the first success; turn auto off when the server ends the session | `src/session/SessionContext.tsx:60,69` | VIS-014, VIS-015 |
| Drop the auto-check-in note once the day shows it | `app/(tabs)/index.tsx` | VIS-020 |
| Guard against stale month responses | `dashboard.tsx:183,195`, holidays, payroll | VIS-030 |
| `try/finally` and a busy flag per step | `auto-checkin.tsx:39-71,92-98` | VIS-031 |
| Small correctness items | `leave.tsx:44`, `UpdateContext.tsx:89`, `attempt.ts:124` | VIS-050, VIS-051, VIS-054 |

- **Priority:** P0 for VIS-004/005/006, P1 for the rest.
- **Depends on:** Phase 1.
- **Tests:** unit tests for `errors`, `window`, `today`. On the device: punch on Live, then Dashboard updates.

## PHASE 3: UI/UX redesign (targeted, not a restyle)

| Change | Files | Issue |
|---|---|---|
| Punch card first, result under the tiles, notices below | `app/(tabs)/index.tsx:363-440` | VIS-009 |
| Muted disabled tile ("Checked in 12:02") | `index.tsx` tile styles | VIS-022 |
| Compact header (one 56 dp row); name on Dashboard/Live only | `src/ui/shell.tsx` | VIS-024 |
| Move Sign out away from the More tab | `src/ui/shell.tsx` (menu sheet) | VIS-023 |
| Branded splash until the session resolves | `app.config.ts` (`expo-splash-screen`), `app/_layout.tsx` | VIS-025 |
| Fix calendar rows (7 equal cells) | `dashboard.tsx` calendar | VIS-021 |
| One vocabulary (Check in/out, Live, Present = full days) | copy across screens | VIS-026 |
| Keyboard avoidance in sheets and forms | `src/ui/sheets.tsx`, `sign-in.tsx`, `leave.tsx` | VIS-011 |
| Payroll as one list card; hide "Download slip" without a salary; no red zeros | `payroll.tsx` | VIS-042, VIS-043 |
| Remove credits from the menu and sign-in (keep them in Profile → About); add a Privacy link | `shell.tsx`, `sign-in.tsx`, `profile.tsx` | VIS-045, VIS-036 |

- **Priority:** P1.
- **Depends on:** Phase 1 (VIS-001 changes the Live layout).
- **Tests:** screenshots on 360×640 and 360×800 dp with 0 and 3 notices.

## PHASE 4: Typography, spacing, design system

| Change | Files | Issue |
|---|---|---|
| Add `type`, `space`, `layout` tokens (TYPOGRAPHY_AND_SPACING_AUDIT.md §3, §6) | `src/ui/theme.ts` | VIS-034 |
| Replace the 21 sizes; nothing under 12 sp | every screen | VIS-010 |
| One `Card`, `Button`, `StatusChip`, `ErrorState`; delete the local copies | `src/ui/components.tsx`, `payroll.tsx:165`, `shell.tsx:256,409` | VIS-034, VIS-029 |
| Fix contrast tokens; give Leave its own colour | `src/ui/theme.ts`, `src/ui/status.ts` | VIS-027 |
| Small copy and format fixes | `format.ts`, chips | VIS-037–041, VIS-044, VIS-046, VIS-047 |

- **Priority:** P2.
- **Depends on:** Phase 3, which decides the layouts.
- **Tests:** grep for any raw `fontSize`/hex outside `theme.ts`; screenshot diff.

## PHASE 5: Architecture and code quality

| Change | Files | Issue |
|---|---|---|
| One `punchFlow` used by the tap and the background task; one `geo.ts` | `index.tsx`, `src/auto/attempt.ts:110-176`, `useLiveFix.ts:87` | VIS-033 |
| Split Live and Dashboard by job (cards as components) | `app/(tabs)/index.tsx`, `dashboard.tsx` | VIS-033 |
| Parse responses with the shared Zod schemas | `src/api/client.ts:122`, type copies in `today.ts`, `punch.ts`, `notices/types.ts` | VIS-016 |
| Unit test suite (outbox, today, window, errors, punchFlow) | new `*.test.ts` next to each module, `package.json` script | VIS-007 |

- **Priority:** P1 for the tests (do them *before* Phase 2's refactors), P2 for the rest.
- **Tests:** the suite itself in CI.

## PHASE 6: Performance

| Change | Files | Issue |
|---|---|---|
| Re-enable R8 with WorkManager/Room keep rules; test the launch | `plugins/withoutCodeShrinking.js` → keep rules | VIS-018 |
| Isolate the ticking clock | `index.tsx:80,96-99` | VIS-048 |
| Cache `Intl.DateTimeFormat` | `src/ui/format.ts` | VIS-049 |
| Investigate leaving reanimated/worklets out (via expo-router) | `app.config.ts`, metro/autolinking | VIS-018 |

- **Priority:** P2.
- **Outcome:** APK about 30–35 MB (estimate), fewer re-renders.
- **Tests:** a cold start ×3 with `am start -W`, `dumpsys gfxinfo` against this report's baseline (PERFORMANCE_AUDIT §A).

## PHASE 7: Security and accessibility

| Change | Files | Issue |
|---|---|---|
| Update URL must be https + own host; verify the package and signer before installing | `src/update/install.ts` | VIS-017 |
| Block unneeded permissions | `app.config.ts` `blockedPermissions` | VIS-035 |
| Move to an owned domain (plan the cut-over with an app update) | `app.config.ts:131`, `src/config.ts:9`, server | VIS-019 |
| Field labels, live regions, header/button roles, 48 dp targets | `src/ui/components.tsx`, `shell.tsx`, `Calendar.tsx` | VIS-008, VIS-028 |
| Privacy notice | `profile.tsx` + hosted page | VIS-036 |
| Sign with v2+v3 | build config | VIS-056 |

- **Priority:** P1 for accessibility (VIS-008) and privacy, P2 for the rest.
- **Tests:** a TalkBack walk-through; `aapt2 dump badging` permission list; an update test with a wrong-host URL (refused).

## PHASE 8: Regression testing and release preparation

1. `pnpm typecheck`, ESLint, unit tests: all green.
2. Build `vision-1.0.3.apk` (VERSION 1.0.3, VERSION_CODE 4) with `build-apk.ps1`; the signer check passes.
3. Install **over 1.0.2** on the test phone: still signed in, queue kept.
4. Run FINAL_RELEASE_CHECKLIST.md on two phones: one 360×640 dp, and one Xiaomi or Vivo for background behaviour.
5. Publish in the console; watch `/me/notices` and `/me/rules` request rates for 24 h.

## Implement first

**VIS-001 → VIS-002 → VIS-003 → VIS-006 → VIS-004/005 → VIS-007 (tests) → VIS-008/010/009.**

The first five together are roughly two days of work, and they remove every reason for rejection
except the missing tests.

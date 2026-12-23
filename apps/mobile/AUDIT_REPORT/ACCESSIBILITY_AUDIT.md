# Accessibility audit

**Method:**
- `uiautomator` dumps of every reachable screen on the device: labels, roles, enabled state and touch-target size (480 dpi, so px ÷ 3 = dp);
- a code review of every `.tsx` file (appendix A §5);
- computed WCAG contrast ratios (appendix C).

TalkBack itself was not switched on (it is a system setting on the owner's phone), so spoken output is
inferred from the accessibility tree.

## 1. What works

- **Labels:** every tab, the bell, the month arrows, Check in, Check out, Request leave, Download slip and every More item expose a `content-desc`.
- **State:** the disabled CHECK IN reports `enabled=false`.
- **Text size:** user font scaling is never disabled (`allowFontScaling` is not turned off anywhere).
- **Core text colour:** ink on paper passes AA.
- **Copy:** plain and short, with what to do next in most refusals.

## 2. Problems

| # | Problem | Evidence | WCAG / Android | Issue |
|---|---|---|---|---|
| 1 | Text inputs have no accessible name: TalkBack reads "Edit box" for email and password | `components.tsx:203-210` | 1.3.1, 4.1.2 | VIS-008 |
| 2 | No live regions or announcements: punch results, refusals and errors are silent | grep: 0 uses | 4.1.3 | VIS-008 |
| 3 | Text 9–11 sp | `dashboard.tsx:543,761`; `shell.tsx:315,343,371` | Android ≥ 12 sp guidance | VIS-010 |
| 4 | Contrast under 4.5:1: success banner 4.08, warn 4.27, Present/Holiday chips 3.99/3.78, Live label 3.16, past holidays 2.13, input border 2.01 (3:1 needed), progress track 1.03 | appendix C | 1.4.3, 1.4.11 | VIS-027 |
| 5 | Status told by colour alone: Absent and Leave use the **same** colour; calendar cells rely on a 9 sp letter plus a colour | `status.ts:16-17` | 1.4.1 | VIS-027 |
| 6 | Touch targets under 48 dp: bell 40×40, menu Close 24×24, month title 32 tall, sign-in links, leave chips, calendar cells 27–44 | uiautomator + code | Android 48 dp | VIS-028 |
| 7 | No heading roles anywhere (`accessibilityRole="header"`: 0), so TalkBack users can't jump between sections | code | 1.3.1, 2.4.6 | add |
| 8 | Many `Pressable`s with no `accessibilityRole="button"` | appendix A §5 | 4.1.2 | add |
| 9 | Leave-picker "‹ ›" month arrows have no labels | `Calendar.tsx:39-41` | 1.1.1 | add |
| 10 | Errors appear at the top of the scroll view, possibly off-screen, and focus doesn't move to them | `index.tsx:370-380` | 3.3.1 | VIS-009 |
| 11 | Keyboard can cover fields and Submit | `sheets.tsx`, `sign-in.tsx` | 2.4.11 (focus not obscured) | VIS-011 |
| 12 | Long runs of condensed all-caps text | 14 `uppercase` uses | readability | TYPOGRAPHY §1 |
| 13 | Disabled tile looks enabled (sighted users) | screenshot 04 | 1.4.11 | VIS-022 |

## 3. Not tested

- TalkBack navigation order and spoken output (live), switch access, external keyboard.
- Font scale 1.3× and 2.0× on the device: the fixed-size containers in TYPOGRAPHY §2 are the likely clipping points.
- Display size (zoom) settings.

## 4. Smallest set of changes with the biggest effect

1. `Field`: `accessibilityLabel={label}`.
2. `Banner`: `accessibilityLiveRegion` (`assertive` for errors, `polite` otherwise).
3. A 12 sp minimum through the type tokens.
4. Darken the success/warn/chip ink tokens, and give Leave its own colour.
5. `hitSlop` to 48 dp on the bell, Close and the chips.
6. `accessibilityRole="header"` on `PageTitle` and card titles; `accessibilityRole="button"` on the shared `Pressable` wrapper.

These are all changes to shared components, so each fixes every screen at once.

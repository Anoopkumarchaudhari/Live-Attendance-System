# Typography, spacing and design-system audit

Counts come from a full read of the screens and `src/ui/` (appendix A §2–4). The visual checks are from
the device screenshots.

## 1. Typography: what exists

- **Faces:** Barlow (400/500/600/700) and Barlow Condensed (400/600/700), bundled with `expo-font`, the
  same as the website. This is a deliberate, consistent pairing and should be kept.
  - `fonts.display` (Condensed 400) is bundled but **used 0 times**. Drop the file.
  - Field labels use the system `monospace` (`theme.ts:73`), which differs by phone maker. It's the odd
    face out next to Barlow.
- **Scale:** **none.** `theme.ts` has family tokens only. There are **21 fixed `fontSize` values**:
  - 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 24, 26, 28, 30, 34, 36, 38, 40;
  - plus two computed ones: `size*0.62` and `tall ? 18 : 16`.
  - 13/14/15 and 17/18/19 are near-duplicates.
- **Line height** is set in only 5 places, so the vertical rhythm differs between texts.
- **Letter spacing:** 10 distinct values; 3.4 on 12 sp text (company line, `shell.tsx:330`) hurts
  reading.
- **Uppercase:** 14 uses. Header name, card titles, month, tile labels: large blocks of condensed
  capitals, which are harder to read for low-literacy users.
- **Headings:** at least 12 different treatments. For example, `section` is displaySemi 18 UPPER on
  Dashboard but bodyBold 18 on Leave.

## 2. Typography problems seen

| Problem | Where | Issue |
|---|---|---|
| Too small | 9 sp "Late" (`dashboard.tsx:761`), about 9.3 sp calendar letters (`:543`), 10 sp Live label (`shell.tsx:371`), 11 sp tab labels and badge (`shell.tsx:343,315`) | VIS-010 |
| Too large / dominant | 28 sp all-caps name in the header on every tab (screenshot 01) | VIS-024 |
| Inconsistent formats | "07:44 hours" vs "7h 44m"; "12:02 pm" (banner) vs "12:02 PM" (card) | VIS-040 |
| Bad line break | "Allowed radius 55 / m" | VIS-037 |
| Clipping | Time-step buttons in the late-checkout sheet (`sheets.tsx:161-166`) | VIS-032 |
| Fixed boxes that will clip at large font scale (not tested on the device) | Live disc 66×66 with `overflow:hidden`, badge height 18, punch tile height 128, step badge 28×28, calendar cells | potential |
| Font scaling | `allowFontScaling` is never disabled ✔. This is good, but the fixed boxes above must be checked at 1.3× and 2.0× | — |

## 3. Proposed type tokens (add to `src/ui/theme.ts`)

Seven steps replace the 21 sizes. Values are in sp. Map each current style to the nearest step.

```ts
export const type = {
  display: { fontFamily: fonts.displayBold, fontSize: 40, lineHeight: 44 },              // big time on Live
  title:   { fontFamily: fonts.displayBold, fontSize: 28, lineHeight: 32 },              // page titles
  heading: { fontFamily: fonts.displaySemi, fontSize: 22, lineHeight: 26, letterSpacing: 0.4 }, // card titles
  subhead: { fontFamily: fonts.bodySemi,    fontSize: 18, lineHeight: 24 },              // item headings
  body:    { fontFamily: fonts.body,        fontSize: 16, lineHeight: 22 },
  small:   { fontFamily: fonts.body,        fontSize: 14, lineHeight: 19 },
  label:   { fontFamily: fonts.bodyMedium,  fontSize: 12, lineHeight: 16, letterSpacing: 0.6 }, // minimum anywhere
} as const;
```

Rules that go with the tokens:

- **Nothing below 12 sp.**
- **Uppercase only for `label`** and short card titles.
- **Times always come from `format.ts`.**
- **Replace `fonts.mono`** with `fonts.bodyMedium`.

## 4. Spacing: what exists

- **Tokens:** `space = { xs 4, sm 8, md 12, lg 16, xl 24, xxl 32 }`, `radius = { sm 8, md 12, lg 16, pill }`.
  They cover about 66 % of the about 130 spacing values.
- **Hardcoded values that matter:**
  - `20` card padding (5 places; not a token);
  - `18` screen padding inside the shell;
  - `56` bottom padding to clear the Live disc;
  - `22` button padding;
  - `24` card radius.
- **Screen padding differs:**
  - outside the shell 16;
  - inside 18 / 24 top / 56 bottom;
  - sheets 16;
  - More menu 24.

## 5. Spacing and layout problems seen on the device

| Problem | Evidence | Issue |
|---|---|---|
| The header uses 22 % of every screen; the content area is about 540 dp of 800 | screenshots 01–15 | VIS-024 |
| The calendar's first and last week don't line up with full weeks (about 30 px drift) | screenshot 06 | VIS-021 |
| Banners above the punch tiles push them down | screenshot 04 | VIS-009 |
| At first view, the Live disc covers the last visible line of content (it clears when scrolled; the 56 dp bottom padding works) | screenshots 01–02 | LOW, not registered |
| "Time at work" wraps to 2 lines in the 3-column fact row, so the row is uneven | screenshot 05 | LOW |
| The safe area and status bar are handled (navy behind the status bar, gesture bar clear) ✔. The grey loading screen has white status icons that can't be read | screenshot 16 | VIS-025 |

## 6. Proposed spacing tokens

```ts
export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32 } as const; // add 20
export const layout = {
  screenX: 16,          // one horizontal screen padding everywhere
  screenTop: 16,
  tabClearance: 56,     // keep: clears the Live disc
  cardPadding: 20,      // = space.xl
  cardRadius: 20,
  sectionGap: 16,
  minTouch: 48,
} as const;
```

## 7. Design system

| Area | State | Issue |
|---|---|---|
| Colour tokens | Present in `theme.ts` (the website's light palette). **11 hardcoded colours elsewhere**; the native dialog uses teal | VIS-034, VIS-046 |
| Status colours | **Absent = Leave** (same colour); Present/Holiday chips fail contrast; zero values drawn in red | VIS-027, VIS-042 |
| Disabled state | The disabled tile looks like the primary one | VIS-022 |
| Destructive vs neutral | "Request leave" and "Sign out" share the same red button style | LOW |
| Components | Card rebuilt about 8 times; duplicate `Row`; hand-built danger button | VIS-034 |
| Calendar | Week starts Sunday (Dashboard) vs Monday (leave picker) | VIS-034 |
| Elevation | Flat bordered cards throughout: consistent ✔ | — |
| Material 3 | Not used, and not needed. The app deliberately copies the website. Keep its language and make it consistent with tokens; don't force M3 | — |

**One shared set of components to keep:** `Card`, `Button` (primary / secondary / danger), `Banner` (with a
live region), `Field` (with a label), `ErrorState` (with Try again), `StatusChip`. Every screen uses
these, with no local copies.

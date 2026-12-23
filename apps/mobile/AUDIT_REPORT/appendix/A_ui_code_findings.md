# Vision mobile app: UI/UX, typography, spacing, design-system, accessibility and UI-performance audit

Scope: `d:\A1_LIVE_ATTENDANCE\apps\mobile` at commit e36c2d0 (v1.0.2). This was a read-only static review. No project file was changed, nothing was built and nothing was run on a device.
Files read in full: `app/_layout.tsx`, `app/sign-in.tsx`, `app/pending.tsx`, `app/(tabs)/_layout.tsx`, `index.tsx`, `dashboard.tsx`, `attendance.tsx`, `payroll.tsx`, `rules.tsx`, `holidays.tsx`, `announcements.tsx`, `leave.tsx`, `profile.tsx`, `auto-checkin.tsx`, `src/ui/theme.ts`, `components.tsx`, `shell.tsx`, `sheets.tsx`, `Calendar.tsx`, `icons.tsx`, `format.ts`, `status.ts`, and `src/update/UpdateViews.tsx`. Supporting reads: `src/api/useApiData.ts`, `src/punch/today.ts` (cooldown), `src/punch/useLiveFix.ts`, `app.config.ts`, and `android/app/src/main/AndroidManifest.xml`.
`app/index.tsx` does not exist. The Live screen is `app/(tabs)/index.tsx`.

Target device: 360x800 dp, font scale 1.0, portrait, light theme only.

Labels used below:
- **CONFIRMED** means the problem can be seen in the code itself.
- **POTENTIAL** means the code makes the problem likely, but a device run (TalkBack, font scale, keyboard) is needed to confirm it.
- Sizes marked "≈" are geometry estimates from the stated dp sizes. They are not measurements.

Severity scale: CRITICAL = data loss, security or core-function failure. HIGH = serious usability. MEDIUM = inconsistency or avoidable complexity. LOW = cosmetic.

---

## 0. Layout budget on a 360x800 dp phone (estimate)

- **Header** (`src/ui/shell.tsx:77`, `:283-333`), ≈165 dp: status-bar inset (≈24–32) + 14 + bell row 40 + gap 14 + name 28sp (≈34) + 3 + company 12sp (≈15) + 18.
- **Tab bar** (`shell.tsx:157`, `:334-342`), ≈80–115 dp: paddingTop 10 + tab 48 + 8 + bottom inset (gesture bar ≈16–24, 3-button bar 48).
- **Space left for content**: ≈520–555 dp, about 65–70 % of the screen. Roughly 70 dp of the header (the large upper-case name plus the company line) repeats the same static information on every screen.
- **Usable content width in the shell**: 360 − 2×18 = **324 dp**. Inside a `Card` (padding 20) it is **284 dp**.

---

## 1. Per-screen review

### 1.1 Root layout (`app/_layout.tsx`)
- **Good:** the session-guarded `Stack.Protected` routing (lines 52-63) makes a wrong-state screen unreachable. The forced-update gate comes first (line 35). The unreachable state has a "Try again" button (lines 39-47).
- **Problems:**
  - L-01 (LOW, CONFIRMED): `<StatusBar style="light" />` is set globally (line 15). The root `<Loading />` (line 37 → `components.tsx:305` `centerPlain` = canvas `#F2F2F3`) is drawn outside a SafeAreaView with a navy background. During cold start the status-bar icons are white on light grey and almost invisible.
  - L-02 (LOW, CONFIRMED): the "No connection" state (lines 40-46) uses bare `Title`/`Body`/`Button` with no `Card` and no logo. `pending.tsx` wraps the same kind of message in a `Card`, so the two look inconsistent.
- **States:** loading (spinner only, no text) ✔; error ✔ with retry; empty n/a.

### 1.2 Sign-in (`app/sign-in.tsx`)
- **Good:** short copy. The navy hero matches the website. Email uses `keyboardType="email-address"` and `autoComplete`. "Show password" exists (72-74). Submitting from the password field works (70). The error goes into a `Banner` (76). The primary button is `tall` (60 dp).
- **Problems:**
  - S-01 (HIGH, CONFIRMED): the fields have no accessible names. `Field` (`components.tsx:203-210`) draws the label as a separate `<Text>` and the `TextInput` gets no `accessibilityLabel`. TalkBack therefore reads the email field by its placeholder ("you@example.com") and the password field (62-71, no placeholder) as just "Edit box". This is the entry gate of the app.
  - S-02 (HIGH, CONFIRMED): the sign-in error banner (76) is not announced. There is no `accessibilityLiveRegion` anywhere in the app (0 occurrences) and no `AccessibilityInfo.announceForAccessibility`, so a blind user gets no feedback when sign-in fails.
  - S-03 (MEDIUM, CONFIRMED): "Forgot your password?" and "New here?…" (81-88) are `Pressable`s with no `accessibilityRole` (they should be `link`) and no `hitSlop`. Each is ≈16sp + 2×4 padding ≈ 27-30 dp tall, below 48 dp. "Show password" (72) has the same size and also has no `accessibilityState` or checked state.
  - S-04 (POTENTIAL HIGH): there is no keyboard avoidance (`KeyboardAvoidingView` = 0 occurrences). The manifest uses `adjustResize`, but RN 0.88 / SDK 58 are edge-to-edge, and in that mode `adjustResize` no longer shrinks the window unless IME insets are handled. The keyboard may cover the Sign-in button. This needs a device check.
  - S-05 (LOW, CONFIRMED): there is no `returnKeyType="next"` or focus chaining from email to password.
  - S-06 (LOW, CONFIRMED): `Credits` (90-92, `components.tsx:292-300`) prints two "By …" lines ("By Anoop Kumar" / "By JB Crownstone PVT LTD") on the login screen of a company product. The repeated "By" reads as unpolished.
  - S-07 (POTENTIAL MEDIUM): `Screen` outside the shell uses `edges={['top','left','right']}` (`components.tsx:56`), so no bottom inset is applied. `foot: { flexGrow: 1, justifyContent: 'flex-end' }` (116) pushes the Credits to the very bottom, where they can sit under a translucent 3-button navigation bar.
  - S-08 (LOW): the submit button stays disabled until the email has more than 3 characters (25), with no hint why. This is acceptable.
- **States:** loading (busy spinner in the button) ✔; error ✔ but not announced; success = the router guard moves on ✔.

### 1.3 Pending approval (`app/pending.tsx`)
- **Good:** one card, two actions, a clear explanation of what to do.
- **Problems:**
  - P-01 (LOW, CONFIRMED): "Ask your manager to approve you in the owner console" (line 23) uses internal jargon ("owner console") with non-technical staff.
  - P-02 (LOW): there is no pull-to-refresh, but the "Check again" button covers this.
- **States:** busy ✔; result note ✔ (info tone, not announced).

### 1.4 Shell: header, tab bar, More menu (`app/(tabs)/_layout.tsx`, `src/ui/shell.tsx`)
- **Good:**
  - Tabs have `accessibilityRole="tab"` plus `selected` state (139-141).
  - The bell has a dynamic label ("Notifications, 3 unread", line 85).
  - The Live disc is labelled (163).
  - Sign out asks for confirmation (217-229).
  - The notices poll is cleared on unmount (36-39). RN pauses JS timers in the background, so this is fine.
  - The tab bar applies `insets.bottom` (157).
- **Problems:**
  - SH-01 (MEDIUM, CONFIRMED): the header is about 165 dp tall on every screen (§0). The person's own name at 28sp upper-case (`319-326`) and the company line take ≈70 dp to repeat static information. A compact single-row header would give back ≈15 % of the screen, mainly on Live.
  - SH-02 (MEDIUM, CONFIRMED): navigation is duplicated three times.
    - Notifications can be opened from the bell (`(tabs)/_layout.tsx:23`), the More menu (`shell.tsx:198`) and a Dashboard hub tile (`dashboard.tsx:157-162`).
    - Leave can be opened from the More menu (199), the Live screen "Request leave" card (`index.tsx:526-529`) and a Dashboard hub tile (180).
    - Live, Attendance and Payroll are tabs and are also hub tiles.
    - This adds clutter without making anything faster to reach.
  - SH-03 (MEDIUM, CONFIRMED): the "More" button uses `accessibilityRole="button"` with no selected state (173-181), while its siblings are `tab`s. Its label also has no `numberOfLines` (180), unlike the other tabs (146).
  - SH-04 (MEDIUM, POTENTIAL): tab labels are 11sp (343) and the Live label is 10sp (371), both below the 12sp minimum used in Material guidance.
    - Each tab is ≈68 dp wide: (360 − 12 − 76 disc) / 4.
    - "Attendance" in bold at 11sp with 0.6 letter-spacing is ≈66 dp wide, so at font scale ≥1.15 it is likely to show as "Attendan…".
  - SH-05 (MEDIUM, CONFIRMED by computation): the white "Live" label on the disc fails contrast. It is 4.15:1 on `accent #5980A6` and 3.16:1 on the top half under the 16 % white shine (`discShine`, 363-370). At 10sp it needs 4.5:1.
  - SH-06 (POTENTIAL MEDIUM): fixed-size containers will clip text at large font scales.
    - The disc is 66×66 with `overflow: 'hidden'` (346-358) and holds a 20 dp icon plus the 10sp label. At font scale 2.0 the label (20sp) is clipped.
    - The unread badge has a fixed `height: 18` (308) for 11sp text, so it clips at ≥1.5×.
  - SH-07 (LOW, CONFIRMED): the menu Close icon is 24 dp with `hitSlop={10}`, giving a 44 dp target (237), below 48 dp. The bell is 40×40 visually (293-301); with `hitSlop={6}` it reaches 52 dp, which is fine.
  - SH-08 (MEDIUM, CONFIRMED): the menu's SIGN OUT button (256-262, 409-418) is hand-built. It copies `Button variant="danger"` (`components.tsx:116`) including the hardcoded `#D49A96`, but sets its label in `fonts.mono` with letter-spacing 2. It is the only button in the app drawn that way.
  - SH-09 (LOW, CONFIRMED): `animationType="slide"` on a `transparent` Modal (232) slides the dark backdrop up together with the sheet, instead of fading it in. The backdrop `Pressable` (233) has a label but no role.
  - SH-10 (POTENTIAL LOW): the More sheet is not scrollable (≈590 dp at 1.0×: 7 rows × 58 + head + foot). At large font scales on short phones the bottom rows or Sign out can go off-screen.
  - SH-11 (LOW): the sign-out confirmation is duplicated in `shell.tsx:217-229` and `profile.tsx:42-47`.
  - SH-12 (LOW, CONFIRMED): `useCompanyLogo` makes a second `/auth/me` request (54-68) only to get the logo. This is not a UI-thread cost, but it is avoidable.

### 1.5 Live: the check-in screen (`app/(tabs)/index.tsx`)
- **Good:**
  - The two punch tiles are always drawn, so the layout does not jump (454-469).
  - Check-out asks for confirmation (300-305). There is a 60 s anti-double-tap cooldown with a countdown (472-477).
  - Offline punches are queued, and the user is told so (120-126, 479-492).
  - Failed queued punches stay on screen until dismissed (422-430).
  - The late-reason sheet is validated with the server's own rule (`sheets.tsx:65-73`).
  - The geofence card explains distance and accuracy in plain words (666-767).
  - The update card is held back while a punch is in progress (532).
  - Busy states put a spinner on the tile ("Recording…", 649-657).
- **Problems:**
  - LV-01 (HIGH, candidate CRITICAL; CONFIRMED in code): an offline cold start cannot check in, although the screen says it can.
    - `today` is `null` whenever `/me/attendance` has never loaded (line 91: `attendance.data ? todayState(...) : null`), and the punch card renders only `{today ? (...) : null}` (432).
    - The session restores the user from storage when offline (`SessionContext.tsx:57-60`), so the screen shows "You are offline. You can still check in: it is saved on this phone." (363-365) followed by an error banner (366-368) and **no Check-in button**.
    - The only way out is pull-to-refresh, which non-technical staff rarely know about.
    - This is exactly the "basement office with no signal, battery saver killed the app" case.
  - LV-02 (HIGH, CONFIRMED): the primary action is pushed below the fold.
    - Everything in lines 363-430 renders **above** the punch card: the offline banner, the error banner, the result `note`, the "Important notice" card with its body, one banner per upcoming holiday, the "You did not check out" card, and the failed-punch cards.
    - With the ≈540 dp content area (§0), an announcement card plus one holiday banner is enough to push the Check-in tiles off-screen.
  - LV-03 (HIGH, CONFIRMED): the result of a punch appears at the top of the scroll view (370-380) while the tiles may be scrolled further down (LV-02), and nothing scrolls the screen back to the top.
    - Refusals such as "outside the office area" or "location blocked", including the "Open settings" button, can land off-screen. The user then sees nothing happen.
    - The result is also not announced to TalkBack (no live region).
  - LV-04 (MEDIUM, CONFIRMED): when attendance fails to load (366-368) there is a banner but no "Try again" button. The Dashboard, Payroll and Rules screens do have one (`dashboard.tsx:83`, `payroll.tsx:73`, `rules.tsx:31`).
  - LV-05 (MEDIUM, CONFIRMED): the screen carries clutter around the one job it has.
    - It always shows explanatory copy: "One tap records your attendance — no camera…" (513-519) and "No phone with you? Your ID card works too…" (520-522).
    - It always shows a "Leave / Request leave" card (526-529), which duplicates More › Leave.
    - These belong on Rules, which already says the same thing (`rules.tsx:54-70`).
  - LV-06 (MEDIUM, CONFIRMED): the "Where you are" mini-map draws outside its box.
    - The map is 150×150 dp with no `overflow: 'hidden'` (896).
    - The "you" dot is offset by up to 1.6 × 56 = 89.6 dp from the centre (675), so its centre can sit at x = 164.6 while the map ends at 150. The text column starts at x = 166 (`gap: space.lg`), so the dot overlaps the text.
    - The halo can be 150 dp wide (676) at the same offset, so it reaches ≈89 dp past the map's edge and washes over the distance text.
  - LV-07 (MEDIUM, CONFIRMED): the geofence text column is only ≈118 dp wide (284 − 150 − 16), yet it holds a 24–38sp figure, a 16sp sentence such as "37 m outside the area — a punch is recorded, and flagged for your employer." and a 14sp line. That is 6–8 wrapped lines at 1.0×, and much more at 1.3×.
  - LV-08 (MEDIUM, CONFIRMED): the punch card (844-851) and the geofence card (886-893) re-implement `Card` styles (surface, `radius.lg`, cardLine, padding 20) by hand instead of using `<Card>`.
    - Headings on this one screen also use three styles: `styles.heading` (bodySemi 18, ink, line 842), `Card title` (displaySemi 18 UPPERCASE brandInk) and `whereTitle` (bodySemi 20 brandInk, 894).
  - LV-09 (POTENTIAL MEDIUM): each punch tile is a fixed `height: 128` (867), about 136 dp wide, with a 17sp upper-case label at letter-spacing 1 (876). "CHECK OUT" (≈108 dp at 1.0×) wraps at about 1.3×, and at 2.0× the 52 dp icon plus 2–3 lines of 34sp text overflow the fixed height.
  - LV-10 (LOW, CONFIRMED): "I have read this" (387-397) has no busy or disabled state, so a double tap sends two POSTs. Errors are shown in the top `note`, which may be off-screen (LV-03).
  - LV-11 (LOW, CONFIRMED): a success note never clears; it stays until the next punch or pull-to-refresh. The full-screen `<Loading/>` (351) shows only a spinner, with no "Loading your day…" text.
  - LV-12 (POTENTIAL HIGH): the bottom sheets (late reason, forgotten check-out) have neither keyboard avoidance nor a bottom inset. See SHT-01 and SHT-02.
- **States:** loading ✔ (bare spinner); error ⚠ (no retry, LV-04); empty: the not-started/leave/scan-only/face modes are all explained ✔; success ✔ (not announced, may be off-screen).
- **Unnecessary taps:** none on the main path; check-in is one tap. Check-out is two taps (confirmation), which is justified.

### 1.6 Dashboard (`app/(tabs)/dashboard.tsx`)
- **Good:**
  - It has a full error state with retry (78-86), and a partial error banner that keeps the last figures (111).
  - The alerts list is ordered urgent → soon → info (398-399) and has an empty state ("Nothing new. You are up to date.", 401-407).
  - Calendar letters (P/H/A/L/W/F) plus a legend mean status is not shown by colour alone.
  - `Fact3` uses `adjustsFontSizeToFit` (308), the only place that does.
  - A salary that is not set is shown as "—" with an explanation instead of ₹0 (211-215).
- **Problems:**
  - DB-01 (MEDIUM, CONFIRMED): the screen is very long and repeats the rest of the app.
    - It stacks Today, Alerts, the month switcher, a calendar plus next holidays, an "All screens" hub of 8 tiles (129-181), an attendance ring, an hours chart and a pay card.
    - The hub repeats the tab bar and the More menu (SH-02), and the pay card repeats Payroll.
    - For non-technical staff this is a lot of scrolling past repeated content.
  - DB-02 (MEDIUM, CONFIRMED): a changed month is labelled before its data arrives.
    - `useApiData` keeps the old data while a new path loads (`useApiData.ts:9-26`).
    - The card titles, however, use the *requested* month: `monthName(shown)` (183, 195).
    - After tapping ‹ the ring and pay cards say "Attendance for November 2026" over December's figures until the reload finishes. If it fails, they keep saying so; the banner on line 111 only partly mitigates this.
    - Rapid taps can also apply responses out of order, because `useApiData` has no guard for stale requests.
    - The same pattern affects Attendance, Payroll and Holidays.
  - DB-03 (HIGH, CONFIRMED): data on tabs other than Live goes stale. Tab screens stay mounted, `useApiData` fetches only on mount or path change, and none of these screens refetch when they regain focus.
    - After checking in on Live, the Dashboard tab still says "Not checked in yet / Go and check in" (254-260, 295-299) until the user pulls to refresh. Attendance is affected the same way.
    - Only `profile.tsx:22` and `useLiveFix` use `useFocusEffect`.
    - Non-technical users will read this as "my check-in did not work".
  - DB-04 (MEDIUM, CONFIRMED): weeks start on different days. The dashboard calendar starts on Sunday (`WEEKDAYS = ['SUN', …]`, 437), while the leave date picker starts on Monday (`Calendar.tsx:44` `['M','T','W','T','F','S','S']`).
  - DB-05 (HIGH, CONFIRMED): calendar text is far too small.
    - The "Late" marker is 9sp (761).
    - Status letters inside the 15 dp badge are `size * 0.62` ≈ 9.3sp (525, 543), and legend letters are ≈12.4sp.
    - Day numbers are 12sp (760).
    - Cells are ≈37 dp wide: (284 − 6×4) / 7 (738, 746-756).
    - "Late" in warn colour on a tinted cell measures 3.34–4.26:1, which fails AA (§6).
  - DB-06 (POTENTIAL MEDIUM): calendar cells clip at large font scales. Each cell is fixed by width and `aspectRatio: 0.78` (≈37×48 dp), and its badges are fixed at 15 or 20 dp while their letters scale. At 1.3× the number and badge collide; at 2.0× the letters overflow their badges.
  - DB-07 (MEDIUM, CONFIRMED by computation): the colours for Absent and Leave cannot be told apart.
    - The ring uses `absentSoft #C4453A` for Absent and `leave #8F3F3B` for Leave (577-579).
    - The calendar uses `absentSoft` against `leaveSoft #B2544F`; the contrast between those two is **1.00:1**, and between the inks `absent` and `leave` it is 1.07:1.
    - Half day is `warnSoft` in the ring but `halfSoft`/`half` in the calendar and Payroll, so the same status has different colours on the same screen.
  - DB-08 (MEDIUM, CONFIRMED): the alert rows (412) and "See how it is worked out ›" (217) are `Pressable`s with no `accessibilityRole`.
    - Alert urgency is shown only by the colour of a 10 dp dot (413-420).
    - A one-line alert row is ≈40 dp tall with no padding, and the link is ≈34 dp even with `hitSlop={8}`.
  - DB-09 (LOW, CONFIRMED): the month name is shown four times: MonthSwitcher, the calendar title at 30sp (463), "Attendance for …" (183) and "Pay for …" (195).
  - DB-10 (LOW, CONFIRMED): the calendar cells and the hours chart have no accessibility labels. TalkBack reads loose "12", "P", "Late" fragments, and the chart bars have no dates, no axis and no labels (653-713).
  - DB-11 (LOW, CONFIRMED): in `TodayCard`, `worked` uses `Date.now()` at render time (248-251) and does not tick, so "Time at work" is stale until a refresh.
  - DB-12 (LOW, CONFIRMED): the legend letter for Holiday is "F" (`status.ts:19`). Staff will not guess that it means holiday (from "festival"?).
- **States:** loading ✔; error ✔ with retry; empty: calendar "No days in this period." (453), chart "No finished working days…" (689), alerts empty ✔.

### 1.7 Attendance (`app/(tabs)/attendance.tsx`)
- **Good:** compact rows in the website's wording, a status chip with letter and word, late minutes shown as text (72), the late reason quoted, and "N days recorded" plus an empty message (34-37).
- **Problems:**
  - AT-01 (MEDIUM, CONFIRMED): when the first load fails, the screen shows a banner (32) with no "Try again" and no MonthSwitcher (31 needs `data`), so it is a dead end apart from pull-to-refresh.
  - AT-02 (MEDIUM, CONFIRMED): there is no `PageTitle`. Rules, Holidays, Leave, Profile, Notifications and Automatic check-in all have one; Live, Dashboard, Attendance and Payroll do not, so the screen tops are inconsistent.
  - AT-03 (LOW, CONFIRMED): the list shows only recorded days, so absent days with no record are missing (contrast the Dashboard calendar). "No check-in" appears only for rows that exist.
  - AT-04 (MEDIUM, CONFIRMED by computation): the "Present" StatusChip text is 3.99:1 and "Holiday" is 3.78:1 at 14sp; both fail AA (§6).
  - AT-05: this screen also has the stale-data problem (DB-03) and the month mislabelling (DB-02).
- **States:** loading ✔; error ⚠; empty ✔.

### 1.8 Payroll (`app/(tabs)/payroll.tsx`)
- **Good:** an error state with retry (69-76), explicit warning banners in plain words (47-56), "—" when no salary is set, and a clear total row.
- **Problems:**
  - PY-01 (MEDIUM, CONFIRMED): a local `Row` (165-172) shadows the shared `Row` (`components.tsx:212-219`) with different fonts and no `flexShrink`. This is a duplicate component.
  - PY-02 (MEDIUM, CONFIRMED): the first tile is labelled "Working days" (90) but shows `presentDays`. Every other screen calls this "Present" (status legend, Dashboard ring).
  - PY-03 (POTENTIAL MEDIUM): tile values are 28sp (186) in a tile ≈124 dp wide inside its padding: (324 − 12)/2 − 32. An amount like "₹12,500.00" (10 chars at 28sp ≈ 150 dp) will wrap mid-number, and there is no `adjustsFontSizeToFit` (unlike `dashboard.tsx:308`).
  - PY-04 (LOW, CONFIRMED): "Download slip" (109-113) is a prominent primary button at the top of the screen, but it actually opens the website in a browser. The label does not say that, and the user may then face a web login.
  - PY-05 (LOW, CONFIRMED): edges and radii are mixed on one screen. The overtime "line" uses `colors.line` and `radius.md` (191-194), while the tiles use `cardLine` and `radius.lg` (180-182).
  - PY-06 (LOW): the eight tile labels use `Eyebrow`, which is set in the system `monospace` face (see TY-03).
- **States:** loading ✔; error ✔; empty "Nothing to show" ✔.

### 1.9 Rules (`app/(tabs)/rules.tsx`)
- **Good:** an error state with retry (26-33), and the rules explained in plain sentences.
- **Problems:**
  - RU-01 (MEDIUM, CONFIRMED): the copy on line 99 says "Your own salary, PF and allowance are on your profile", but the Profile screen shows only name, email, ID and company (`profile.tsx:52-58`). This copy is wrong for the app.
  - RU-02 (POTENTIAL MEDIUM): long labels in a shared `Row` can squeeze out their values. The label `Text` (`components.tsx:215`) has no `flexShrink`, while the value has `flexShrink: 1` (395). Long labels such as "Less than this counts as nothing" (50) and "Half day if you arrive after" (46) at 16sp take ≈190–230 dp of 284, so the value wraps. At 1.3× the label alone can be ≥284 dp and squeeze the value ("4h 00m", "10:30 AM") to near zero width.
  - RU-03 (LOW, CONFIRMED): "Times shown in" shows the raw IANA id (`data.timezone`, e.g. "Asia/Kolkata", line 51).
  - RU-04 (POTENTIAL LOW): "Arriving after that → Needs a reason, typed when you check in" (47) is a hardcoded statement, not driven by a rule. Check it against the server's late-reason setting.
- **States:** loading ✔; error ✔; empty for geofence ✔ (73-74).

### 1.10 Holidays (`app/(tabs)/holidays.tsx`)
- **Good:** grouped by month, a "Next" pill, an empty state that tells the user what to do (74-80), and "unpaid" shown as text.
- **Problems:**
  - HO-01 (MEDIUM, CONFIRMED): the year arrows (59, 68) have labels but no `accessibilityRole="button"`.
  - HO-02 (MEDIUM, CONFIRMED by computation): past holidays are drawn at `opacity: 0.55` (90). The caption then measures 2.13:1 and the name 2.28:1, both far below AA, even though these are informative and not disabled.
  - HO-03 (MEDIUM, CONFIRMED): holiday names use `colors.half` (#765D1E, the half-day mustard; line 152). The Dashboard uses `colors.holiday` (purple) for holidays, so the colour is used with the wrong meaning.
  - HO-04 (LOW, CONFIRMED): the year header changes immediately while the old year's list stays until the new one loads (DB-02 pattern). There is also no "Try again" (72).
  - HO-05 (LOW): the box edges use `colors.line` (134) where most cards use `cardLine`.
- **States:** loading ✔; error ⚠ (no retry); empty ✔.

### 1.11 Notifications (`app/(tabs)/announcements.tsx`)
- **Good:** marked read on open, with retry on failure (19-28); "Important / New / Ended" shown as words, not only colour; a clear empty message (37).
- **Problems:**
  - AN-01 (LOW, CONFIRMED): no "Try again" on error (36).
  - AN-02 (LOW, CONFIRMED): there are no heading roles; the item title (45) is a plain `Text`. The cards are not grouped for TalkBack.
  - AN-03 (POTENTIAL LOW): the list is not virtualised; it is a `ScrollView` that maps every item (38-51). The list covers current items plus 30 days of ended ones, so it is bounded.
- **States:** loading ✔; error ⚠; empty ✔.

### 1.12 Leave (`app/(tabs)/leave.tsx`)
- **Good:**
  - A custom range calendar with "tap first day, then last day" guidance (177).
  - A selected-range summary with a day count (188-192).
  - Client validation with the server schema (152-158).
  - Clear statuses in words ("Waiting for approval / Approved / Not approved by X").
  - A success banner after sending.
- **Problems:**
  - LE-01 (MEDIUM, CONFIRMED): the Leave screen repeats the whole holiday list for the year (103-125), which Holidays already shows, making the screen longer.
  - LE-02 (MEDIUM, CONFIRMED): in the date picker (`Calendar.tsx:68, 132`) holidays are marked only by red bold text, and red means Absent elsewhere. There is no legend.
  - LE-03 (MEDIUM, CONFIRMED): the leave-type chips (196-205) are 44 dp tall (243), below 48. They use `accessibilityRole="radio"` with `accessibilityState={{ selected }}`, but radios report `checked`, and the chips are not wrapped in a `radiogroup`.
  - LE-04 (POTENTIAL HIGH): the form sits inline in a long `ScrollView` with no keyboard avoidance (S-04). The "Reason (optional)" multiline field and the Send button come right after the calendar, so the keyboard is likely to cover them.
  - LE-05 (LOW, CONFIRMED): the success banner (60) is drawn at the top of the scroll. The form collapses, so it usually becomes visible, but it is not announced.
  - LE-06 (LOW, CONFIRMED): the `section` style here is bodyBold 18 in ink (234), while the Dashboard's `section` is displaySemi 18 UPPER in brandInk (`dashboard.tsx:780-787`).
  - LE-07 (LOW, CONFIRMED): the `today` fallback `new Date().toISOString().slice(0,10)` (44) is the UTC date, which is yesterday in IST between 00:00 and 05:30. It is only used before holidays load.
  - LE-08 (POTENTIAL LOW): holidays are fetched for the current year only (40). If the user moves the picker into next year, holidays are not marked.
  - LE-09 (observation): there is no way to withdraw a pending request and no leave balance is shown. These are product gaps, not UI bugs.
- **States:** loading ✔; error for requests ✔ (no retry), for holidays ✔; empty ✔.

### 1.13 Profile (`app/(tabs)/profile.tsx`)
- **Good:** re-reads the auto status on focus (22-33), has a check-for-updates action with a busy state, and asks before signing out.
- **Problems:**
  - PR-01 (LOW, CONFIRMED): the Row label "Automatic check-in" (65-68) repeats its card title "Automatic check-in" (64).
  - PR-02 (LOW, CONFIRMED): `checkNow` (34-40) has no try/finally. If `update.check` throws, `checking` stays true and the button spins forever.
  - PR-03 (LOW): Sign out appears both here and in the menu, and the Credits appear in three places (sign-in, menu, profile).
  - PR-04 (LOW, CONFIRMED): it calls `router.push('/auto-checkin')` (72), while every other cross-screen jump uses `router.navigate`.
- **States:** busy ✔; the "Vision is up to date" success banner ✔.

### 1.14 Automatic check-in (`app/(tabs)/auto-checkin.tsx`)
- **Good:**
  - Numbered steps with ✓ when done, re-checked when the app returns from Settings (43-49).
  - Battery advice per phone maker, including Realme (212-213), plus intents to open the right settings pages.
  - Honest copy about what the app tracks.
- **Problems:**
  - AC-01 (MEDIUM, CONFIRMED): the handlers have no try/finally. If `allowLocation` (55-61), `allowNotifications` (63-71) or `switchOff` (92-98) throws, `busy` stays `true` and every button stays disabled. If `refreshStatus` throws (39-41), `status` stays `null` and the screen shows a spinner forever (51).
  - AC-02 (MEDIUM, CONFIRMED): one `busy` flag drives all buttons (136, 146, 156, 163). Tapping "Allow location" puts spinners on "Allow notifications" too.
  - AC-03 (MEDIUM, CONFIRMED): `<Screen>` has no `onRefresh` (101) and there is no retry. If `/me/rules` fails, the user sees only the banner (112) and the steps never appear: a dead end.
  - AC-04 (LOW, CONFIRMED): the copy "Check in with the button on Today." (95) names a screen called "Today", but the screen is called "Live" (`(tabs)/_layout.tsx:29`). The component is named `Today` internally.
  - AC-05 (POTENTIAL LOW): the step badge is a fixed 28×28 with `lineHeight: 28` (254-265), so its digit clips at large font scales.
  - AC-06 (LOW, CONFIRMED): the "Turn on automatic check-in" button is disabled until step 1 is done (164). Disabled buttons drop to 2.1:1 contrast (§6), and there is no text next to it saying why it is disabled.
- **States:** loading ⚠ (can hang); error ⚠ (dead end); success ✔.

### 1.15 Update views (`src/update/UpdateViews.tsx`)
- **Good:**
  - The forced update offers a way out: "Check in on the website" (77-81).
  - The "Allow from this source" step is explained before Android asks (15-34).
  - The progress bar has `accessibilityRole="progressbar"` and `accessibilityValue` (45), the only `accessibilityValue` in the app.
- **Problems:**
  - UP-01 (MEDIUM, CONFIRMED by computation): the progress track is `colors.canvas` on a `surface` card (117). The contrast is 1.03:1, so the track is effectively invisible and only the fill shows.
  - UP-02 (MEDIUM, CONFIRMED): while downloading, the button shows "Downloading… 45%" but is `disabled`, so it renders at opacity 0.5 (`components.tsx:156`). The key progress text then reads at ≈2.1:1.
  - UP-03 (LOW): `busy={false}` on line 72 is redundant.

### 1.16 Sheets and the date picker (`src/ui/sheets.tsx`, `src/ui/Calendar.tsx`)
- SHT-01 (POTENTIAL HIGH): `Sheet` (9-25) is a bottom-anchored `Modal` with a `TextInput` and no keyboard avoidance. The late-reason sheet is on the check-in path when someone is late, and its field and Submit button sit at the bottom of the screen, exactly where the keyboard opens. On RN 0.88 (edge-to-edge) the Modal window is unlikely to resize. This must be tested on the realme phone.
- SHT-02 (POTENTIAL MEDIUM, CONFIRMED that the inset is missing): the sheet has `padding: space.lg` and no `insets.bottom` (191-197), while MoreSheet does add it (`shell.tsx:234`). Under edge-to-edge the Cancel button can sit beneath the gesture or navigation bar.
- SHT-03 (MEDIUM, CONFIRMED): the four time-step buttons (161-166) sit in one row of ≈304 dp, giving ≈76 dp each. `Button` has `paddingHorizontal: 22` plus a 2 dp border on each side (`components.tsx:368-371`), which leaves ≈28 dp for labels like "−15 m" in 16sp bold (≈40 dp). The labels will wrap or clip even at 1.0×.
- SHT-04 (LOW, CONFIRMED): tapping the backdrop does not close `Sheet`, but it does close MoreSheet. Back works on both via `onRequestClose`.
- SHT-05 (LOW, CONFIRMED): the sheets themselves are inconsistent with MoreSheet: `Sheet` uses radius 16 (`radius.lg`) and backdrop `rgba(0,0,0,0.35)`, MoreSheet uses radius 24 and `rgba(5,14,37,0.55)`.
- SHT-06 (LOW, CONFIRMED): the multiline `Field` (ReasonSheet 80-87, Leave 208-215) has `minHeight: 50` and no `textAlignVertical: 'top'`. On Android the text is vertically centred and the box looks like a single-line field.
- CAL-01 (MEDIUM, CONFIRMED): the month arrows are text glyphs "‹" / "›" (39-41, 83-89) with **no `accessibilityLabel`**, so TalkBack reads the glyph name. The MonthSwitcher uses chevron icons with labels instead (`components.tsx:248-273`).
- CAL-02 (MEDIUM, CONFIRMED): each day's `accessibilityLabel={day}` (61) is read as "2026-12-22" and does not say whether the day is a holiday or today. The cells are ≈40×44 dp, below 48 (123-128).
- CAL-03 (LOW, CONFIRMED): `shiftMonth` and `monthName` are duplicated (`Calendar.tsx:102-112` vs `components.tsx:279-289`), with different locales ('en-IN' vs 'en-GB'). `chosen` uses the hardcoded `#DCE7F3` (129), which is almost the same as `brandWash #D7E2EF`.

---

## 2. Typography

**Tokens.** `theme.ts:64-74` defines font families only. There is no type scale: no size, line-height or letter-spacing tokens. Every `fontSize` is a hardcoded number.

### Font sizes

| fontSize | uses | | fontSize | uses |
|---|---|---|---|---|
| 16 | 14 | | 24 | 3 |
| 17 | 10 | | 22, 20, 19, 30, 11 | 2 each |
| 18 | 8 | | 40, 38, 36, 34, 10, **9** | 1 each |
| 15, 14, 13 | 6 each | | dynamic | `tall ? 18 : 16` (components.tsx:163), `size * 0.62` (dashboard.tsx:543) |
| 28 | 5 | | 26 | 4 |
| 12 | 4 | | | |

That is **21 distinct fixed sizes plus 2 computed ones**. 13/14/15 and 17/18/19 are near-duplicates with no clear role. A 6–7 step scale (12/14/16/18/22/28/40) would cover everything.

### Font families
- bodySemi 24, body 22, bodyBold 18, bodyMedium 11, displaySemi 9, displayBold 6, mono 2.
- `fonts.display` (BarlowCondensed_400Regular) has **0 uses**, yet it is bundled by `app.config.ts:89`. That is a dead font asset.

### Line height
- Set only 5 times: 22 (body), 19 (small), 46, 44 and 28.
- Every other text uses Barlow's default metrics, so the vertical rhythm differs between `Body` and the many inline text styles.

### Letter spacing
- Values used: 0.6 ×7, plus one each of 7, 4.4, 3.4, 2, 1.6, 1.2, 1, 0.3 and 0.2.
- The 12sp company line has spacing 3.4 (`shell.tsx:330`), which hurts readability at small sizes.

### Text transform
- `uppercase` is used 14 times.
- Combined with condensed faces it makes large blocks of all-caps text (the header name, card titles, the month label, tile labels, holiday month heads). All-caps is harder to read for low-literacy users.

### Findings
- TY-01 (HIGH, CONFIRMED): text is too small in several places.
  - Under 11sp: 9sp "Late" (`dashboard.tsx:761`), ≈9.3sp calendar badge letters (`dashboard.tsx:543` with size 15), 10sp Live disc label (`shell.tsx:371`).
  - 11sp: tab labels (`shell.tsx:343`) and the unread badge (`shell.tsx:315`).
  - 12sp: company name (`shell.tsx:331`), `Eyebrow`/field labels (`components.tsx:340`), calendar day numbers (`dashboard.tsx:760`), "Next" pill (`holidays.tsx:155`).
- TY-02 (MEDIUM, CONFIRMED): there are at least 12 different heading treatments.
  - `PageTitle` displayBold 28 UPPER; `Title` displaySemi 26; `Card` title displaySemi 18 UPPER.
  - The Dashboard `section` is displaySemi 18 UPPER, while the Leave `section` is bodyBold 18.
  - Item headings vary: `index.heading` bodySemi 18, `announcements.heading` bodyBold 18, `leave.heading` bodyBold 18, `stepTitle` bodyBold 18.
  - Others: `whereTitle` bodySemi 20 brandInk, `menuTitle` displayBold 28 (not UPPER), `monthLabel` displayBold 24 UPPER, `calTitle` displayBold 30, `year` displayBold 26.
- TY-03 (MEDIUM, POTENTIAL): `fonts.mono = 'monospace'` (`theme.ts:73`) resolves to the Android system monospace face (Droid Sans Mono / Cutive Mono, depending on the OEM), not the website's mono face. Every field label ("EMAIL", "PASSWORD", "REASON"), the payroll tile labels and the menu SIGN OUT are drawn in it, so the label face is the odd one out next to Barlow. Compare this on the device.
- TY-04 (INFO, CONFIRMED): `allowFontScaling` and `maxFontSizeMultiplier` are never used (0 occurrences). This is good for accessibility, because all text scales. But it means every fixed-size container below needs testing at 1.3× and 2.0×.
  - Disc 66×66 with `overflow:hidden` (`shell.tsx:346-358`) — SH-06.
  - Unread badge `height: 18` (`shell.tsx:308`) — SH-06.
  - Calendar cells `aspectRatio 0.78` with 15/20 dp badges (`dashboard.tsx:746-757`, `539`) — DB-06.
  - Punch tile `height: 128` (`index.tsx:867`) — LV-09.
  - `noPunch` `height: 112` (`index.tsx:878`), single line, low risk.
  - Step badge 28×28 with `lineHeight 28` (`auto-checkin.tsx:254-265`) — AC-05.
  - Range-calendar cells `height: 44` (`Calendar.tsx:125`).
  - Four step buttons in one row (`sheets.tsx:161-166`) — SHT-03.
  - Shared `Row` with an unshrinkable label (`components.tsx:212-219`) — RU-02.
- TY-05 (LOW, CONFIRMED): `numberOfLines` is used only 4 times: header name and company (`shell.tsx:102, 106`), tab labels (146) and `Fact3` (`dashboard.tsx:308`).
  - Long Indian names are cut silently in the 28sp header, which is acceptable because the name is repeated on Profile.
  - Nothing truncates the hub tile `detail` strings or the alert titles. That is acceptable (they wrap), but it adds height.

---

## 3. Spacing and layout

**Tokens.** `space = { xs 4, sm 8, md 12, lg 16, xl 24, xxl 32 }` and `radius = { sm 8, md 12, lg 16, pill 999 }` (`theme.ts:76-77`).

### Spacing values

| value | uses | | value | uses |
|---|---|---|---|---|
| space.md | 32 | | 4 | 8 |
| space.sm | 23 | | 2 | 7 |
| space.lg | 18 | | 6 | 6 |
| space.xs | 6 | | 20 | 6 |
| space.xl | 5 | | 8 | 3 |
| space.xxl | 2 | | 3 | 3 |
| | | | 18 | 3 |
| | | | 22, 10, 1 | 2 each |
| | | | 56, 14 | 1 each |

Tokens cover ≈86 of ≈130 spacing values (about 66 %).

The hardcoded values that matter are:
- `20` for card padding (`components.tsx:348`, `index.tsx:849, 891`, `attendance.tsx:102`, `payroll.tsx:195`). It is not a token: 16 and 24 exist, 20 does not.
- `18` for shell screen padding (`components.tsx:326`, `shell.tsx:283`).
- `56` for the bottom padding that clears the Live disc (`components.tsx:326`).
- `22` for button padding (`components.tsx:371`, `shell.tsx:414`).
- `6` for field and chip gaps.

### Findings
- SP-01 (MEDIUM, CONFIRMED): screen padding differs inside and outside the shell. Outside the shell (sign-in, pending, update) it is 16 all round (`components.tsx:324`). Inside the shell it is 18 horizontal, 24 top and 56 bottom (326). Sheets use 16 and the More menu uses 24.
- SP-02 (MEDIUM, CONFIRMED): card padding is inconsistent.
  - 20: Card, punch card, geofence card, attendance rows.
  - 16: payroll tiles, the holidays inner area, `nextBox`, sheets.
  - 12: hub tiles, `fact` cells.
  - 12/8: `Fact3`.
  - The gap inside cards is 12 for Card, 20 for the punch card and 16 for the geofence card.
- SP-03 (GOOD, CONFIRMED): the gap between sections is consistent at 16, set once in `Screen` (`components.tsx:324`).
- SP-04 (MEDIUM, CONFIRMED): radii are inconsistent.
  - Cards are `radius.lg` (16), except the hub tiles (`dashboard.tsx:795`) and the payroll overtime line (`payroll.tsx:194`), which are `radius.md` (12).
  - Sheets are 16 (`sheets.tsx:193`); the shell sheet top and the More menu are 24, hardcoded 6 times (`components.tsx:321-322`, `sign-in.tsx:107-108`, `shell.tsx:375-376`).
  - Leave chips are `radius.md` and status chips are pill.
- SP-05 (MEDIUM, CONFIRMED): card edges mix `cardLine` (#C6CED5, 14 uses) and `line` (#AEB8C1, 19 uses). For example, `holidays.box` uses `line` (`holidays.tsx:134`) while `Card` uses `cardLine`.
- **Safe areas:**
  - Good: `SafeAreaProvider` is at the root (`_layout.tsx:11`); the header uses `insets.top` (`shell.tsx:77`); the tab bar uses `insets.bottom` (`shell.tsx:157`); MoreSheet uses `insets.bottom` (`shell.tsx:234`).
  - Gaps: screens outside the shell exclude the bottom edge (`components.tsx:56`, S-07), and `Sheet` has no bottom inset (SHT-02).
- **Keyboard:** there is no `KeyboardAvoidingView` and no keyboard-controller library (0 occurrences). Only `keyboardShouldPersistTaps="handled"` is set (`components.tsx:42`, good). The manifest uses `adjustResize`. See S-04, LE-04 and SHT-01, all of which need a device check under SDK 58 edge-to-edge.
- **Status bar:** it is globally `light` (`_layout.tsx:15`). That is correct for every navy-topped screen, but wrong for the plain root `Loading` (L-01).

---

## 4. Design system

### Colours
- `theme.ts:7-50` defines 34 tokens, and their comments say they mirror the website's text-safe palette.
- `hairline` has **0 uses** and is a dead token. `accent`, `accentDeep`, `badge`, `halfSoft` and `leaveSoft` each have a single use.
- Hardcoded literals outside the theme (11):
  - Button ring colours `#7599BF`, `#5A7299`, `#9A6461`, `#D49A96` (`components.tsx:113-116`).
  - `#D49A96` again in `shell.tsx:411`.
  - `#DCE7F3` in `Calendar.tsx:129`.
  - `rgba(255,255,255,0.18/0.08/0.1/0.16)` in `shell.tsx:298, 302, 318, 369`.
  - `rgba(255,255,255,0.10/0.28)` in `index.tsx:875`.
  - Backdrops `rgba(5,14,37,0.55)` (`shell.tsx:372`) and `rgba(0,0,0,0.35)` (`sheets.tsx:190`).
- DS-01 (MEDIUM, CONFIRMED): status colours do not mean the same thing everywhere.
  - Half day is `warnSoft` in the ring (`dashboard.tsx:577`) and `half`/`halfSoft` in the calendar and Payroll.
  - Leave is the `leave` ink in the ring but `leaveSoft` in the calendar.
  - Holiday names are `half` mustard on Holidays (`holidays.tsx:152`) and `holiday` purple on the Dashboard.
  - Holidays are red (`absent`) in the Leave picker (`Calendar.tsx:132`).
  - The Banner "info" uses `brand` as its wash and `brandInk` as its ink.

### Elevation and shadows
- Elevation is used only on the Live disc (`shell.tsx:359`, `elevation: 8`). Everything else is flat with 1 dp borders, which matches the website and is consistent.
- But the card colour `surface #ECEFF2` against the page `canvas #F2F2F3` is **1.03:1**, and the card edge `cardLine` against canvas is 1.42:1. Cards are barely separated from the page on a typical phone screen in daylight (DS-02, LOW-MEDIUM).

### Components
`Screen`, `PageTitle`, `Title`, `Body`, `Small`, `Eyebrow`, `Card`, `Button` (5 variants), `Link`, `Banner`, `Field`, `Row`, `StatusChip`, `MonthSwitcher`, `Credits`, `Loading`, `Sheet`, `RangeCalendar` and `Icon` give a reasonable base: one Button and one Card, with pill buttons that are at least 48 dp tall. Several things are duplicated or bypassed:
- DS-03 (MEDIUM, CONFIRMED): the Card surface is re-implemented by hand about 8 times: `index.tsx:844` punchCard and `:886` whereCard, `attendance.tsx:95` list, `holidays.tsx:131` box, `payroll.tsx:176` tile and `:187` line, `dashboard.tsx:789` hubTile and `:767` nextBox.
- DS-04 (MEDIUM, CONFIRMED): `Row` is duplicated in `payroll.tsx:165` (PY-01).
- DS-05 (MEDIUM, CONFIRMED): the danger button is re-implemented as the menu SIGN OUT (SH-08).
- DS-06 (LOW, CONFIRMED): month helpers are duplicated (CAL-03), and month arrows exist in three forms: MonthSwitcher chevrons with labels, Holidays chevrons with labels but no role, and RangeCalendar text glyphs with no label.
- DS-07 (LOW, CONFIRMED): the "chip" concept has three implementations: `StatusChip` (pill), the leave-type chips (`radius.md`, 44 dp) and the Holidays "Next" pill.
- DS-08 (LOW, CONFIRMED): there is no tokenised disabled style. `Button` uses opacity 0.5 (`components.tsx:156`), month arrows use 0.4 (`components.tsx:418`), and the punch tile uses a white fill with a faded icon (`index.tsx:642-652`).
- The website-parity approach is applied consistently, and the light-only theme is coherent. Dark mode is deliberately not supported (`userInterfaceStyle: 'light'`). That is acceptable, but note it in the release notes.

---

## 5. Accessibility

### Prop usage across the in-scope `.tsx` files

| prop | count |
|---|---|
| accessibilityLabel | 13 |
| accessibilityRole | 19 |
| accessibilityState | 6 |
| accessibilityValue | 1 |
| accessibilityHint | **0** |
| accessible | **0** |
| importantForAccessibility | **0** |
| accessibilityLiveRegion | **0** |
| announceForAccessibility | **0** |
| `accessibilityRole="header"` | **0** |
| hitSlop | 5 |

There are 25 `Pressable`s; 7 have no role. Every `Pressable` with a text child is read through its text, which is fine.

### Pressables with no role
- `sign-in.tsx:82, 85` (links)
- `dashboard.tsx:217` (link), `:412` (alert rows)
- `holidays.tsx:59, 68` (labelled icon buttons)
- `shell.tsx:233` (backdrop)

### Icon-only controls with no label
- `Calendar.tsx:39-41` / `Nav` (83-89): "‹" and "›" — CAL-01.
- All other icon-only controls are labelled: bell, Live disc, month arrows, year arrows, menu close.

### Touch targets under 48 dp
- `shell.tsx:237` menu close: 24 + 2×10 slop = 44.
- `sign-in.tsx:72, 82, 85` text links: ≈27–30, no slop.
- `components.tsx:170-176` `Link`: ≈30 + 16 slop ≈ 46.
- `dashboard.tsx:217` "See how it is worked out": ≈34.
- `dashboard.tsx:412` one-line alert rows: ≈40.
- `leave.tsx:243` leave chips: 44.
- `Calendar.tsx:123-128` day cells: ≈40×44.
- Bell `shell.tsx:293`: 40 visual, but 52 with slop, so it passes.

### Contrast
WCAG 2.1 ratios were computed with the relative-luminance formula. The script is in the same folder (`contrast.py`) and its output is in `contrast_out.txt`.

**Passes:**
- Core text tokens pass AA everywhere:
  - `ink` is 15.3–17.7:1.
  - `ink2` is 8.1–9.3:1.
  - `ink3` is 4.72:1 on surface, 4.87:1 on canvas and 5.45:1 on white.
  - `brandInk` is 6.0–7.0:1.
  - `brand` text is 4.53:1 on surface, which passes by a thin margin.
- Status inks on surface: present 4.67, warn 4.71, absent 5.78, half 5.42, holiday 4.63, leave 6.18.
- White on fills: brand 5.23, checkin 10.33, checkout 9.97, danger 4.91, badge 5.44.
- Navy header: white 19.16, navMuted 7.64, navIdle 6.28.

**Failures (normal-size text needs 4.5:1; UI components need 3:1):**

| element | fg | bg | ratio | file |
|---|---|---|---|---|
| Success Banner (check-in confirmation) over canvas | #35765B | #DAE6E2 | **4.21** | components.tsx:190-198 |
| Success Banner inside a card | #35765B | #D5E3E1 | **4.08** | same |
| Warn Banner (offline, geofence flag) over canvas / inside a card | #7E672D | #EBE7DC / #E6E4DB | **4.40 / 4.27** | same |
| StatusChip "Present" 14sp | #35765B | #D1E1DE | **3.99** | components.tsx:222-232, attendance.tsx:66 |
| StatusChip "Holiday" 14sp | #6F62A0 | #D8D8E5 | **3.78** | same |
| Calendar "Late" 9sp on tinted cells | #7E672D | various | **3.34–4.26** | dashboard.tsx:527, 761 |
| "Live" 10sp on the disc / under the shine | #FFFFFF | #5980A6 / #7494B4 | **4.15 / 3.16** | shell.tsx:346-371 |
| Past holidays at opacity 0.55 (caption / name) | #A0A6AA / #AB9F7D | #ECEFF2 | **2.13 / 2.28** | holidays.tsx:90 |
| Disabled primary Button (exempt, but the label text matters on the update button) | #F6F7F8 | #94AFCC | 2.11 | components.tsx:156, UpdateViews.tsx:69-75 |
| Input border, needed to identify the field (1.4.11) | #AEB8C1 | #FFFFFF | **2.01** | components.tsx:382-392 |
| Secondary button ring on surface | #AEB8C1 | #ECEFF2 | 1.75 | components.tsx:117 |
| Update progress track | #F2F2F3 | #ECEFF2 | **1.03** | UpdateViews.tsx:117 |
| Dashboard progress fill on track | #459A76 | #D3D9DE | **2.40** | dashboard.tsx:732-733 |
| Ring "Half" segment / alert "soon" dot | #C0A050 | #ECEFF2 | **2.17** | dashboard.tsx:418, 577 |
| Ring "Present" segment | #459A76 | #ECEFF2 | 2.96 | dashboard.tsx:576 |
| Inert punch-tile icon (state is also given by the fill) | #9CA9BE | #FFFFFF | 2.38 | index.tsx:652 |
| Absent vs Leave colours, next to each other | #C4453A | #B2544F | **1.00** | dashboard.tsx:578-579, status.ts:16-17 |

### Findings
- A11Y-01 (HIGH, CONFIRMED): no feedback is ever announced. There is no live region and no `announceForAccessibility`, so check-in success, refusals, sign-in errors, leave sent and "kept on this phone" are all silent for TalkBack users (`components.tsx:182-201`). Adding `accessibilityLiveRegion="polite"` to `Banner` (or `"assertive"` for the error tone) would fix this in one place.
- A11Y-02 (HIGH, CONFIRMED): form fields have no labels (S-01). Fixing it in `Field` takes one line: `accessibilityLabel={label}`.
- A11Y-03 (MEDIUM, CONFIRMED): there are no heading roles (0 uses). `PageTitle`, `Title` and the `Card` title should have `accessibilityRole="header"` so TalkBack users can jump between sections on long screens such as the Dashboard.
- A11Y-04 (MEDIUM, CONFIRMED): status is shown by colour alone in several places: Leave-picker holidays (LE-02), alert urgency dots (DB-08), red hours-chart bars for absent days (`dashboard.tsx:702`), and the identical reds for Absent and Leave (DB-07). The calendar letters P/H/A/L are a good mitigation.
- A11Y-05 (MEDIUM, CONFIRMED): the composite views are not grouped. Punch-card header, calendar cells, ring and chart are read as fragments. Use `accessible` plus a summary `accessibilityLabel`, for example "Monday 22 December, Present, late".
- A11Y-06 (LOW, CONFIRMED): the MonthSwitcher's middle button is always labelled "Back to this month" (`components.tsx:258`), even when the current month is already shown.
- A11Y-07 (LOW, CONFIRMED): no `accessibilityHint` is used, for example on "Check out" ("Ends your working day") or on a disabled check-out during the cooldown.

---

## 6. UI performance

- PF-01 (MEDIUM, CONFIRMED): the Live screen re-renders on a clock.
  - `const [now, setNow]` lives at the top of `Today` (`index.tsx:80`), and the interval ticks every 1 s while the 60 s check-out cooldown runs (`OPPOSITE_PUNCH_COOLDOWN_MS`, `today.ts:132`) and every 30 s otherwise (`index.tsx:96-99`).
  - Each tick re-renders the whole screen: banners, cards, `WhereYouAre`, three mounted sheet Modals, `UpdateCard`. It also recomputes `inLine.sort().map(localDateOf…)` (83-90), `todayState`, and the `useAutoCheckIn` enable expression.
  - The interval is cleared correctly (98) ✔, but it keeps ticking while another tab is focused, because tab screens stay mounted.
  - Suggested fix: move the clock into a small `<WorkedClock/>` and `<CooldownText/>` and pause it when the screen loses focus.
- PF-02 (MEDIUM, CONFIRMED in code; impact is POTENTIAL): `formatTime`, `formatWorkDate`, `localDateOf` and `monthName` build a new `Intl.DateTimeFormat` on every call (`format.ts:5-11`, `15-22`, `26-33`; `components.tsx:280`). Attendance makes 2–3 calls per row for up to 31 rows, and the Live screen makes several per tick. Constructing an Intl formatter is relatively expensive on Hermes. Caching formatters by time zone is cheap to do; profile on the realme phone to measure the gain.
- PF-03 (LOW, CONFIRMED): every list is a `ScrollView` plus `.map()`: Attendance (≤31 rows), Holidays, Announcements, leave requests (`leave.tsx:88`, unbounded history) and the Dashboard calendar (42 cells). All are small today. The leave history is the only one that grows without limit, so consider a `FlatList` or a "last 12 months" limit there.
- PF-04 (LOW, CONFIRMED): the Dashboard builds inline style objects for each of the 42 calendar cells and badges on every render (`dashboard.tsx:510-546`). This is negligible at this size.
- PF-05 (GOOD, CONFIRMED):
  - All lists have stable keys (`row.id`, `holiday.id`, `day.date`, `alert.key`). Index keys are used only for weekday and week rows, which is acceptable.
  - Every `setInterval` (`shell.tsx:37`, `index.tsx:97`) and every `AppState` listener (`index.tsx:326`, `auto-checkin.tsx:45`) is cleaned up.
  - The GPS watch runs only while Live is focused (`useLiveFix.ts:33`, `useFocusEffect`).
  - The shell context value is memoised (`shell.tsx:41`).
- PF-06 (POTENTIAL HIGH, outside UI but affects every loading state): `src/api/client.ts` has no request timeout (no `AbortController` or `setTimeout`). On a captive-portal or "connected, no internet" Wi-Fi, which is common at office gates, `useApiData` can stay `loading` for a long time. Every screen then shows a bare full-screen spinner (`index.tsx:351` and the others), with no way to cancel and no message.

---

## 7. Finding register, sorted by severity

| ID | Sev | Type | File:line | One-line summary |
|---|---|---|---|---|
| LV-01 | HIGH (candidate CRITICAL) | CONFIRMED | app/(tabs)/index.tsx:91, 363-368, 432 | Offline cold start: banner says "You can still check in" but no Check-in tiles are drawn |
| LV-02 | HIGH | CONFIRMED | index.tsx:363-430 vs 432 | Notices, banners, cards render above the punch tiles, pushing Check in below the fold |
| LV-03 | HIGH | CONFIRMED | index.tsx:370-380 | Punch result/refusal shown at top of the scroll view, possibly off-screen; not announced |
| DB-03 | HIGH | CONFIRMED | src/api/useApiData.ts:28-34; dashboard.tsx:74; attendance.tsx:19 | Tab screens never refetch on focus; Dashboard still says "Not checked in yet" after check-in |
| S-01 / A11Y-02 | HIGH | CONFIRMED | components.tsx:203-210; sign-in.tsx:62-71 | TextInputs have no accessible name; password field read as "Edit box" |
| A11Y-01 / S-02 | HIGH | CONFIRMED | components.tsx:182-201 | No live regions or announcements anywhere: errors and successes are silent for TalkBack |
| TY-01 / DB-05 | HIGH | CONFIRMED | dashboard.tsx:543, 760, 761; shell.tsx:315, 343, 371 | 9–12sp text (9sp "Late", ≈9.3sp status letters, 10sp Live, 11sp tabs) |
| SHT-01 / S-04 / LE-04 | HIGH | POTENTIAL | sheets.tsx:9-25; sign-in.tsx; leave.tsx:208-218 | No keyboard avoidance; late-reason sheet's field and button likely under the keyboard (edge-to-edge) |
| PF-06 | HIGH | POTENTIAL | src/api/client.ts | No request timeout, so endless full-screen spinners on bad Wi-Fi |
| LV-04 / AT-01 / AC-03 / HO-04 / AN-01 | MEDIUM | CONFIRMED | index.tsx:366; attendance.tsx:32; auto-checkin.tsx:101,112; holidays.tsx:72; announcements.tsx:36 | Error states with no "Try again" (only hidden pull-to-refresh, or none at all) |
| AC-01 | MEDIUM | CONFIRMED | auto-checkin.tsx:39-41, 51, 55-71, 92-98 | No try/finally: buttons stuck busy or spinner forever on exception |
| DB-02 | MEDIUM | CONFIRMED | dashboard.tsx:111, 183, 195; useApiData.ts:14-26 | Month title changes before data; old month's figures shown under new month's title; no stale-response guard |
| DB-07 / DS-01 | MEDIUM | CONFIRMED | dashboard.tsx:575-580; status.ts:14-19; holidays.tsx:152; Calendar.tsx:132 | Absent and Leave colours identical (1.00:1); status colours differ between screens |
| Contrast set | MEDIUM | CONFIRMED | components.tsx:190-198, 222-232; holidays.tsx:90; UpdateViews.tsx:117 | Success/warn banners 4.08–4.40, chips 3.78–3.99, past holidays 2.1–2.3, input border 2.0, progress track 1.03 |
| SHT-03 | MEDIUM | CONFIRMED | sheets.tsx:161-166, 181-187; components.tsx:371 | Four step buttons in a row leave ≈28 dp for "−15 m" labels, which wrap or clip |
| LV-06 / LV-07 | MEDIUM | CONFIRMED | index.tsx:674-716, 896 | Geofence dot and halo draw outside the 150 dp map over the text; 118 dp text column |
| SH-01 / SH-02 / DB-01 / LV-05 / LE-01 | MEDIUM | CONFIRMED | shell.tsx:99-109; dashboard.tsx:129-181; index.tsx:513-529; leave.tsx:103-125 | ≈165 dp header; navigation duplicated 2–3×; Live/Dashboard/Leave carry duplicate content |
| DB-04 | MEDIUM | CONFIRMED | dashboard.tsx:437 vs Calendar.tsx:44 | Week starts Sunday on Dashboard, Monday in the Leave picker |
| CAL-01 / CAL-02 | MEDIUM | CONFIRMED | Calendar.tsx:39-41, 61, 83-89, 123-128 | Unlabelled "‹ ›" glyph buttons; days read as "2026-12-22"; 40×44 dp cells |
| TY-02 / SP-01..05 / DS-03..05 | MEDIUM | CONFIRMED | see §2–4 | 21 font sizes and no type scale; ≥12 heading styles; Card re-implemented about 8 times; duplicate Row and danger button; mixed paddings, radii, edges |
| TY-03 | MEDIUM | POTENTIAL | theme.ts:73 | 'monospace' = Android system mono for all field labels, not the website's face |
| SH-04 / SH-05 / SH-06 | MEDIUM | POTENTIAL + CONFIRMED contrast | shell.tsx:303-371 | Tab label truncation at ≥1.15×; Live label 3.16:1; disc and badge clip at large font scale |
| RU-01 | MEDIUM | CONFIRMED | rules.tsx:99 | Copy points to salary on "your profile"; the Profile screen has none |
| RU-02 | MEDIUM | POTENTIAL | components.tsx:212-219 | Row label can't shrink; values squeezed at 1.3× |
| PY-01 / PY-02 / PY-03 | MEDIUM | CONFIRMED / POTENTIAL | payroll.tsx:90, 125, 165-172, 186 | Duplicate Row; "Working days" means Present; 28sp amounts wrap in 124 dp tiles |
| PF-01 / PF-02 | MEDIUM | CONFIRMED | index.tsx:80, 96-99; format.ts:5-33 | Whole Live screen re-renders every 1 s for 60 s and every 30 s otherwise; Intl formatter built per call |
| A11Y-03 / 04 / 05 | MEDIUM | CONFIRMED | — | No header roles; colour-only status in places; composite views not grouped |
| LE-03 / HO-01 / DB-08 / S-03 | MEDIUM | CONFIRMED | leave.tsx:196-205, 243; holidays.tsx:59, 68; dashboard.tsx:217, 412; sign-in.tsx:72-88 | Missing roles, radio state wrong, targets of 27–44 dp |
| UP-01 / UP-02 | MEDIUM | CONFIRMED | UpdateViews.tsx:69-75, 117 | Invisible progress track; progress label at 50 % opacity |
| L-01, L-02, P-01, S-05..08, SH-07..12, LV-08..11, DB-09..12, AT-02..04, PY-04..06, RU-03..04, HO-02..05, AN-02..03, LE-05..08, PR-01..04, AC-04..06, UP-03, SHT-02, SHT-04..06, CAL-03, DS-02, DS-06..08, A11Y-06..07, PF-03..04 | LOW (some MEDIUM, see sections) | mixed | see sections | Cosmetic, copy and consistency items |

## 8. Done well (keep these)
- Live has one-tap check-in with tiles that stay in place, check-out confirmation, a 60 s anti-double-tap countdown, offline queueing that keeps the tap time, and failed punches that cannot vanish silently.
- The copy is plain, kind and specific, written for non-technical staff, and it explains *why*: geofence distance and accuracy, salary not set versus ₹0, the battery steps for each phone maker.
- The Button minimum height is 48 dp (60 for primary actions). Tabs have roles and selected state. The bell label includes the unread count. The progress bar has a role and value.
- The core text tokens all pass WCAG AA. The palette is deliberately tied to the website's "text-safe" colours.
- Session-guarded navigation, cleaned-up timers and listeners, the GPS watch only while Live is focused, a memoised shell context, and stable list keys.
- Nothing uses `allowFontScaling={false}`; user font scaling is respected (but see the fixed containers in TY-04).
- The Dashboard and Payroll error states are good models to copy: Banner, "Try again" button and pull-to-refresh.

# UI/UX review: every screen

**Sources:**
- **[Device]** screenshots in `screenshots/`, taken on a 360×800 dp phone.
- **[Code]** the per-screen code review in `appendix/A_ui_code_findings.md` §1.

The sign-in, pending, update-required screens and the sheets (late reason, forgotten check-out, leave
dates) could not be opened without writing data or signing out, so they are reviewed **from code only**.

Judged as a **new, non-technical employee** would meet it.

---

## Shell: header, tab bar, More menu [Device]

- **Good:**
  - It looks like the website, so staff recognise it.
  - The Live disc is a clear centre action.
  - The navy runs behind the status bar, and the gesture bar is clear.
  - Every tab has a TalkBack label.
- **Unprofessional / confusing:**
  - The header (logo, 28 sp name in capitals, company in widely spaced capitals) takes **22 %** of every screen and never collapses (VIS-024).
  - The bell is 40 dp.
  - Tab labels are 11 sp and the Live label 10 sp (VIS-010).
  - The six screens under More have no title bar or back button; the More tab stays highlighted, so the only way "up" is the system back gesture.
- **More sheet:**
  - "Notifications" duplicates the bell.
  - **SIGN OUT sits exactly where the More tab is**, so a double tap opens the sign-out dialog (VIS-023, happened during the audit).
  - The Close button is 24 dp.
  - Developer credits are shown to staff (VIS-045).
- **Do:**
  - collapse the header to one 56 dp row (logo + bell) and show the name only on Dashboard/Live;
  - move Sign out to the top of the sheet or into Profile;
  - give the More screens a small title row with a back arrow.

## Live (check in / out) [Device + Code]

- **Good:**
  - Big time and "0h 29m worked".
  - The two tiles.
  - "Where you are" with distance and the allowed radius is excellent for trust.
  - A one-tap check-out with confirmation and a 60 s anti-double-tap.
  - Plain copy.
- **Problems:**
  - **Opened without signal, no tiles at all, while the banner says you can check in** (VIS-001).
  - Banners stack above the tiles (VIS-009).
  - The auto-check-in note "will show in a moment" stays for 30+ minutes (VIS-020).
  - The **disabled** CHECK IN is the brightest tile (VIS-022).
  - A box is drawn around the check-out icon (VIS-047).
  - "55 / m" breaks (VIS-037).
  - The geofence dot can draw outside its circle over the text (`index.tsx:674-716`, appendix A).
  - "Request leave" is in the same red as destructive actions.
  - Opening Live after another tab can show it scrolled to the Leave card, not to the tiles (screenshot 03): the last scroll position is kept.
- **Do:** tiles first, result under the tiles, notices below; mute the disabled tile ("Checked in 12:02"); always scroll to the top when Live is opened from the disc.

## Dashboard [Device]

- **Good:**
  - The "Today" card with a progress bar.
  - The "Go and check out" shortcut.
  - The "Nothing new" alert state.
  - The month calendar with a legend.
  - Hub tiles with live sub-text.
- **Problems:**
  - **Wrong counts**: Present 5 / 7 of 7 (VIS-002).
  - Calendar columns misaligned (VIS-021).
  - 9 sp "Late" and status letters (VIS-010).
  - "Clock in/Clock out" while every other screen says Check in/out (VIS-026).
  - "07:44 hours" (VIS-040).
  - Hours bars have no day labels (VIS-044).
  - PF/Allowance "₹0.00" where Payroll shows "—" (VIS-041).
  - The hub tiles repeat the tab bar and the More menu (three ways to the same screens).
  - Stale after a punch on another tab (VIS-006).
  - Month switch shows old data under the new title (VIS-030).
- **Simplify:** drop the hub tiles that duplicate the tabs (Live, Attendance, Payroll); keep Rules, Holidays, Leave and Profile.

## Attendance [Device]

- **Good:** a clean day list with date, chip and times; "still in" for today; the late reason quoted; month arrows with labels.
- **Problems:**
  - "P Present" (VIS-038);
  - "+273m" unexplained (VIS-039);
  - the disabled next-month arrow is low contrast;
  - no Try-again on error (VIS-029);
  - the date "Wed 23-12-2026" and the "Today" sub-line repeat each other.

## Payroll [Device]

- **Good:** an honest empty state ("No salary has been set… Ask your employer").
- **Problems:**
  - "Download slip" offered with nothing to download (VIS-043);
  - zero counts in red (VIS-042);
  - all-caps tile labels;
  - 8 big tiles for 8 small numbers. Simplify to one list card ("Working days 5 · Half days 2 · Absent 0 …").

## Rules, Holidays, Leave, Automatic check-in [Device]

- **Rules:** clear, with good plain explanations ("Needs a reason, typed when you check in"). `rules.tsx:99` points to salary "on your profile", which isn't there (VIS-026).
- **Holidays:**
  - year switcher with labels;
  - past holidays at 0.55 opacity fail contrast (VIS-027);
  - no Try again (VIS-029).
- **Leave:**
  - Good: empty state "You have not asked for leave yet", with the holidays list below.
  - Apply form [Code]: range calendar, type chips (under 48 dp), optional reason; no keyboard avoidance (VIS-011); the week starts on Monday here and on Sunday on Dashboard (VIS-034).
- **Automatic check-in:**
  - Good: excellent explanation and per-step ticks.
  - Handlers can leave buttons spinning forever on an error (VIS-031).
  - Error states have no way out (VIS-029).
  - "check in on Today" (the screen is called Live).

## Profile [Device]

- **Good:** details, app version and build, Check for updates.
- **Problems:**
  - no privacy link (VIS-036);
  - "up to date" shown after an offline check (VIS-051);
  - credits again.

## Sign-in, pending, update screens, sheets [Code only]

- **Sign-in:**
  - fields have no accessible names (VIS-008);
  - no keyboard avoidance (VIS-011);
  - the links are under 48 dp;
  - the credits under the form.
- **Pending:** clear, with a single message.
- **Update required:** good way out ("Check in on the website"), but it stops the offline queue (VIS-013); the progress track contrast is 1.03.
- **Late-reason sheet:** Submit is likely under the keyboard (VIS-011).
- **Forgotten-checkout sheet:** the −1 h / −15 m / +15 m / +1 h labels clip (VIS-032). Its no-keyboard time stepper is a good idea for these users.

## Cross-screen states

| State | Verdict |
|---|---|
| Loading | Full-screen bare spinner, about 3 s at cold start (VIS-025); no skeletons |
| Empty | Good everywhere seen (leave, alerts, salary) |
| Error | Inconsistent; Try again missing on 5 screens (VIS-029) |
| Success | Banner without a live region (VIS-008); stays too long (VIS-020) |
| Offline | Banner never clears (VIS-014); no tiles at a cold start (VIS-001) |

## Unnecessary taps and journeys

- Check-in from cold start: about 3–6 s before anything can be tapped.
- Holidays can be reached four ways: the Dashboard tile, the "Next holidays" card, More → Holidays, and the Leave screen. That is fine, but it shows no one owns the navigation.
- After a check-out on Live, the Dashboard needs a manual pull to agree (VIS-006).

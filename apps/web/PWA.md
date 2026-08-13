# The installable app (PWA)

LiveAttendance installs onto a phone, tablet or desktop from the website itself.
There is no app store listing, no `.apk` and no `.ipa`. The thing that gets
installed **is** this web app, kept on the device with its own icon, opening full
screen with no address bar.

Send people to **`/install`**. That page detects the device, offers a one-tap
install where the browser supports one, and shows the exact steps where it does
not.

---

## The Install button

`<InstallButton />` ([`components/pwa/InstallButton.tsx`](components/pwa/InstallButton.tsx))
is one control that **always does something**, on every browser.

| Browser | Click does |
|---|---|
| Chromium (Android, Windows, Mac) | Opens the browser's real install dialog — one tap, installed |
| iPhone, iPad, Firefox, Safari | Opens a sheet with the exact steps for that device |
| Before detection has run | Navigates to `/install`, which detects on arrival |

Both routes are one click and both end with the app installed. The second needs
the person to follow three steps, and no code can change that — Apple has not
shipped an install API.

**It is never rendered-and-disabled, and never hidden on browsers that cannot be
prompted.** A greyed-out button says the device is the problem when the steps
below it work perfectly; a missing one makes "click the install button" an
instruction about something that is not on screen. Both were the states this
component replaced.

It renders `null` once the app is installed — in standalone mode, or after
`appinstalled` fires in this session by any route including the browser's own
menu. Pass `wrapperClassName` when the placement has its own chrome (a divider, a
bordered block) so that chrome disappears with it.

### Where it is

| Placement | Variant | Note |
|---|---|---|
| Marketing header | ghost, small | `sm:` and up only — the bar already runs ~45px short at 360px with two buttons |
| Landing hero | secondary, large | Third in the CTA row; secondary because an icon that opens a sign-up form is a poor first run |
| Landing "Put it on your phone" band | primary, large | With a "Steps for every device" link to `/install` beside it |
| `/install` page | primary, large | Scrolls to the on-page steps rather than opening a sheet over them |
| Console → More sheet | secondary, block | `fallback="navigate"` — see below |
| Bottom banner | primary, small | The same component, so the banner cannot drift from the rest |

`fallback="navigate"` is **required** inside the console's More sheet. That sheet
is a `Drawer`; the default fallback opens another `Drawer`, and nesting two means
two focus traps and two body-scroll locks — the inner one's cleanup restores
`overflow` to the outer one's `hidden`, leaving the page unscrollable after both
close.

### The sheet must be portaled

The fallback sheet is a `Drawer`, which is `position: fixed`. A fixed element is
positioned against its nearest ancestor that establishes a containing block, and
four ordinary properties do that: `transform`, `perspective`, `filter` and
`backdrop-filter`. This app uses three of them on wrappers around real content —
`.glass-header` is a `backdrop-filter`, and every `<Reveal>` sets a `perspective`
plus an animated `transform`.

Rendered in place inside either, the sheet stops being a modal: it is clipped into
the header strip or into the hero's button row, and its scrim covers only that box
— so the page behind stays clickable and a second sheet can be opened on top of
the first. [`Drawer`](components/ui/Drawer.tsx) therefore portals to
`document.body`. Any new placement of an install button inside animated or
glass-effect chrome depends on that.

### It is server-rendered

The button is in the initial HTML and hides itself after mount only for people
already running the installed app. The obvious alternative — wait for the user
agent, then draw — costs every visitor a layout shift as the button pops into a
CTA row a frame late.

This constrains what may be rendered from `canPrompt`: it is read from the
captured event rather than from state, and `beforeinstallprompt` can fire *before*
React hydrates, so it may be `false` on the server and `true` on the client's
first render. Anything derived from it must sit behind the `browser` state
(null until mounted) or it will mismatch. `standalone` and `installed` are safe —
both start at their "nothing known" value on server and client alike.

---

## What works where

| Platform | Browser | How it installs | Prompt from the app? |
|---|---|---|---|
| Android | Chrome, Edge, Samsung Internet, Opera | Install dialog | **Yes** — one tap |
| Windows | Chrome, Edge | Install dialog, pinned to Start | **Yes** — one tap |
| macOS | Chrome, Edge | Install dialog, added to Dock | **Yes** — one tap |
| macOS | Safari 17+ | File → Add to Dock | No — menu item only |
| **iPhone / iPad** | **Safari** | **Share → Add to Home Screen** | **No — impossible** |
| iPhone / iPad | Chrome, Firefox, in-app browsers | **Cannot install** | No |
| Anywhere | Firefox | Cannot install a web app | No |

### The iOS rule, because it drives most of this design

There is **no install API on iOS**. `beforeinstallprompt` is a Chromium
extension; Safari has never implemented it and Apple has given no equivalent. The
only route onto an iPhone home screen is the user tapping Share → Add to Home
Screen themselves, and the only thing this app can do is describe it accurately.

Worse, on iOS **only Safari can do it**. Chrome, Firefox and every in-app browser
— WhatsApp, Instagram, Gmail — are WebKit in a different wrapper with no access to
that path. Since a rollout usually starts with a link shared into a WhatsApp
group, the *common* case on iPhone is a browser that cannot install. `/install`
detects this and leads with "open this in Safari first" rather than with steps
that cannot work.

---

## Notifications

Requests and decisions arrive on the device while the app is closed: a leave
request or a join request to the owner, an approval or rejection back to the
employee, an urgent notice to whoever it is addressed to. Implemented with **Web
Push and a VAPID keypair** — no Firebase, no vendor SDK, nothing in the bundle.

**Installing is not optional on iPhone.** Apple delivers push only to a web app
that has been **added to the Home Screen**; in a Safari *tab* the `PushManager`
constructor does not exist, so the switch under Settings reports the browser as
unable rather than pretending. Android Chrome needs no install. This is the same
rule that drives the rest of this document, applied to a second feature — and it
is why the install banner matters more than it looks.

| Platform | Tab | Installed |
|---|---|---|
| Android — Chrome, Edge, Samsung, Opera | **Yes** | Yes |
| Windows / macOS — Chrome, Edge | **Yes** | Yes |
| **iPhone / iPad — Safari** | **No** | **Yes** (iOS 16.4+) |
| iPhone / iPad — Chrome, Firefox, in-app browsers | No | Cannot install |
| Anywhere — Firefox desktop | **Yes** | n/a |

**Nothing asks on load.** `Notification.requestPermission()` is in practice a
once-per-origin question: dismiss it and the browser will not ask again, and
undoing that means a settings page most people never open. So the only way to be
shown the browser's dialog is to tap the switch under **Settings → Notifications**
yourself.

**Switched off by default at the deployment level.** With no `VAPID_PUBLIC_KEY` /
`VAPID_PRIVATE_KEY` in the environment the API serves `{"key": null}` from
`/api/push/key`, the client never asks for permission, and every send is a logged
no-op. Generate a pair with `npx web-push generate-vapid-keys`. **Rotating them
invalidates every existing subscription** — that is the protocol, not a limitation
here — and every device has to be switched on again.

The key is **fetched from the API rather than inlined** as a `NEXT_PUBLIC_` value,
so a rotation that updates the API without rebuilding the web app cannot leave the
two halves of the pair disagreeing. That failure is invisible at subscribe time
and shows up weeks later as a 403 from the push service.

**A subscription belongs to the browser, not the account.** Signing out deletes it
(see `SignOutButton`), which is what stops a shared shop-floor handset delivering
the previous person's leave decisions to whoever is holding it now.

---

## The pieces

| File | What it is |
|---|---|
| [`app/manifest.ts`](app/manifest.ts) | The web app manifest, served at `/manifest.webmanifest`. Name, icons, colours, `display: standalone`. |
| [`public/sw.js`](public/sw.js) | The service worker: caching rules, the offline fallback, and the `push` / `notificationclick` handlers. |
| [`lib/push.ts`](lib/push.ts) | Subscribing this browser to notifications, and keeping the server's copy in step. |
| [`components/console/NotificationToggle.tsx`](components/console/NotificationToggle.tsx) | The Notifications switch under Settings, in the rail and the phone's More sheet. |
| [`public/offline.html`](public/offline.html) | Self-contained offline page. No CSS, font or script from the network. |
| [`lib/pwa.ts`](lib/pwa.ts) | Pure device detection and per-platform instructions. Unit-tested. |
| [`components/pwa/useServiceWorker.ts`](components/pwa/useServiceWorker.ts) | Registers the worker; detects and applies updates. |
| [`components/pwa/useInstall.ts`](components/pwa/useInstall.ts) | Captures `beforeinstallprompt`; tracks installed/standalone state. |
| [`components/pwa/InstallButton.tsx`](components/pwa/InstallButton.tsx) | The button. Prompts where it can, shows the steps where it cannot. |
| [`components/pwa/StepList.tsx`](components/pwa/StepList.tsx) | The rendered steps, shared by `/install` and the button's sheet so the two cannot drift. |
| [`components/pwa/AppBanners.tsx`](components/pwa/AppBanners.tsx) | The one bottom bar: "update ready" or "install this app". |
| [`components/pwa/InstallGuide.tsx`](components/pwa/InstallGuide.tsx) | The interactive half of `/install`. |
| [`app/(marketing)/install/page.tsx`](<app/(marketing)/install/page.tsx>) | The shareable "Get the app" page. |
| [`scripts/generate-pwa-icons.mjs`](scripts/generate-pwa-icons.mjs) | Regenerates the icon set from `app/icon.png`. |
| [`scripts/verify-pwa.mjs`](scripts/verify-pwa.mjs) | Checks a running deployment is actually installable. |

---

## Caching: what is stored, and what is never stored

| Request | Strategy | Why |
|---|---|---|
| `/api/*` | **Never touched** | Access tokens, the roster, the punch itself. A cached response served to the next person on a shared phone would be one tenant's data shown to another. |
| Any non-GET | **Never touched** | A POST is a punch or a sign-in. Replaying one duplicates it. |
| RSC payloads (`?_rsc=`) | **Never touched** | Keyed to the build that produced them; a stale one is a hydration mismatch, which shows up as a blank screen. |
| Cross-origin | **Never touched** | Opaque responses are unreadable blobs against an unbounded quota. |
| Page navigations | Network first, 4s deadline, then last copy, then `/offline.html` | A page must be fresh — a cached console screen is yesterday's roster. But a navigation that hangs looks broken rather than offline. |
| `/_next/static/*` | Cache first | Content-hashed: the bytes cannot change without the URL changing. |
| `/models/*` | Cache first | ~10MB of face weights on the critical path of the one action the app exists for. |
| Images, fonts, `/icons/*` | Stale while revalidate | A stale logo for one load is not a defect; a blocking round trip for it every load is. |

### Offline does **not** mean offline punching

The service worker does not queue writes. A punch made with no connection is not
held in the browser.

That queue belongs to the API (`apps/api/src/offline/`), where it is durable,
ordered and replayed by a separate worker process. A second queue in a browser
cache would be a second source of truth for attendance, with no way to reconcile
the two when a phone that was offline for a day finally reconnects.

Offline here means **the app opens and says so**, including a plain statement of
whether a punch just made was recorded. See `public/offline.html`.

---

## Updates

Installed apps are not reloaded the way tabs are — someone opens it from the home
screen every morning and the window is never actually closed. Without a
deliberate update path, a fix shipped on Monday reaches a phone whenever that
phone happens to be restarted.

1. A deploy changes `sw.js`; the browser byte-compares it and installs the new
   worker in the background.
2. `useServiceWorker` notices the waiting worker and `AppBanners` shows **"A new
   version is ready"** with *Update now* / *Later*.
3. *Update now* posts `SKIP_WAITING`; the new worker takes control and the page
   reloads.
4. Long-lived windows re-check every 6 hours and on every return to the
   foreground.

**The one header that can strand a fleet:** `/sw.js` must be served with
`Cache-Control: public, max-age=0, must-revalidate`. It is set in
[`next.config.ts`](next.config.ts), but a reverse proxy or CDN in
front of the app can override it. If it does, the browser never re-fetches the
file, never sees it changed, and every installed device stays on the version it
has — indefinitely, with no visible symptom. `verify:pwa` warns when this is
wrong.

**When changing the caching rules in `sw.js`, bump `VERSION`.** Editing the file
ships a new worker, but the *cache contents* survive unless the names change.

---

## Changing the icon

The whole set is generated from `apps/web/app/icon.png` — a square, 8-bit RGBA,
non-interlaced PNG, 512×512 or larger:

```bash
pnpm --filter @liveattendance/web icons
```

That writes `public/icons/{icon,maskable}-{192,512}.png` and overwrites
`app/apple-icon.png`. Commit the results; they are not built at install time.

Two things the generator handles that a plain resize does not:

- **Maskable icons are inset to 62%.** Android crops a maskable icon to whatever
  shape the launcher uses — circle, squircle, teardrop — and guarantees only a
  centred 80%-diameter circle survives. An edge-to-edge mark gets clipped.
- **The Apple icon is flattened onto white.** iOS does not honour transparency on
  a home-screen icon; it composites onto **black**. The committed
  `app/apple-icon.png` was 47% transparent before this feature, which on an
  iPhone produced a black tile with a faint smudge on it.

---

## Verifying

```bash
pnpm --filter @liveattendance/web test          # detection matrix + service worker rules
pnpm --filter @liveattendance/web build
pnpm --filter @liveattendance/web start
pnpm --filter @liveattendance/web verify:pwa http://127.0.0.1:3000
```

`verify:pwa` checks a running server for the things browsers actually gate
installability on: manifest content type and fields, every listed icon returning
a real image, the worker having a fetch handler, `/offline.html` existing, the
iOS meta tags, and the `sw.js` cache header.

What it cannot check, and what therefore needs a device:

- **iOS.** Safari → Share → Add to Home Screen. Confirm the app opens with **no
  address bar** and the icon is **not a black square**.
- **Chrome's verdict.** DevTools → Application → Manifest reports exactly why an
  install is being refused, if it is.

### HTTPS is not optional

Service workers are refused on any insecure origin except `localhost`. This is
why the app is installable at `http://localhost:3000` during development and
silently is not over a LAN address like `http://192.168.1.20:3000`. Use the https
tunnel described in the deployment docs to test on a real phone.

---

## Development

The service worker **does register under `next dev`**, as `/sw.js?dev`, and the
query string is what makes that safe.

It has to register, because **Chrome will not offer to install a site that has no
service worker with a fetch handler**. With none on the dev server there is no
`beforeinstallprompt`, so the Install button has nothing to prompt with and falls
back to manual instructions — the feature looks broken to the only person who ever
runs `next dev`.

But the caching rules cannot run there. `sw.js` is cache-first on `/_next/static/`,
which is correct for content-hashed production output and ruinous for HMR chunks at
stable URLs — a developer would be served their own code from before the last save.

So `?dev` switches the worker into a mode where it **handles navigations and caches
nothing**: network-first with the offline-page fallback, and every other request
left entirely to the network. Enough for installability, invisible to HMR. Covered
by `tests/serviceWorker.test.ts` in both directions, since too much caching looks
like "my edits do nothing" and too little looks like "the install button is broken".

### Why the button may still not install on your machine

Once a browser has installed a web app it **stops firing `beforeinstallprompt` for
that origin permanently**. If you installed it by hand once, the button will not get
a prompt again until you uninstall it — in Chrome, open the installed app, then its
⋮ menu → *Uninstall*, or visit `chrome://apps`. Note the origin includes the port:
`localhost:3000` and `localhost:3001` are different apps.

The app detects this where it can — a stored `appinstalled` stamp, plus
`navigator.getInstalledRelatedApps()` on Chromium — and says "already installed"
rather than showing steps. `/install` carries a **"Not installed?"** link that clears
the stored stamp, because no browser fires anything when an app is *removed*.

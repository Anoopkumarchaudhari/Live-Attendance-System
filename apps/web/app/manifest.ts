import type { MetadataRoute } from 'next';
import { env } from '../lib/env';

/**
 * The web app manifest — what turns this site into something a phone will install.
 *
 * Next serves this file at /manifest.webmanifest and emits the <link rel="manifest">
 * itself, so nothing in the layout has to reference it. It is a route, not a static file
 * in public/, for one reason: the product name and tagline come from env, and a customer
 * who rebrands the app by editing .env must not end up with their own logo on a home
 * screen labelled somebody else's product.
 *
 * WHO READS WHAT, because the three platforms in scope do not agree on any of it:
 *
 *   Android / Chrome    Reads everything here. Installability is gated on this file
 *                       being reachable, `display` being standalone-ish, a 192px icon
 *                       existing, and a service worker with a fetch handler being
 *                       registered — all four, or the install prompt never fires.
 *   Windows / macOS     Edge and Chrome desktop install from the same manifest. `name`
 *                       and the 512px icon are what appear in the install dialog, the
 *                       Start menu and the dock.
 *   iOS / iPadOS        IGNORES most of this. Safari reads `display` and `name` and
 *                       nothing else — the icon comes from <link rel="apple-touch-icon">,
 *                       the status bar from a meta tag, and there is no install prompt to
 *                       fire at all. See components/pwa/InstallPrompt.tsx.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    /**
     * The identity the browser keys an installed copy on.
     *
     * Fixed to '/', NOT derived from start_url. If this is absent the browser falls back
     * to start_url, and then changing start_url later would read as a DIFFERENT app: the
     * installed copy on someone's phone stops receiving updates and a second icon appears
     * beside it. Pinning it means start_url stays free to change.
     */
    id: '/',
    name: env.NEXT_PUBLIC_APP_NAME,
    /**
     * What fits under a home-screen icon — roughly 12 characters before Android and iOS
     * both start truncating with an ellipsis. The configured name is used as-is rather
     * than being auto-shortened: cutting "LiveAttendance" to "LiveAtten…" in code would
     * be worse than letting the platform do it, and a customer who needs a shorter label
     * has NEXT_PUBLIC_APP_NAME to set.
     */
    short_name: env.NEXT_PUBLIC_APP_NAME,
    description: env.NEXT_PUBLIC_APP_TAGLINE,

    /**
     * '/' RATHER THAN A CONSOLE ROUTE, and that is the whole trick.
     *
     * middleware.ts already redirects the front door to the right console for whoever is
     * signed in on this browser — /owner/live for an owner, /employee/live for staff, the
     * punch screen either way. So the launch icon lands the right person on the one screen
     * they opened the app for, and a signed-out person on the marketing page, without the
     * manifest having to know a role it cannot possibly know at build time.
     *
     * Hard-coding /employee/live here would have been the obvious choice and would have
     * sent every owner through a redirect on every launch.
     */
    start_url: '/',
    /**
     * Everything on this origin is in the app. A narrower scope would open external-looking
     * links in a browser tab on top of the installed window — including /terms and /privacy,
     * which the console's own footer links to.
     */
    scope: '/',

    /**
     * No browser chrome: no URL bar, no tabs. This is the setting Chrome checks for
     * installability, and the one iOS reads to decide whether an added-to-home-screen page
     * opens in Safari or as its own app.
     */
    display: 'standalone',
    /**
     * The fallback ladder, for a browser that will not honour standalone. `minimal-ui`
     * keeps a reload button and a URL label; `browser` is a plain tab. Without this a
     * browser that cannot do standalone may refuse to install rather than degrade.
     */
    display_override: ['standalone', 'minimal-ui', 'browser'],

    /*
     * NO `orientation` KEY, deliberately.
     *
     * The obvious value is 'portrait' — staff punch in one-handed on a phone. But the
     * owner console is a payroll table and a roster, read on a tablet held sideways and on
     * a laptop, and `orientation` locks the INSTALLED WINDOW for everyone. Locking the app
     * to portrait to suit one of its two audiences would leave the other reading a
     * ten-column table down a 390px column.
     */

    /**
     * The status bar behind the phone header, and the title bar of the installed desktop
     * window. #000035 is the VISION handoff's navy, hand-copied because a manifest
     * cannot read a CSS variable — the band is one value on both themes precisely so a
     * strip of it never has to be two.
     *
     * KEEP THIS IN STEP WITH THE BAND, which has now moved twice. A manifest left behind
     * paints the installed window's title bar in the old colour, and that shows up only
     * after somebody installs the app.
     *
     * The matching <meta name="theme-color"> lives in the root layout's viewport export;
     * both are needed, because iOS reads the meta tag and ignores this.
     */
    theme_color: '#000035',
    /**
     * The splash screen Android paints while the app boots. #F2F2F3 is --ground, the
     * phone's own light technical ground, so the splash hands over to the real first
     * paint without a flash.
     *
     * A manifest gets ONE value and cannot media-query it, so a dark-theme launch does
     * flash light for the moment before CSS applies. Choosing the navy instead would trade
     * that for a flash on every LIGHT launch, and would not match the app on either.
     */
    background_color: '#F2F2F3',

    /**
     * Two purposes, four files, and the split matters.
     *
     * `any` icons are drawn as given — the transparent mark, edge to edge.
     * `maskable` icons are CROPPED by the launcher to a circle, squircle or teardrop
     * depending on the device, so those are the plated ones with the mark held inside the
     * 80% safe zone. Declaring one file as both — the common shortcut — means either a
     * clipped mark on Android or a postage stamp everywhere else.
     *
     * Regenerate with: node apps/web/scripts/generate-pwa-icons.mjs
     */
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      {
        src: '/icons/maskable-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/icons/maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],

    categories: ['business', 'productivity'],
    lang: 'en',
    dir: 'ltr',
    /**
     * There is no native app to prefer. Saying so explicitly stops a store listing that
     * happens to match the name from being offered instead of this one.
     */
    prefer_related_applications: false,
    /**
     * THE APP LISTING ITSELF, which reads as circular and is not.
     *
     * It is the documented way to make `navigator.getInstalledRelatedApps()` report whether
     * THIS web app is already installed on the device. Without an entry pointing at its own
     * manifest, that call returns an empty list for a web app no matter what is installed,
     * and a page has no way at all to find out.
     *
     * Why it is worth having: once a browser has installed a web app it stops firing
     * `beforeinstallprompt` for it permanently. A page that cannot tell "already installed"
     * from "not installable yet" answers both the same way — with instructions — which means
     * showing somebody how to install an app that is already on their Start menu.
     *
     * `prefer_related_applications` is false directly above, so this does NOT divert the
     * install to a store listing; the two fields are read for different purposes.
     */
    related_applications: [{ platform: 'webapp', url: '/manifest.webmanifest' }],
  };
}

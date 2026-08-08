import type { Metadata, Viewport } from 'next';
import { Oswald } from 'next/font/google';
import { env } from '../lib/env';
import { AppBanners } from '../components/pwa/AppBanners';
import './globals.css';

/**
 * The condensed display face for the "technical drawing" form language. next/font
 * self-hosts the files and inlines the @font-face, so this is NOT the render-blocking
 * webfont request §2 forbids — body text stays on the system stack.
 */
const display = Oswald({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-display',
  display: 'swap',
});

export const metadata: Metadata = {
  title: env.NEXT_PUBLIC_APP_NAME,
  description: env.NEXT_PUBLIC_APP_TAGLINE,

  /**
   * The name an installed copy is labelled with, alongside the manifest's. Windows and
   * some Android launchers read this tag rather than the manifest.
   */
  applicationName: env.NEXT_PUBLIC_APP_NAME,

  /**
   * iOS, which reads almost nothing from the manifest.
   *
   * `capable` is the tag that makes "Add to Home Screen" open a full-screen app rather than
   * a Safari tab with the site in it. Without it everything else here is decoration and
   * every iPhone install lands back in the browser — which is why this block exists at all,
   * given the manifest already says display: standalone.
   *
   * `statusBarStyle: 'black-translucent'` runs the app UNDER the status bar, so the phone's
   * brand band reaches the top of the screen the way a native app's does instead of sitting
   * below a white strip. It is what makes `viewport-fit: cover` and the safe-area insets
   * below load-bearing rather than optional: with this set and no inset handling, the clock
   * and the battery icon would sit on top of the header's own content.
   *
   * `title` is the home-screen label. Separate from `applicationName` because iOS truncates
   * differently, and separate from the page <title>, which changes per route — without this
   * the icon would be labelled after whichever page happened to be open when it was added.
   */
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: env.NEXT_PUBLIC_APP_NAME,
  },

  /**
   * A phone number in a payslip or an employee code is not something to dial. Safari
   * autolinks digit runs by default and styles them blue, which on the salary screens turns
   * arbitrary figures into telephone links.
   */
  formatDetection: { telephone: false },

  /**
   * THE LEGACY iOS TAG, and the reason it has to come through `other`.
   *
   * `appleWebApp.capable: true` above emits <meta name="mobile-web-app-capable"> — the
   * standardised spelling, and the only one Next 15 will produce. Safari honours it from
   * iOS 17.4, which is also the first version to read `display: standalone` out of the
   * manifest at all. Every iPhone below that reads ONE tag, the Apple-prefixed one, and
   * nothing else.
   *
   * That is not a hypothetical population. An iPhone 8 or X stops at iOS 16 and an iPhone 7
   * at iOS 15 — exactly the handsets that end up in the hands of shift staff. Without this
   * line, on those phones "Add to Home Screen" produces an icon that opens a Safari tab
   * with the address bar still showing, which reads as the install having failed.
   *
   * It cannot simply be written into the layout's <head>: Next recognises this name as one
   * of its own managed metadata keys and strips a hand-authored copy back out. `other` is
   * the documented way past that. Both tags together is Apple's own guidance; they do not
   * conflict, and scripts/verify-pwa.mjs fails the build check if this one goes missing.
   */
  other: { 'apple-mobile-web-app-capable': 'yes' },
};

/**
 * §1.2's --brand-band, and the notch.
 *
 * THEME COLOUR paints the Android status bar and the title bar of an installed desktop
 * window. #042D45 is the phone header's own band — the one token declared identically for
 * both themes precisely so a band of it never has to be two values — so the system chrome
 * and the app header become one continuous field instead of two blues meeting at a seam.
 *
 * The manifest carries the same value for browsers that read it there; both are needed,
 * because iOS reads only this one.
 *
 * VIEWPORT-FIT: COVER extends the page under the notch and the home indicator. It is
 * required by `black-translucent` above, and it is safe because the console already lays
 * out against `env(safe-area-inset-*)` — the tab bar pads for the home indicator, and main
 * clears both. Setting it without that padding would put the punch tab under the indicator.
 *
 * `maximumScale` and `userScalable` are DELIBERATELY NOT SET. Locking zoom is the standard
 * way to make an installed web app feel native and it is an accessibility failure (WCAG
 * 1.4.4): this app is read by people checking a salary figure on a 5-inch screen.
 */
export const viewport: Viewport = {
  themeColor: '#042D45',
  viewportFit: 'cover',
};

/**
 * The no-JavaScript reset.
 *
 * Framer Motion server-renders its `initial` state as inline styles, so every
 * animated element ships with `opacity: 0` baked into the HTML. With JavaScript that
 * is invisible for a few hundred milliseconds; WITHOUT it, the element never
 * animates and the page stays blank — the headline, the cards, the whole body.
 *
 * That is not an acceptable failure mode for a marketing page: it breaks reader
 * modes, text-only browsers, and anyone whose bundle failed to load. This <noscript>
 * block neutralises every motion wrapper so the content renders at its final state.
 * `!important` is required because it is overriding inline styles.
 *
 * The selectors match the `data-motion` markers on the wrappers and the `.char`
 * class on tagline glyphs, so adding a new animated component means adding the
 * marker — not remembering to touch this file.
 */
const NO_JS_RESET = `
[data-motion], .char {
  opacity: 1 !important;
  transform: none !important;
}
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={display.variable}>
      <head>
        <noscript>
          <style dangerouslySetInnerHTML={{ __html: NO_JS_RESET }} />
        </noscript>
      </head>
      {/*
       * No background class here: §1.2 makes `canvas` the page colour and globals.css
       * sets it in @layer base. A utility on <body> would win over that and silently
       * pin the whole app to `surface`, which is the CARD colour — every card would
       * then be invisible against the page behind it.
       */}
      {/* The print stylesheet flattens this — see the `html, body` rule in globals.css.
          `min-h-screen` here would otherwise reserve a full viewport on paper. */}
      <body className="min-h-screen text-ink antialiased">
        {children}
        {/*
         * MOUNTED AT THE ROOT, below the page, and that placement is the point.
         *
         * This is the one component that registers the service worker, and it has to run on
         * every route — the marketing pages, both consoles, the legal pages — because the
         * worker is what makes the app installable at all and a visitor may never see the
         * landing page. Putting it in the marketing layout would mean an employee sent
         * straight to /employee/login never registers one.
         *
         * Last in the body so its fixed bar sits above the page in paint order without
         * needing a z-index war with the console's sticky header.
         */}
        <AppBanners />
      </body>
    </html>
  );
}

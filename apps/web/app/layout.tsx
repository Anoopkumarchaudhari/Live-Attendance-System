import type { Metadata } from 'next';
import { Oswald } from 'next/font/google';
import { env } from '../lib/env';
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
      <body className="min-h-screen text-ink antialiased">{children}</body>
    </html>
  );
}

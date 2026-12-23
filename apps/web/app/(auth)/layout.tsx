import Link from "next/link";
import { env } from "../../lib/env";
import { MAKER } from "../../lib/brand";
import { AuthNav } from "../../components/ui/AuthNav";
import { MotionProvider } from "../../components/motion/MotionProvider";
import { PageTransition } from "../../components/motion/PageTransition";
import { AlertProvider } from "../../components/ui/AlertDialog";

/**
 * The auth shell. Deliberately plainer than the marketing one: no navigation to
 * wander off into while someone is halfway through a signup.
 *
 * The chrome carries the LANDING PAGE's colours so the hand-off from marketing to
 * signup reads as one product: the same navy glass bar on top (§7's `.glass-header`,
 * `checkin` at 72% with white identity), the same `raised` footer under a hairline.
 */
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <AlertProvider>
      <div className="flex min-h-screen flex-col bg-surface">
        <header className="glass-header">
          {/*
           * FULL-BLEED, for the reason SiteHeader is — and it is the same bar, so it
           * had to be the same decision. `mx-auto max-w-6xl` capped this row at 1152px,
           * which on a 1920px monitor parked the wordmark ~380px in from the left edge
           * and the role switch the same distance off the right, with two thirds of a
           * navy band empty between them. Chrome belongs to the window.
           *
           * The gutters are SiteHeader's exact ramp rather than a value picked to look
           * right here: someone arriving from the landing page sees this bar replace
           * that one, and a wordmark that jumps sideways on the way to signing in is
           * the one motion neither header intended.
           */}
          <div className="flex items-center justify-between gap-3 px-4 py-3 sm:gap-4 sm:px-6 lg:px-10 xl:px-14">
            <Link href="/" className="flex items-center gap-2 text-white">
              {/* The same logo the landing header and the console shell use, so signing
                  in does not pass through a screen wearing a different mark. */}
              <img
                src={env.NEXT_PUBLIC_APP_LOGO_URL}
                alt=""
                width={34}
                height={24}
                className="h-6 w-auto shrink-0"
              />
              <span className="font-display text-body font-semibold uppercase tracking-wide">
                {env.NEXT_PUBLIC_APP_NAME}
              </span>
            </Link>

            <AuthNav />
          </div>
        </header>

        <main id="main" className="flex-1">
          {/* The auth screens are forms, so the entrance is the only motion here — no
            scroll reveals to fight with a keyboard appearing on a phone. */}
          <MotionProvider>
            <PageTransition>{children}</PageTransition>
          </MotionProvider>
        </main>

        {/* Black, like the marketing footer — the two are the same band and a person
            crossing from one to the other should not see it change colour. */}
        <footer className="on-black border-t border-line">
          {/* Same gutters as the header above it, so the two bands line up down the
              page — a footer still on the old 1152px column under a full-bleed header
              reads as a mistake rather than as a narrower measure. */}
          <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 px-4 py-4 text-label text-ink3 sm:px-6 lg:px-10 xl:px-14">
            <div className="flex gap-5">
              <Link href="/terms" className="hover:text-brand-ink">
                Terms
              </Link>
              <Link href="/privacy" className="hover:text-brand-ink">
                Privacy
              </Link>
            </div>
            <span className="whitespace-nowrap">
              {MAKER} · {env.NEXT_PUBLIC_FOUNDER_NAME}
            </span>
          </div>
        </footer>
      </div>
    </AlertProvider>
  );
}

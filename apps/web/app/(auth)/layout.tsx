import Link from "next/link";
import { env } from "../../lib/env";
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
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-3">
            <Link href="/" className="flex items-center gap-2 text-white">
              <svg
                viewBox="0 0 24 24"
                className="h-6 w-6 text-brand-sub"
                aria-hidden="true"
              >
                <circle
                  cx="12"
                  cy="12"
                  r="10"
                  className="fill-current opacity-25"
                />
                <path
                  d="M12 6v6l4 2"
                  className="stroke-current"
                  strokeWidth="2"
                  strokeLinecap="round"
                  fill="none"
                />
              </svg>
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

        <footer className="border-t border-line bg-raised">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-5 gap-y-2 px-6 py-4 text-label text-ink3">
            <div className="flex gap-5">
              <Link href="/terms" className="hover:text-brand-ink">
                Terms
              </Link>
              <Link href="/privacy" className="hover:text-brand-ink">
                Privacy
              </Link>
            </div>
            <span className="font-mono uppercase tracking-[0.14em]">
              by {env.NEXT_PUBLIC_FOUNDER_NAME}
            </span>
          </div>
        </footer>
      </div>
    </AlertProvider>
  );
}

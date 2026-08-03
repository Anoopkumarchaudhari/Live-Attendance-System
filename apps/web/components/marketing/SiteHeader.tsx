import Link from 'next/link';
import { env } from '../../lib/env';

/**
 * Platform identity, top-left (§8.1). The tenant identity that sits top-right in the
 * console has no meaning here — nobody is signed in on a marketing page.
 *
 * The bar is `brand.ink` and the primary button is `brand.primary`: deliberately
 * different colours, so the call to action stays visible against the surface it sits
 * on instead of dissolving into it.
 */
export function SiteHeader() {
  return (
    <header className="glass-header sticky top-0 z-20">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-3">
        <Link
          href="/"
          className="flex items-center gap-2 rounded-ctl text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
        >
          {/* Inline, not an <img>: no extra request, no layout shift, no 404 if the
              logo file is missing from a fresh deployment. */}
          <svg viewBox="0 0 24 24" className="h-7 w-7 text-brand-sub" aria-hidden="true">
            <circle cx="12" cy="12" r="10" className="fill-current opacity-25" />
            <path
              d="M12 6v6l4 2"
              className="stroke-current"
              strokeWidth="2"
              strokeLinecap="round"
              fill="none"
            />
          </svg>
          <span className="text-base font-semibold tracking-tight">
            {env.NEXT_PUBLIC_APP_NAME}
          </span>
        </Link>

        <nav className="flex items-center gap-2" aria-label="Account">
          <Link
            href="/employee/login"
            className="btn btn-ghost btn-on-fill btn-sm"
          >
            Sign in
          </Link>
          <Link
            href="/choose-role"
            className="btn btn-primary btn-sm"
          >
            Create an account
          </Link>
        </nav>
      </div>
    </header>
  );
}

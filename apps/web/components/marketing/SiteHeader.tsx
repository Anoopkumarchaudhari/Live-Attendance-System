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
      {/* Tighter gutters and gap on a phone. At 360px — the commonest Android width —
          the desktop spacing left the nav about 45px short of fitting, and `.btn` is
          built to grow a two-line label rather than overflow, so the shortfall showed
          up as "Sign in" over two lines and "Create an account" over three. */}
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:gap-4 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2 rounded-ctl text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
        >
          {/*
           * The real logo, from NEXT_PUBLIC_APP_LOGO_URL.
           *
           * This was a placeholder clock drawn inline, because the configured logo
           * pointed at a /logo.svg that had never existed — so the variable was dead
           * config and the 404 was invisible. It resolves to a real file now.
           *
           * width/height are stated so the box is reserved before the image arrives:
           * without them the wordmark and both buttons shift sideways on load, in a
           * sticky header that is on screen the whole time.
           */}
          <img
            src={env.NEXT_PUBLIC_APP_LOGO_URL}
            alt=""
            width={40}
            height={28}
            className="h-7 w-auto shrink-0"
          />
          {/*
           * The wordmark yields below 360px, and only there.
           *
           * Every real phone keeps it — 360 is the commonest Android width and the
           * smallest iPhone is 375 — so this is the last 40px of headroom rather than a
           * mobile treatment. The mark and the link itself remain, so the header is
           * still identifiably the product and still goes home.
           */}
          <span className="hidden text-base font-semibold tracking-tight min-[360px]:inline">
            {env.NEXT_PUBLIC_APP_NAME}
          </span>
        </Link>

        <nav className="flex items-center gap-2" aria-label="Account">
          <Link
            href="/employee/login"
            className="btn btn-ghost btn-on-fill btn-sm whitespace-nowrap"
          >
            Sign in
          </Link>
          {/*
           * The label shortens on a phone; the ACCESSIBLE NAME does not.
           *
           * aria-label carries the full wording, and both spans are hidden from the
           * accessibility tree — otherwise a screen reader would read whichever text is
           * merely display:none-ed out, or worse, concatenate the two into "Sign
           * upCreate an account".
           */}
          <Link
            href="/choose-role"
            aria-label="Create an account"
            className="btn btn-primary btn-sm whitespace-nowrap"
          >
            <span aria-hidden="true" className="sm:hidden">
              Sign up
            </span>
            <span aria-hidden="true" className="hidden sm:inline">
              Create an account
            </span>
          </Link>
        </nav>
      </div>
    </header>
  );
}

import Link from 'next/link';
import { env } from '../../lib/env';
import { InstallButton } from '../pwa/InstallButton';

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
      {/*
       * FULL-BLEED, unlike every section below it.
       *
       * This row used to be `mx-auto max-w-6xl`, matching the page content — which on a
       * 1920px monitor parked the wordmark ~380px in from the left edge and the buttons
       * the same distance off the right, with a third of the bar empty between them.
       * A band that spans the viewport whose CONTENTS stop short of it reads as a
       * floating strip rather than as chrome.
       *
       * THE COST IS THE ALIGNMENT: the logo no longer sits on the same vertical as the
       * hero headline under it. That is the trade — chrome belongs to the window, the
       * content belongs to the column, and this bar is chrome. It is also the reason the
       * padding grows in steps rather than being one large value: at `lg` the gutter is
       * still narrower than the content's own, so nothing appears to hang off the page.
       *
       * Tighter gutters and gap on a phone, which is unchanged. At 360px — the commonest
       * Android width — the desktop spacing left the nav about 45px short of fitting, and
       * `.btn` is built to grow a two-line label rather than overflow, so the shortfall
       * showed up as "Sign in" over two lines and "Create an account" over three.
       */}
      <div className="flex items-center justify-between gap-3 px-4 py-3 sm:gap-4 sm:px-6 lg:px-10 xl:px-14">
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
          {/*
           * THE INSTALL BUTTON, and it is `sm:` and up ONLY.
           *
           * Not a preference — an arithmetic constraint. This bar already runs about 45px
           * short at 360px with two buttons on it, which is why the wordmark beside the
           * logo disappears below 360 and why "Create an account" shortens to "Sign up".
           * A third control here would push the row into wrapping on every common Android
           * width, and `.btn` grows a two-line label rather than overflowing — so the
           * header would silently become two rows tall on the phones that matter most.
           *
           * Nothing is lost on those phones. They get the install offer in four other
           * places, all of which have room for it: the hero button below the fold-line,
           * the "Put it on your phone" band, the footer link, and the bottom banner that
           * appears four seconds in. A phone is the one device where this app is
           * IMPOSSIBLE to miss; the header is where it is merely convenient.
           *
           * `btn-on-fill` because this sits on the glass header's brand field, where the
           * plain ghost's near-white hover and near-black label are both unreadable.
           */}
          <InstallButton
            label="Install"
            className="btn btn-ghost btn-on-fill btn-sm hidden whitespace-nowrap sm:inline-flex"
          />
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

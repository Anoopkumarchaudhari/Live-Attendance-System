import Link from 'next/link';
import { env } from '../../lib/env';
import {
  addressLines,
  contact,
  hasAddress,
  hasPhone,
  legalEntity,
  MAKER,
  socials,
} from '../../lib/brand';

/**
 * §7e — four columns, then a bottom bar.
 *
 * Every column is conditional on its env values. A blank social URL removes the icon
 * entirely rather than rendering a dead link, and a blank address drops the column
 * instead of leaving a labelled void.
 */
export function Footer() {
  const year = new Date().getFullYear();

  return (
    // `on-black` is the background AND the ink: see globals.css for why a black footer
    // cannot just swap `bg-raised` — every token inside it is solved against a pale card
    // on the light theme and would be unreadable here.
    <footer className="on-black border-t border-line">
      <div className="mx-auto grid max-w-6xl gap-10 px-6 py-12 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <h2 className="flex items-center gap-2 text-body font-semibold uppercase tracking-wide text-brand-ink">
            {/*
             * The logo, from NEXT_PUBLIC_APP_LOGO_URL.
             *
             * A plain <img> with explicit dimensions: the asset is a small static PNG
             * already sized for its largest use, so there is nothing for the optimiser
             * to do, and stating width/height reserves the box before it loads so the
             * footer heading does not jump.
             */}
            <img
              src={env.NEXT_PUBLIC_APP_LOGO_URL}
              alt=""
              width={34}
              height={24}
              className="h-6 w-auto"
            />
            {env.NEXT_PUBLIC_APP_NAME}
          </h2>
          <p className="mt-3 text-body text-ink3">{env.NEXT_PUBLIC_APP_TAGLINE}</p>
          {/* The maker, then the developer with a role tag in place of "Developed by". */}
          <p className="mt-3 text-body font-semibold text-ink2">{MAKER}</p>
          <p className="mt-1.5 flex items-center gap-2 text-body text-ink3">
            {env.NEXT_PUBLIC_FOUNDER_NAME}
            <span className="rounded-pill bg-brand-wash px-2 py-0.5 text-[11px] font-bold uppercase tracking-[0.08em] text-brand-ink">
              Developer
            </span>
          </p>

          {/*
           * THE PERMANENT WAY TO THE INSTALL PAGE.
           *
           * The install banner is the loud route and it is not enough on its own: it is
           * dismissible, it is suppressed for a month afterwards, and it never appears at
           * all on the browsers that most need the instructions — Safari on a Mac, Firefox
           * anywhere, and every in-app browser a link gets opened in. A footer link is on
           * every marketing page, costs nothing, and is somewhere an owner can find again
           * when they are asked "how do I get this on my phone" for the fourth time.
           */}
          <Link
            href="/install"
            className="mt-4 inline-flex items-center gap-2 text-body text-ink3 underline underline-offset-2 hover:text-brand-ink"
          >
            <svg
              viewBox="0 0 20 20"
              className="h-4 w-4 shrink-0"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              {/* A download arrow into a tray — the one glyph that reads as "get this". */}
              <path d="M10 3v9m0 0 3.5-3.5M10 12 6.5 8.5M3.5 13.5v2A1.5 1.5 0 0 0 5 17h10a1.5 1.5 0 0 0 1.5-1.5v-2" />
            </svg>
            Get the app
          </Link>

          {/*
           * A blank URL removes its icon entirely — §7's Definition of Done tests that,
           * and it is why this renders nothing at all rather than a row of dead links
           * when nobody has configured a profile yet.
           */}
          {socials.length > 0 && (
            <ul className="mt-5 flex flex-wrap gap-2.5" aria-label="Social links">
              {socials.map((social) => (
                <li key={social.label}>
                  <a
                    href={social.url}
                    // 40px, above the 44px guidance only because these sit in a footer
                    // rather than on a task path — still comfortably tappable.
                    className="group flex h-10 w-10 items-center justify-center rounded-ctl border border-line bg-surface transition duration-micro hover:-translate-y-0.5 hover:border-transparent hover:shadow-card focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-sub motion-reduce:hover:translate-y-0"
                    rel="noopener noreferrer me"
                    target="_blank"
                    /*
                     * The brand colour drives the hover wash as well as the glyph, via
                     * one custom property. Two declarations would be two places to
                     * forget when a platform rebrands.
                     */
                    style={
                      social.color
                        ? ({ '--social': social.color } as React.CSSProperties)
                        : undefined
                    }
                  >
                    {/* The accessible name is the label; the glyph is decorative. */}
                    <span className="sr-only">{social.label}</span>
                    <svg
                      viewBox="0 0 24 24"
                      className={`h-[18px] w-[18px] transition-transform duration-micro group-hover:scale-110 motion-reduce:group-hover:scale-100 ${
                        // X has no fixed colour: its mark is black, which vanishes on
                        // the dark footer. `text-ink` follows the theme instead.
                        social.color === null ? 'fill-ink' : ''
                      }`}
                      aria-hidden="true"
                      style={
                        social.color && !social.gradient
                          ? { fill: 'var(--social)' }
                          : undefined
                      }
                    >
                      {social.gradient && (
                        <defs>
                          {/* Keyed by label so two gradients can never share an id —
                              duplicate ids make every one of them use the first. */}
                          <linearGradient
                            id={`social-${social.label}`}
                            x1="0%"
                            y1="100%"
                            x2="100%"
                            y2="0%"
                          >
                            {social.gradient.map((stop) => (
                              <stop
                                key={stop.offset}
                                offset={stop.offset}
                                stopColor={stop.color}
                              />
                            ))}
                          </linearGradient>
                        </defs>
                      )}
                      <path
                        d={social.path}
                        fill={
                          social.gradient ? `url(#social-${social.label})` : undefined
                        }
                      />
                    </svg>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <h2 className="text-body font-semibold uppercase tracking-wide text-brand-ink">Contact</h2>
          <ul className="mt-3 space-y-2 text-body text-ink3">
            <li>
              <a
                className="underline underline-offset-2 hover:text-brand-ink"
                href={`mailto:${contact.email}`}
              >
                {contact.email}
              </a>
            </li>
            {hasPhone && (
              <li>
                <a
                  className="underline underline-offset-2 hover:text-brand-ink"
                  href={`tel:${contact.phoneHref}`}
                >
                  {contact.phone}
                </a>
              </li>
            )}
          </ul>
        </div>

        {/* §7f — the address, repeated in the Terms contact clause. */}
        {hasAddress && (
          <div>
            <h2 className="text-body font-semibold uppercase tracking-wide text-brand-ink">
              Address
            </h2>
            <address className="mt-3 space-y-1 text-body not-italic text-ink3">
              {addressLines.map((line) => (
                <div key={line}>{line}</div>
              ))}
            </address>
          </div>
        )}

        <div>
          <h2 className="text-body font-semibold uppercase tracking-wide text-brand-ink">Legal</h2>
          <ul className="mt-3 space-y-2 text-body text-ink3">
            <li>
              <Link className="underline underline-offset-2 hover:text-brand-ink" href="/terms">
                Terms of Service
              </Link>
            </li>
            <li>
              <Link
                className="underline underline-offset-2 hover:text-brand-ink"
                href="/privacy"
              >
                Privacy Policy
              </Link>
            </li>
            <li>
              <Link
                className="underline underline-offset-2 hover:text-brand-ink"
                href="/refund"
              >
                Refund Policy
              </Link>
            </li>
          </ul>
        </div>
      </div>

      <div className="border-t border-line">
        <div className="mx-auto max-w-6xl px-6 py-5 text-body text-ink3">
          © {year} {legalEntity}. All rights reserved.
        </div>
      </div>
    </footer>
  );
}

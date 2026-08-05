import Link from 'next/link';
import { env } from '../../lib/env';
import { addressLines, contact, hasAddress, hasPhone, legalEntity, socials } from '../../lib/brand';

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
    <footer className="border-t border-line bg-raised">
      <div className="mx-auto grid max-w-6xl gap-10 px-6 py-12 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <h2 className="flex items-center gap-2 text-body font-semibold uppercase tracking-wide text-ink">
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
          <p className="mt-3 text-body text-ink3">by {env.NEXT_PUBLIC_FOUNDER_NAME}</p>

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
          <h2 className="text-body font-semibold uppercase tracking-wide text-ink">Contact</h2>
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
            <h2 className="text-body font-semibold uppercase tracking-wide text-ink">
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
          <h2 className="text-body font-semibold uppercase tracking-wide text-ink">Legal</h2>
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

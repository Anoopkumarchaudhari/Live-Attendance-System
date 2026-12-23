import Link from 'next/link';
import type { Metadata } from 'next';
import { env } from '../../lib/env';
import { AnimatedTagline } from '../../components/marketing/AnimatedTagline';
import { InstallButton } from '../../components/pwa/InstallButton';
import { Reveal, RevealGroup, RevealItem } from '../../components/motion/Reveal';
import { HeroFilms } from '../../components/marketing/HeroFilms';

export const metadata: Metadata = {
  title: `${env.NEXT_PUBLIC_APP_NAME} — ${env.NEXT_PUBLIC_APP_TAGLINE}`,
  description:
    'Geo-verified attendance and payroll. Employees punch in from a phone with time, ' +
    'location and a photo; payroll calculates itself from what actually happened.',
};

/**
 * §7 — the landing page, Golden look (2026-12-23): a cream hero with the tagline, the
 * three actions and the two 30-second films (employee, then owner) playing behind its right
 * half, four features named in a few words, the check-in-to-salary flow as a moving
 * diagram, and one closing call to action.
 * Words stay short on purpose: the people this is for read a headline and a button, not
 * paragraphs, so the films and the diagram do the explaining.
 *
 * The films are rendered from scenes, not screen recordings, so they show no real person's
 * data; regenerate them when the punch card or the console changes shape.
 *
 * Still a SERVER component; only the animation wrappers are client components.
 */

const FEATURES = [
  { icon: 'pin', title: 'Inside the office only' },
  { icon: 'camera', title: 'Photo on every punch' },
  { icon: 'live', title: 'Works offline' },
  { icon: 'pay', title: 'Salary in one tap' },
] as const;

type FeatureIcon = (typeof FEATURES)[number]['icon'] | 'phone' | 'shield';

export default function LandingPage() {
  return (
    <>
      {/* ---------------------------------------------------------------- §7a */}
      <HeroFilms>
        <h1 className="max-w-2xl text-4xl font-bold tracking-tight sm:text-5xl">
          {/* Each character carries its own colour from the ink -> gold-ink ramp
              (TAGLINE_GRADIENT), so no bg-clip-text here. */}
          <AnimatedTagline text={env.NEXT_PUBLIC_APP_TAGLINE} />
        </h1>

        <Reveal soft delay={0.08}>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/choose-role" className="btn btn-primary btn-lg">
              Create an account
            </Link>
            <Link href="/employee/login" className="btn btn-secondary btn-lg">
              Sign in
            </Link>
            {/* Secondary on purpose: the app is useless without an account. */}
            <InstallButton label="Install the app" className="btn btn-secondary btn-lg" />
          </div>
        </Reveal>
      </HeroFilms>

      {/* ---------------------------------------------------------------- §7b */}
      <section className="mx-auto max-w-6xl px-6 py-10">
        <RevealGroup
          as="ul"
          stagger={0.05}
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          {FEATURES.map((feature) => (
            <RevealItem
              as="li"
              key={feature.title}
              className="flex items-center gap-3 rounded-card border border-hairline bg-surface p-3"
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-ctl bg-nav text-accent">
                <Glyph name={feature.icon} />
              </span>
              <span className="text-base font-semibold text-ink">{feature.title}</span>
            </RevealItem>
          ))}
        </RevealGroup>
      </section>

      {/* ---------------------------------------------------------------- §7d */}
      <section className="mx-auto max-w-6xl px-6 py-10">
        <Reveal soft>
          <h2 className="text-3xl font-bold tracking-tight text-ink sm:text-4xl">
            From a tap to a salary slip
          </h2>
          <p className="mt-2 text-lg text-ink2">
            Every check-in travels this path. You never touch paper.
          </p>
        </Reveal>
        <div className="mt-8 rounded-[28px] border border-hairline bg-surface p-6 sm:p-8">
          <ol className="flex flex-col items-stretch lg:flex-row lg:items-start">
            {FLOW.map((step, i) => (
              <li key={step.title} className="contents">
                {i > 0 && (
                  <span
                    aria-hidden="true"
                    className="flow-line my-2 ml-[30px] h-10 w-[3px] shrink-0 rounded-pill lg:mx-0 lg:mt-8 lg:h-[3px] lg:w-auto lg:flex-1"
                  />
                )}
                <div className="flex items-center gap-4 lg:w-44 lg:flex-col lg:text-center">
                  <span className="relative flex h-16 w-16 shrink-0 items-center justify-center rounded-[20px] border border-hairline bg-nav text-accent">
                    <span
                      aria-hidden="true"
                      className="flow-pulse absolute inset-0 rounded-[20px] border-2 border-brand"
                      style={{ animationDelay: `${i * 0.6}s` }}
                    />
                    <Glyph name={step.icon} size={28} />
                  </span>
                  <div>
                    <p className="text-lg font-bold text-ink">{step.title}</p>
                    <p className="text-body text-ink2">{step.text}</p>
                  </div>
                </div>
              </li>
            ))}
          </ol>
          <p className="mt-7 flex items-center gap-3 rounded-card bg-brand-wash px-4 py-3 text-body font-semibold text-brand-ink">
            <Glyph name="live" />
            No signal? The app keeps the check-in and sends it when the internet is back.
          </p>
        </div>
      </section>

      {/* ---------------------------------------------------------------- §7e */}
      <section className="mx-auto max-w-6xl px-6 pb-16 pt-6">
        <Reveal soft>
          <div className="flex flex-col items-start gap-5 rounded-[28px] bg-nav px-6 py-8 sm:flex-row sm:items-center sm:justify-between sm:px-10">
            <div>
              <p className="text-2xl font-bold text-accent sm:text-3xl">
                Ready in two minutes
              </p>
              <p className="mt-1 text-lg text-nav-muted">
                Make your company, share one link, done.
              </p>
            </div>
            <Link href="/choose-role" className="btn btn-primary btn-lg">
              Create an account
            </Link>
          </div>
        </Reveal>
      </section>
    </>
  );
}

const FLOW = [
  { icon: 'phone', title: 'Staff taps Check in', text: 'On their own phone.' },
  { icon: 'shield', title: 'Vision checks', text: 'Right place, real face.' },
  { icon: 'live', title: 'You see it live', text: 'Who is in, late or away.' },
  { icon: 'pay', title: 'Salary counts itself', text: 'Slips go to every phone.' },
] as const;

/** The feature and flow glyphs, strokes in the app's icon style. Decorative. */
function Glyph({ name, size = 20 }: { name: FeatureIcon; size?: number }) {
  const paths: Record<FeatureIcon, React.ReactNode> = {
    phone: (
      <>
        <rect x="6" y="2" width="12" height="20" rx="3" />
        <path d="M11 18h2" />
      </>
    ),
    shield: (
      <>
        <path d="M12 22s8-3.5 8-10V5l-8-3-8 3v7c0 6.5 8 10 8 10z" />
        <path d="M8.5 12l2.5 2.5 4.5-5" />
      </>
    ),
    pin: (
      <>
        <path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" />
        <circle cx="12" cy="9.5" r="2.5" />
      </>
    ),
    camera: (
      <>
        <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
        <circle cx="12" cy="13" r="4" />
      </>
    ),
    live: (
      <>
        <circle cx="12" cy="12" r="2" />
        <path d="M16.24 7.76a6 6 0 0 1 0 8.49M7.76 16.24a6 6 0 0 1 0-8.49M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14" />
      </>
    ),
    pay: (
      <>
        <rect x="2" y="6" width="20" height="12" rx="2" />
        <circle cx="12" cy="12" r="2.5" />
        <path d="M6 12h.01M18 12h.01" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}

import Link from 'next/link';
import type { Metadata } from 'next';
import { env } from '../../lib/env';
import { AnimatedTagline } from '../../components/marketing/AnimatedTagline';
import { InstallButton } from '../../components/pwa/InstallButton';
import { Reveal, RevealGroup, RevealItem } from '../../components/motion/Reveal';

export const metadata: Metadata = {
  title: `${env.NEXT_PUBLIC_APP_NAME} — ${env.NEXT_PUBLIC_APP_TAGLINE}`,
  description:
    'Geo-verified attendance and payroll. Employees punch in from a phone with time, ' +
    'location and a photo; payroll calculates itself from what actually happened.',
};

/**
 * §7 — the landing page, sections a to d. The footer (e, f) is in the layout, and the
 * legal pages (g) are their own routes.
 *
 * This page itself is still a SERVER component. Only the animation wrappers are
 * client components, and they take server-rendered children — so every word of this
 * content is in the initial HTML, and Framer Motion is layered on top of markup that
 * already exists rather than being responsible for producing it.
 */

const STEPS = [
  {
    title: 'The owner sets up',
    body: 'Create the company, draw the office geofence on a map, set the day rules.',
  },
  {
    title: 'Employees join with the code',
    body: 'They sign up with your company code. You approve each one before they can record anything.',
  },
  {
    title: 'Everyone punches inside the geofence',
    body: 'Each punch captures the time, the GPS reading and a selfie, checked against the fence.',
  },
  {
    title: 'Payroll calculates itself',
    body: 'Present, half and absent days feed the salary calculation. No spreadsheet at month end.',
  },
];

const FEATURES = [
  { title: 'Live check-in and check-out with photo', body: 'Every punch carries a timestamped selfie.' },
  { title: 'GPS geofencing', body: 'Punches are checked against the area you drew, and told how far away they are.' },
  { title: 'Automatic half-day and absent', body: 'Late arrivals and short days are classified by your own cutoffs.' },
  { title: 'PF and allowance', body: 'Set a rate per person; it applies from the date you choose.' },
  { title: 'Payable salary calculation', body: 'Computed to the paisa in decimal arithmetic, never floating point.' },
  { title: 'Month calendar with festivals and week-offs', body: 'Colour-coded and lettered, so it reads without relying on colour.' },
  { title: 'Employee approval workflow', body: 'Nobody records attendance until the owner approves them.' },
  { title: 'Full audit history', body: 'Every change keeps who, what, when and why. The record cannot be rewritten.' },
  { title: 'Offline mode', body: 'Punches are stored on the device server-side and sync when the network returns.' },
];

const INTRO = [
  {
    title: 'What it is',
    body: 'An attendance system for workplaces where people are physically present. Employees punch in and out from their own phone. Each punch records the time, a GPS reading and a photo, and is only accepted inside the area the owner marked on a map.',
  },
  {
    title: 'Who it is for',
    body: 'Small and mid-sized businesses with staff on site — workshops, clinics, retail floors, production units. Anywhere a register is still being signed by hand, or a spreadsheet is being reconciled at the end of every month.',
  },
  {
    title: 'What is different',
    body: 'Attendance and payroll are the same system, not two that have to agree. A punch is recorded before the network is involved, so a dropped connection at 09:00 does not lose anyone’s day.',
  },
];

const OWNER_STEPS = [
  { title: 'Your details', body: 'Company name, address, your name and email, and a password.' },
  { title: 'Verify your email', body: 'A six-digit code, valid for ten minutes.' },
  { title: 'Review and edit', body: 'Check everything before it is created. Changing the email re-verifies it.' },
  { title: 'Done', body: 'Your company code appears — share it with your staff so they can join.' },
];

const EMPLOYEE_STEPS = [
  { title: 'Your details', body: 'Name, email, password and address.' },
  { title: 'Review and edit', body: 'Check it before sending.' },
  { title: 'Join the company', body: "Enter your employer's email and company code." },
  { title: 'Wait for approval', body: 'Your employer approves the request; then you can punch in.' },
];

export default function LandingPage() {
  return (
    <>
      {/* ---------------------------------------------------------------- §7a */}
      <section className="char-stage-clip relative mx-auto max-w-6xl px-6 pb-16 pt-14 sm:pt-20">
        {/*
         * §7 — the radial brand wash.
         *
         * A single painted gradient behind the hero, not an image: it costs no request,
         * scales to any viewport, and inherits the dark-mode brand channel so it does
         * not have to be re-authored for the dark theme. `pointer-events-none` because
         * it sits over the section box and would otherwise eat the CTA clicks.
         */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 -top-24 -z-10 h-[520px] bg-[radial-gradient(60%_60%_at_30%_0%,rgb(var(--brand)/0.18),transparent_70%)]"
        />

        <h1 className="max-w-3xl text-4xl font-semibold tracking-tight sm:text-5xl">
          {/* No bg-clip-text here, deliberately: the glyphs are individually
              transformed, and a clipped background cannot paint into their
              compositing layers. Each character carries its own colour sampled from
              the ink -> primary -> accent ramp instead. */}
          <AnimatedTagline text={env.NEXT_PUBLIC_APP_TAGLINE} />
        </h1>

        <Reveal soft>
          <p className="mt-5 max-w-2xl text-lg text-ink3">
            {env.NEXT_PUBLIC_APP_NAME} records attendance where the work actually happens —
            time, location and a photo on every punch — and turns it into payable salary
            without a spreadsheet.
          </p>
        </Reveal>

        <Reveal soft delay={0.08}>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              href="/choose-role"
              className="btn btn-primary btn-lg"
            >
              Create an account
            </Link>
            <Link
              href="/employee/login"
              className="btn btn-secondary btn-lg"
            >
              Sign in
            </Link>
            {/*
             * Third, and SECONDARY — not primary.
             *
             * Installing is not the first thing a new visitor should do: the app is
             * useless without an account, and an icon on a home screen that opens a
             * sign-up form is a worse first run than the sign-up form itself. It sits
             * beside the two account actions rather than above them, and the band lower
             * down the page makes the full case once somebody has read what this is.
             *
             * `flex-wrap` on the row is what makes a third button safe here: on a narrow
             * phone it drops to its own line instead of squeezing the other two.
             */}
            <InstallButton label="Install app" className="btn btn-secondary btn-lg" />
          </div>
        </Reveal>

        <DeviceMock />

        <RevealGroup className="mt-14 grid gap-8 md:grid-cols-3">
          {INTRO.map((item) => (
            <RevealItem key={item.title}>
              <h2 className="text-base font-semibold text-brand-ink">{item.title}</h2>
              <p className="mt-2 text-body leading-relaxed text-ink3">{item.body}</p>
            </RevealItem>
          ))}
        </RevealGroup>
      </section>

      {/* ---------------------------------------------------------------- §7b */}
      <section className="border-t border-line bg-raised">
        <div className="mx-auto max-w-6xl px-6 py-16">
          <Reveal soft>
            <h2 className="text-2xl font-semibold tracking-tight text-brand-ink">How it works</h2>
          </Reveal>

          <RevealGroup as="ol" className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((step, index) => (
              <RevealItem
                as="li"
                key={step.title}
                className="rounded-card border border-line bg-surface p-5 shadow-sm"
              >
                <span className="flex h-8 w-8 items-center justify-center rounded-pill bg-brand text-body font-semibold text-white">
                  {index + 1}
                </span>
                <h3 className="mt-4 text-base font-semibold text-brand-ink">{step.title}</h3>
                <p className="mt-2 text-body leading-relaxed text-ink3">{step.body}</p>
              </RevealItem>
            ))}
          </RevealGroup>
        </div>
      </section>

      {/* ---------------------------------------------------------------- §7c */}
      <section className="mx-auto max-w-6xl px-6 py-16">
        <Reveal soft>
          <h2 className="text-2xl font-semibold tracking-tight text-brand-ink">Features</h2>
        </Reveal>

        <RevealGroup as="ul" stagger={0.05} className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((feature) => (
            <RevealItem
              as="li"
              key={feature.title}
              className="rounded-card border border-line p-5"
            >
              <h3 className="text-base font-semibold text-brand-ink">{feature.title}</h3>
              <p className="mt-2 text-body leading-relaxed text-ink3">{feature.body}</p>
            </RevealItem>
          ))}
        </RevealGroup>
      </section>

      {/* ---------------------------------------------------------------- §7d */}
      <section className="border-t border-line bg-raised">
        <div className="mx-auto max-w-6xl px-6 py-16">
          <Reveal soft>
            <h2 className="text-2xl font-semibold tracking-tight text-brand-ink">
              How to create an account
            </h2>
            <p className="mt-2 text-body text-ink3">
              Four steps either way. The owner creates the company; everyone else joins it.
            </p>
          </Reveal>

          <RevealGroup stagger={0.12} className="mt-8 grid gap-8 md:grid-cols-2">
            <RevealItem>
              <Stepper title="If you are the owner" steps={OWNER_STEPS} />
            </RevealItem>
            <RevealItem>
              <Stepper title="If you are an employee" steps={EMPLOYEE_STEPS} />
            </RevealItem>
          </RevealGroup>
        </div>
      </section>

      {/* ---------------------------------------------------------------- §7e */}
      {/*
       * "Put it on your phone", last on the page and on the plain surface rather than the
       * raised band above it — so it reads as the closing action, not a fifth feature.
       *
       * IT SAYS WHAT IT IS INSTEAD OF SHOWING STORE BADGES. There is no App Store or Play
       * listing to link to, and an Apple-shaped badge that leads to a web page would be a
       * lie told in the most recognisable visual language available. The sentence does the
       * work the badge would have done, honestly: no store, no download, works on all of
       * them.
       */}
      <section className="mx-auto max-w-6xl px-6 py-16">
        <Reveal soft>
          <div className="flex flex-col items-start gap-6 rounded-card border border-line bg-surface p-6 sm:p-8 md:flex-row md:items-center md:justify-between">
            <div className="max-w-xl">
              <h2 className="text-2xl font-semibold tracking-tight text-brand-ink">
                Put it on your phone
              </h2>
              <p className="mt-2 text-body leading-relaxed text-ink3">
                {env.NEXT_PUBLIC_APP_NAME} installs from this page onto an iPhone, iPad,
                Android phone, Windows PC or Mac — its own icon, full screen, opening even
                when there is no signal. No app store and nothing to download.
              </p>
            </div>
            {/*
             * THE BUTTON FIRST, the page second.
             *
             * On Android, Windows and a Mac running Chrome or Edge this installs in one
             * tap and /install is never needed. Everywhere else the button opens the steps
             * for that exact device, which is the same thing /install would have shown —
             * so the link below it is not a fallback. It is the SHAREABLE form: the URL an
             * owner sends to thirty people, none of whose devices they are holding.
             */}
            <div className="flex shrink-0 flex-col items-start gap-2">
              <InstallButton className="btn btn-primary btn-lg" />
              <Link
                href="/install"
                className="text-body text-ink3 underline underline-offset-2 hover:text-brand-ink"
              >
                Steps for every device
              </Link>
            </div>
          </div>
        </Reveal>
      </section>
    </>
  );
}

/**
 * §7 — the rotated device mock.
 *
 * Drawn in markup rather than shipped as a screenshot: an image of a phone would be a
 * network request before first paint, would go stale the first time the punch button
 * changed, and would be unreadable at 360px. This is the real PunchCard geometry at
 * rest, so it cannot drift from the product.
 *
 * `data-scroll-3d` hands the entry animation to the CSS scroll timeline. It is a
 * progressive enhancement: without `animation-timeline` support the declaration is
 * dropped and the mock simply sits at its final state, and `prefers-reduced-motion`
 * removes it entirely — nothing here is needed to read the page.
 */
function DeviceMock() {
  return (
    <div
      data-scroll-3d
      aria-hidden="true"
      className="mt-12 flex justify-center [perspective:1200px]"
    >
      <div className="w-[280px] max-w-full rotate-[-6deg] rounded-[28px] border border-line bg-surface p-3 shadow-lift">
        <div className="rounded-[20px] bg-canvas p-4">
          <p className="text-label uppercase tracking-[0.04em] text-ink3">Working since</p>
          <p className="tnum mt-1 text-display text-ink">09:14</p>
          <p className="mt-1 flex items-center gap-2 text-body text-ink2">
            <span className="h-2 w-2 rounded-pill bg-present-soft" />
            <span className="tnum">3h 34m</span> worked
          </p>
          {/* The 64px punch button, at its real height. */}
          <div className="mt-5 flex h-16 items-center justify-center rounded-ctl bg-checkout text-h1 font-semibold tracking-[0.02em] text-white">
            CHECK OUT
          </div>
          <p className="mt-3 flex items-center justify-between text-label text-ink3">
            <span>Head office</span>
            <span className="tnum text-present">38 m</span>
          </p>
        </div>
      </div>
    </div>
  );
}

function Stepper({ title, steps }: { title: string; steps: { title: string; body: string }[] }) {
  return (
    <div className="h-full rounded-card border border-line bg-surface p-6">
      <h3 className="text-base font-semibold text-brand-ink">{title}</h3>
      <ol className="mt-5 space-y-5">
        {steps.map((step, index) => (
          <li key={step.title} className="flex gap-4">
            <div className="flex flex-col items-center">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-pill border border-brand text-label font-semibold text-brand-ink">
                {index + 1}
              </span>
              {/* The connector is decorative and hidden from assistive tech; the
                  ordered list already conveys the sequence. */}
              {index < steps.length - 1 && (
                <span className="mt-1 w-px flex-1 bg-line" aria-hidden="true" />
              )}
            </div>
            <div className="pb-1">
              <p className="text-body font-medium text-ink">{step.title}</p>
              <p className="mt-1 text-body leading-relaxed text-ink3">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

import type { Metadata } from 'next';
import { env } from '../../../lib/env';
import { AndroidApp } from '../../../components/pwa/AndroidApp';
import { InstallGuide } from '../../../components/pwa/InstallGuide';

/**
 * "Get the app" — the page a link can point at.
 *
 * THE REASON IT IS A PAGE and not only a banner. An owner rolling this out to thirty
 * people needs something to send them: one URL, in a WhatsApp group, that works on every
 * phone in the company. A banner cannot be sent, and it only ever appears on browsers that
 * can be prompted — which excludes every iPhone in that group.
 *
 * It lives under (marketing) so it carries the site header and footer, and so it is
 * reachable while SIGNED OUT. Somebody who has just been told "download the app" has not
 * signed in yet.
 *
 * middleware.ts does not match this route, which is what keeps it reachable for a signed-in
 * owner too — /install is not a front door, and bouncing somebody to their console for
 * asking how to install the app would be exactly the wrong answer.
 */

export const metadata: Metadata = {
  title: `Get the app · ${env.NEXT_PUBLIC_APP_NAME}`,
  description: `Install ${env.NEXT_PUBLIC_APP_NAME} on an iPhone, iPad, Android phone, Windows PC or Mac. No app store needed.`,
};

/** One reason the installed copy is better than the tab, each true on every platform. */
const BENEFITS = [
  {
    title: 'Opens from the home screen',
    body: 'Its own icon, beside every other app. No typing an address, no hunting through tabs.',
  },
  {
    title: 'Full screen',
    body: 'No address bar and no browser toolbar, so the punch buttons sit where your thumb already is.',
  },
  {
    title: 'Starts faster, and starts offline',
    body: 'The app itself is stored on the device. With no signal it still opens and tells you so, instead of showing a browser error.',
  },
  {
    title: 'Nothing to update',
    body: 'No app store, no downloads, no permissions to review. New versions arrive on their own.',
  },
] as const;

export default function InstallPage() {
  return (
    <div className="mx-auto max-w-3xl px-6 pb-12 pt-[30px] sm:pb-16">
      <header>
        <p className="font-mono text-label uppercase tracking-[0.12em] text-ink3">Install</p>
        <h1 className="mt-2 font-display text-h1 font-bold uppercase tracking-wide text-brand-ink">
          Get {env.NEXT_PUBLIC_APP_NAME} on your device
        </h1>
        <p className="mt-3 max-w-2xl text-body text-ink2">
          {env.NEXT_PUBLIC_APP_NAME} installs straight from this page — on an iPhone, iPad,
          Android phone, Windows PC or Mac, with no app store account. Every device can
          install this website as an app, kept on the device.
        </p>
      </header>

      {/*
       * The interactive half is a CLIENT component and everything above it is not.
       *
       * Which instructions to show depends on the user agent, and reading that on the
       * server would mean this page could not be statically rendered or cached — for a
       * page whose heading, benefits and footer are identical for everybody. The split
       * keeps the shell static and hands only the part that genuinely varies to the client.
       */}
      {/*
       * The Android app (apps/mobile), when a build has been published: its download on an
       * Android phone, a QR code of this page on a computer. Before the first release it
       * renders nothing and the page is exactly the website's install guide.
       */}
      <AndroidApp />

      <InstallGuide />

      <section className="mt-14">
        <h2 className="font-display text-h2 font-bold uppercase tracking-wide text-brand-ink">
          Why install it
        </h2>
        <ul className="mt-5 grid gap-px overflow-hidden rounded-card border border-line/60 bg-line/60 sm:grid-cols-2">
          {BENEFITS.map((benefit) => (
            <li key={benefit.title} className="bg-surface p-5">
              <h3 className="text-body font-semibold text-brand-ink">{benefit.title}</h3>
              <p className="mt-1.5 text-body text-ink2">{benefit.body}</p>
            </li>
          ))}
        </ul>
      </section>

      {/*
       * The question every one of these rollouts actually gets asked, answered before
       * somebody has to ask it. Staff are being told by an employer to install something
       * that tracks where they are and photographs their face; "what does it get access to"
       * is a fair question and a vague answer is worse than none.
       */}
      <section className="mt-14">
        <h2 className="font-display text-h2 font-bold uppercase tracking-wide text-brand-ink">
          What it can and cannot do
        </h2>
        <dl className="mt-5 space-y-5 text-body">
          <div>
            <dt className="font-semibold text-ink">
              Installed from the steps above, it is the same app as the website
            </dt>
            <dd className="mt-1 text-ink2">
              Installing does not add code to your phone beyond what the website already runs.
              It gets no access it did not have in the browser.
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-ink">Camera and location are still asked for</dt>
            <dd className="mt-1 text-ink2">
              Both are requested the first time you check in, by the operating system, and both
              can be refused or revoked in your device settings at any time.
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-ink">Removing it is removing an icon</dt>
            <dd className="mt-1 text-ink2">
              Delete it the way you delete any app. Nothing is left behind on the device, and
              your attendance record is unaffected — it lives with your employer, not here.
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );
}

'use client';

import { useRef, useState } from 'react';
import { env } from '../../lib/env';
import { installSteps, type Platform } from '../../lib/pwa';
import { PROMPT_WAIT_MS } from './InstallButton';
import { StepList } from './StepList';
import { forgetInstalled, useInstall, waitForPrompt } from './useInstall';

/**
 * The interactive half of /install: the install button where one exists, the right steps
 * for the device in hand, and every other platform's steps a tap away.
 *
 * DETECTION CHOOSES A DEFAULT, IT DOES NOT DECIDE. Every platform is always reachable
 * through the tabs, because user-agent detection is a guess and the person who gets it
 * wrong is the person for whom nothing else on the page works. It is also a genuinely
 * common case here: an owner reads this on a laptop and then has to tell somebody what to
 * tap on their iPhone.
 */

const TABS: readonly { id: Platform; label: string }[] = [
  { id: 'ios', label: 'iPhone' },
  { id: 'ipados', label: 'iPad' },
  { id: 'android', label: 'Android' },
  { id: 'windows', label: 'Windows' },
  { id: 'macos', label: 'Mac' },
];

export function InstallGuide() {
  const { browser, standalone, canPrompt, installed, promptInstall } = useInstall();
  const [chosen, setChosen] = useState<Platform | null>(null);
  const [prompting, setPrompting] = useState(false);
  const [refused, setRefused] = useState(false);
  /** The steps panel, so the button can send an un-promptable browser straight to it. */
  const stepsRef = useRef<HTMLDivElement>(null);

  /*
   * WHAT IS SERVER-RENDERED HERE, AND WHAT IS NOT — the split matters twice over.
   *
   * This component used to return a blank reserved box until `browser` arrived, which meant
   * the install button on a page titled "Get the app" appeared a frame AFTER the page did.
   * The button is now outside that gate; only the tabs and the steps, which genuinely
   * cannot be chosen without a user agent, wait for it.
   *
   * The second reason is subtler and is a hydration trap. `canPrompt` is read straight from
   * the captured event, not from state, and `beforeinstallprompt` can fire BEFORE React
   * hydrates — so it may be false on the server and true on the client's very first render.
   * Anything rendering from it would mismatch. `browser`, `standalone` and `installed` are
   * all state that starts at its "nothing known" value, so they match by construction, and
   * gating the canPrompt-dependent copy behind `browser` keeps it out of hydrated markup.
   */
  const active: Platform | null = browser
    ? (chosen ?? (browser.platform === 'unknown' ? 'android' : browser.platform))
    : null;
  const showingOwnDevice = active === browser?.platform;

  /*
   * The steps for the SELECTED platform, which is not always this browser.
   *
   * Only the iOS wording depends on more than the platform — it changes when the browser
   * is not Safari — and that distinction is meaningless for a tab the person picked to read
   * about somebody else's phone. So the real browser flags are carried through for their
   * own device and neutral ones are used otherwise.
   */
  const steps =
    browser && active
      ? showingOwnDevice
        ? installSteps(browser)
        : installSteps({
            platform: active,
            isIosSafari: true,
            supportsInstallEvent: false,
          })
      : null;

  return (
    <div className="mt-10">
      {standalone || installed ? (
        /*
         * Already installed — and this page is still reachable, from the footer link and
         * from a shared URL. Saying so is the only honest thing to render: instructions for
         * installing an app you are already inside read as the app being broken.
         */
        <div className="flex items-start gap-3 rounded-card border border-present-soft/50 bg-present-soft/10 p-4">
          <span aria-hidden="true" className="mt-0.5 text-present">
            ✓
          </span>
          <p className="text-body text-ink">
            <strong className="font-semibold">
              {standalone
                ? `You are using the installed app.`
                : `${env.NEXT_PUBLIC_APP_NAME} is installed.`}
            </strong>{' '}
            {standalone
              ? 'Nothing else to do — this is it.'
              : 'Open it from your home screen, Start menu or Dock.'}
          </p>

          {/*
           * THE ESCAPE, for a record that has gone stale.
           *
           * "Installed" is remembered from an `appinstalled` event on a previous visit, and
           * no browser fires anything when an app is REMOVED. So somebody who uninstalled
           * would land here and be told they already have it, with no way forward — a dead
           * end on the one page whose whole job is to get the app onto their device.
           *
           * Not offered in standalone: there the claim is not a memory, it is the window
           * this page is rendering inside, and it cannot be wrong.
           */}
          {!standalone && (
            <button
              type="button"
              onClick={forgetInstalled}
              className="shrink-0 self-center text-label text-ink3 underline underline-offset-2 hover:text-brand-ink"
            >
              Not installed?
            </button>
          )}
        </div>
      ) : (
        <>
          {/*
           * THE BUTTON IS ALWAYS HERE, whatever the browser.
           *
           * It used to be rendered only when `beforeinstallprompt` had fired, which meant
           * it was absent on every iPhone, every Firefox and desktop Safari — on a page
           * titled "Get the app", reached by people who were told to press the install
           * button. Being told to press a button that is not on your screen is worse than
           * any wording underneath it.
           *
           * It is not rendered-and-disabled either: a greyed-out control says the feature
           * exists and your device is the problem, when the truth is that the steps below
           * work perfectly. It is live, and where there is nothing to prompt with it opens
           * those steps in a sheet. Every visitor gets one button that does something.
           */}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={prompting}
              onClick={() => {
                setPrompting(true);
                void (async () => {
                  try {
                    /*
                     * The same wait as the shared button: Chrome fires
                     * `beforeinstallprompt` a moment after load, and a click that lands
                     * first must not be answered with instructions for an install that is
                     * about to become available. See PROMPT_WAIT_MS in InstallButton.
                     */
                    if (!canPrompt && !(await waitForPrompt(PROMPT_WAIT_MS))) {
                      /*
                       * Still nothing, and the full steps are ALREADY ON THIS PAGE a few
                       * hundred pixels down. A sheet over them would cover the answer with
                       * a copy of itself, so this scrolls to them and moves focus there —
                       * the panel is tabIndex={-1} for exactly this.
                       */
                      stepsRef.current?.scrollIntoView({
                        behavior: 'smooth',
                        block: 'center',
                      });
                      stepsRef.current?.focus({ preventScroll: true });
                      return;
                    }

                    setRefused((await promptInstall()) === 'dismissed');
                  } finally {
                    setPrompting(false);
                  }
                })();
              }}
              className="btn btn-primary btn-lg"
            >
              <svg
                viewBox="0 0 20 20"
                className="h-4 w-4 shrink-0"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.7}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M10 3v9m0 0 3.5-3.5M10 12 6.5 8.5M3.5 13.5v2A1.5 1.5 0 0 0 5 17h10a1.5 1.5 0 0 0 1.5-1.5v-2" />
              </svg>
              {prompting ? 'Installing…' : `Install ${env.NEXT_PUBLIC_APP_NAME}`}
            </button>
            {/*
             * The promise beside the button is HONEST PER BROWSER. Telling an iPhone user
             * "one tap" and then handing them a three-step share-sheet dance is the small
             * lie that makes people stop believing the rest of the page.
             *
             * Held back until `browser` lands, because it is the one thing here derived
             * from `canPrompt` — see the hydration note at the top. It appears beside a
             * button that is already on screen, in a wrapping row, so nothing moves under
             * anybody's thumb when it does.
             */}
            {browser && (
              <p className="text-body text-ink3">
                {canPrompt
                  ? 'One tap. No app store account needed.'
                  : 'Takes three taps on this browser — we will show you where.'}
              </p>
            )}
          </div>

          {refused && (
            <p className="mt-3 text-body text-ink2">
              Install cancelled. You can start it again with the button above, or follow the
              steps below.
            </p>
          )}
        </>
      )}

      {/*
       * Tabs and steps, once the device is known.
       *
       * The placeholder is a RESERVED BOX of about the right height, not nothing: the
       * benefits and privacy sections sit directly below on the page, and letting them
       * render high and then be shoved down a frame later moves them under a thumb already
       * on its way to tap something.
       */}
      {!browser || !steps || !active ? (
        <div className="mt-8 min-h-[22rem]" aria-hidden="true" />
      ) : (
        /*
         * A real tablist. A <select> would hide four of the five platforms behind a tap, and
         * this list is short enough to show whole — the point of the page is that an owner can
         * read somebody else's instructions aloud without hunting for them.
         */
        <div className="mt-8" role="tablist" aria-label="Choose your device">
          <div className="flex flex-wrap gap-2">
            {TABS.map((tab) => {
              const selected = tab.id === active;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  id={`install-tab-${tab.id}`}
                  aria-selected={selected}
                  aria-controls="install-steps"
                  onClick={() => setChosen(tab.id)}
                  className={`btn btn-sm ${selected ? 'btn-primary' : 'btn-secondary'}`}
                >
                  {tab.label}
                  {/*
                   * Which one is theirs, marked. With five tabs and one preselected there is
                   * otherwise nothing to say whether the app worked out the device or simply
                   * defaulted — and "is this the right list for MY phone" is the question the
                   * whole page turns on.
                   */}
                  {tab.id === browser.platform && (
                    <span className="text-[10px] font-normal opacity-80"> · yours</span>
                  )}
                </button>
              );
            })}
          </div>

          <div
            ref={stepsRef}
            id="install-steps"
            role="tabpanel"
            aria-labelledby={`install-tab-${active}`}
            /*
             * Focusable so the install button can move focus here on a browser it cannot
             * prompt. Scrolling alone moves the SIGHTED reader's eye and leaves a keyboard or
             * screen-reader user exactly where they were, being told nothing happened.
             */
            tabIndex={-1}
            className="mt-5 rounded-card border border-line bg-surface p-5 outline-none sm:p-6"
          >
            <h2 className="mb-4 font-display text-h2 font-bold uppercase tracking-wide text-brand-ink">
              {steps.title}
            </h2>

            <StepList steps={steps} />

            {!showingOwnDevice && (
              <p className="mt-5 border-t border-line pt-4 text-label text-ink3">
                These are the steps for a {TABS.find((tab) => tab.id === active)?.label}. You
                are reading this on{' '}
                {TABS.find((tab) => tab.id === browser.platform)?.label ?? 'another device'} —
                switch back above for your own.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

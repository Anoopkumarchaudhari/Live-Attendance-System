'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { env } from '../../lib/env';
import { installSteps } from '../../lib/pwa';
import { Drawer } from '../ui/Drawer';
import { StepList } from './StepList';
import { useInstall, waitForPrompt } from './useInstall';

/**
 * How long a click waits for `beforeinstallprompt` before deciding it is not coming.
 *
 * Long enough to cover a cold start, where Chrome fires it a few hundred milliseconds after
 * load; short enough that it reads as the button working rather than as the page hanging.
 * Past this the reason is structural — not Chromium, or already installed — and waiting
 * longer changes nothing.
 */
export const PROMPT_WAIT_MS = 1200;

/**
 * "Install app" — one button, on every browser, that always does something.
 *
 * THE PROBLEM IT EXISTS TO SOLVE. There is exactly one install API on the web,
 * `beforeinstallprompt`, and it is Chromium-only. The naive version of this button is
 * therefore rendered only when that event has fired — which means it is INVISIBLE on every
 * iPhone, every Firefox and desktop Safari. To the person holding one of those devices,
 * "click the install button" is an instruction about a button that is not on their screen.
 *
 * The naive alternative is worse: render it always and let it silently no-op where there is
 * nothing to prompt with. A button that does nothing when pressed reads as a broken app.
 *
 * So it is always visible and the CLICK BRANCHES:
 *
 *   Chromium (Android, Windows, Mac)   Opens the browser's real install dialog. One tap,
 *                                      done, the icon appears.
 *   iPhone, iPad, Firefox, Safari      Opens a sheet with the exact steps for that device,
 *                                      because that is genuinely the only route in.
 *
 * Both are one click and both end with the app installed. The second needs a person to
 * follow three steps, and no amount of code can change that — Apple has not shipped an API
 * for it.
 */

export function InstallButton({
  /**
   * The button's own classes, so each placement picks its own variant and size. Passed in
   * rather than offered as a `variant` prop: `.btn` composition is the project's existing
   * vocabulary and re-describing it here would be a second system to keep in step.
   */
  className = 'btn btn-primary',
  label,
  /**
   * What happens where the browser cannot be prompted.
   *
   *   'sheet'     Opens the steps in a Drawer. The default, and right almost everywhere.
   *   'navigate'  Goes to /install instead.
   *
   * The escape hatch exists for ONE real case: the console's More sheet. That is already a
   * Drawer, and opening a second one inside it would nest two focus traps and two
   * body-scroll locks — the inner sheet's cleanup restores `overflow` to whatever the outer
   * one had set, which is `hidden`, leaving the page unscrollable after both close.
   */
  fallback = 'sheet',
  /**
   * Classes for a wrapper around the button, rendered ONLY when the button itself renders.
   *
   * It exists because this component's most important behaviour is disappearing: once the
   * app is installed it returns null. A caller that supplies its own surrounding chrome —
   * the console's More sheet wraps it in a bordered block — would otherwise be left with an
   * empty div and a stray horizontal rule floating in a menu, on every device where the
   * offer has already been taken. Which is to say: on exactly the devices that took it.
   */
  wrapperClassName,
}: {
  className?: string;
  label?: string;
  fallback?: 'sheet' | 'navigate';
  wrapperClassName?: string;
} = {}) {
  const router = useRouter();
  const { browser, standalone, installed, canPrompt, promptInstall } = useInstall();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [prompting, setPrompting] = useState(false);

  /*
   * IT RENDERS ON THE SERVER, and hides afterwards only for the few who do not need it.
   *
   * The obvious guard here is `if (!browser) return null` — wait for the user agent, then
   * draw. It is also wrong: `browser` is null during the server render AND the first client
   * frame, so the button would pop into existence a moment after load FOR EVERYONE, pushing
   * the hero's other two buttons sideways and, on a narrow phone, the paragraph below them
   * down. That is a layout shift charged to every visitor.
   *
   * `standalone` and `installed` both start false, on the server and on the client's first
   * render alike, so the markup matches and hydration is clean. The effect then corrects
   * them and the button disappears — but only for somebody already inside the installed
   * app, for whom nothing below the fold was going to move anyway.
   *
   * The cost is that `browser` may still be null at CLICK time, if somebody is fast. The
   * handler below covers that rather than the render doing it.
   */
  if (standalone || installed) return null;

  const text = label ?? `Install ${env.NEXT_PUBLIC_APP_NAME}`;

  function showSteps() {
    /*
     * A click landing before the mount effect has run leaves no detected browser to pick
     * instructions for. Rare — it needs a tap inside the first frame — but the sheet cannot
     * be rendered without knowing the platform, and a dead click is the one outcome this
     * component must never produce. /install detects on arrival and shows the same steps.
     */
    if (!browser || fallback === 'navigate') router.push('/install');
    else setSheetOpen(true);
  }

  async function handleClick() {
    setPrompting(true);
    try {
      /*
       * WAIT FOR THE PROMPT BEFORE GIVING UP ON IT.
       *
       * `beforeinstallprompt` does not arrive synchronously with the page: Chrome fires it
       * once it has fetched the manifest and confirmed a service worker is in control,
       * which on a cold start can easily land after somebody has clicked the button they
       * came here to click. Reading `canPrompt` at that instant and dropping straight to
       * manual instructions was giving people a page of steps for an install that became
       * available half a second later.
       *
       * The wait is capped low. If it has not arrived by then the reason is structural —
       * this is not Chromium, or the app is already installed — and neither improves by
       * waiting longer.
       */
      if (!canPrompt && !(await waitForPrompt(PROMPT_WAIT_MS))) {
        showSteps();
        return;
      }

      const outcome = await promptInstall();
      /*
       * 'unavailable' means the captured event went stale between the check and the call —
       * another button on the page consumed it, or the browser withdrew it.
       */
      if (outcome === 'unavailable') showSteps();
    } finally {
      setPrompting(false);
    }
  }

  /*
   * A PLAIN ELEMENT, not a <Wrapper> component defined up here.
   *
   * A component declared inside a render gets a NEW FUNCTION IDENTITY on every render, and
   * React compares types by identity — so it would unmount and remount this whole subtree
   * each time. That is not theoretical here: pressing the button calls setPrompting, which
   * re-renders, which would destroy and rebuild the button under the finger that pressed it
   * (losing focus) and tear down an open Drawer mid-interaction, running its cleanup and
   * restoring focus to nowhere.
   */
  const content = (
    <>
      <button type="button" onClick={handleClick} disabled={prompting} className={className}>
        {/*
         * A download arrow into a tray. Decorative — the label carries the meaning — but it
         * is what makes the control readable as "get this" at a glance in a row of
         * text-only buttons, which is the whole job of a button somebody has been told to
         * look for over the phone.
         */}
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
        {prompting ? 'Installing…' : text}
      </button>

      {/*
       * The fallback sheet. Rendered only while open — Drawer returns null when closed, so
       * an unopened one costs nothing, but keeping it out of the tree entirely also keeps
       * its focus-trap effect from running on every page that hosts a button.
       */}
      {/* `browser` is guaranteed here: handleClick only opens the sheet once it is set. */}
      {sheetOpen && browser && (
        <Drawer
          open
          onClose={() => setSheetOpen(false)}
          title={`Install ${env.NEXT_PUBLIC_APP_NAME}`}
        >
          <p className="mb-4 text-body text-ink2">
            {/*
             * WHY THERE WAS NO ONE-TAP INSTALL — and there are THREE different answers,
             * not two. Somebody who just pressed a button expecting a dialog is owed an
             * explanation before a list of steps, or the steps read as the app having
             * failed and offering a workaround.
             *
             * The third case is the one worth splitting out. On Chrome and Edge the
             * install dialog is real and this button normally opens it; `canPrompt` is
             * false only because the browser has not offered `beforeinstallprompt` YET —
             * it withholds it until a bit of engagement with the site, and withholds it
             * entirely once the app is already installed. Telling a Chrome user "this
             * browser does not offer a one-tap install" is simply false, and it is false
             * in a way they can disprove by glancing at their own address bar.
             */}
            {browser.isIosSafari
              ? 'On iPhone and iPad, apps are added to the Home Screen from the Share menu — there is no one-tap install. It takes three taps:'
              : browser.supportsInstallEvent
                ? 'Your browser did not offer its install dialog. The usual reason is that the app is already installed — check your Start menu, Dock or app list first. If it is not there, you can install it directly:'
                : 'This browser does not offer a one-tap install. Here is how to add the app from its own menu:'}
          </p>
          <StepList steps={installSteps(browser)} />
        </Drawer>
      )}
    </>
  );

  return wrapperClassName ? <div className={wrapperClassName}>{content}</div> : content;
}

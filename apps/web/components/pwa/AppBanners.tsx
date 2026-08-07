'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { env } from '../../lib/env';
import { InstallButton } from './InstallButton';
import { useInstall } from './useInstall';
import { useServiceWorker } from './useServiceWorker';

/**
 * The app-level notice bar — the ONE slot at the bottom of the screen that is not part of
 * any page.
 *
 * Two notices share it: "a new version is ready" and "you can install this". They are in
 * one component rather than two because there is one slot, and two independently-positioned
 * fixed bars would stack on top of each other on the day both are true. Update wins: it is
 * rarer, it is time-sensitive, and being asked to install an app that is about to reload
 * itself is nonsense.
 *
 * Mounted from the root layout, so it is present on the marketing pages AND inside both
 * consoles. The console is where it matters most — that is where somebody is standing with
 * the phone in their hand every morning, which is precisely the person who should be
 * running the installed copy.
 */

/**
 * How long after load the install offer waits.
 *
 * The /employee/live screen exists to be tapped the moment it opens, and its punch buttons
 * are at the bottom of the screen — exactly where this bar appears. Sliding a banner under
 * somebody's thumb as they reach for "Check in" would cause mis-taps on the one action the
 * product is for. Four seconds is past that first reach.
 *
 * The UPDATE bar does not wait: it is not competing with a first tap, it is telling
 * somebody why the app is about to reload.
 */
const INSTALL_DELAY_MS = 4000;

export function AppBanners() {
  const pathname = usePathname();
  const { updateReady, applyUpdate } = useServiceWorker();
  const { browser, standalone, canPrompt, installed, dismissed, dismiss } = useInstall();

  const [settled, setSettled] = useState(false);
  const [updateDeferred, setUpdateDeferred] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), INSTALL_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  if (updateReady && !updateDeferred) {
    return (
      <Bar>
        <div className="min-w-0 flex-1">
          <p className="text-body font-medium text-ink">A new version is ready</p>
          <p className="mt-0.5 text-label text-ink2">
            Updating reloads this screen. Anything unsaved on it will be lost.
          </p>
        </div>
        {/*
         * "Later" is a SESSION dismissal held in component state, not a stored one. The
         * update is still waiting and the offer returns on the next load — refusing an
         * update should postpone it, not opt out of it. Somebody mid-form gets to finish.
         */}
        <button
          type="button"
          onClick={() => setUpdateDeferred(true)}
          className="btn btn-ghost btn-sm"
        >
          Later
        </button>
        <button type="button" onClick={applyUpdate} className="btn btn-primary btn-sm">
          Update now
        </button>
      </Bar>
    );
  }

  /*
   * Everything that means "do not offer the install", in the order it costs nothing to
   * check. `browser === null` covers the server render and the first client frame — see
   * the hydration note in useInstall.
   */
  if (!settled || !browser || standalone || installed || dismissed) return null;
  // Somebody already reading the install page does not need a banner about installing.
  if (pathname === '/install') return null;

  /*
   * WHO GETS INTERRUPTED, and it is not everybody.
   *
   * The BUTTON now works on every browser — where there is nothing to prompt with it opens
   * the steps for that device. This banner is a different question: not "can we help", but
   * "is it worth appearing unasked over what somebody is doing".
   *
   * Chromium has offered a real one-tap install, and iOS Safari is the one place where the
   * app cannot be installed without instructions AND those instructions are the only route
   * — on the platform that is half the phones here. Both earn the interruption.
   *
   * Firefox and desktop Safari do not. Firefox cannot install a web app at all, and
   * Safari's "Add to Dock" is a menu item somebody on a laptop is not looking for
   * mid-task. They still have the header button, the landing page and the footer link,
   * where going is their choice rather than an interruption.
   */
  if (!canPrompt && !browser.isIosSafari) return null;

  return (
    <Bar>
      <img
        src="/icons/icon-192.png"
        alt=""
        width={36}
        height={36}
        className="h-9 w-9 shrink-0"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-body font-medium text-ink">
          Install {env.NEXT_PUBLIC_APP_NAME}
        </p>
        <p className="mt-0.5 text-label text-ink2">
          Opens from your home screen, full screen, no browser bar.
        </p>
      </div>

      <button
        type="button"
        onClick={dismiss}
        aria-label="Not now"
        className="btn btn-ghost btn-sm btn-icon shrink-0"
      >
        <span aria-hidden="true">✕</span>
      </button>

      {/*
       * THE SAME BUTTON AS EVERYWHERE ELSE, not a second implementation of it.
       *
       * This slot used to branch by hand — a real button for Chromium, a link to /install
       * for iOS — which is exactly how two copies of one behaviour drift apart. The shared
       * component already branches on the same condition and does the better thing on iOS:
       * the steps open in a sheet over the page instead of navigating away from whatever
       * the person was doing when the banner appeared.
       */}
      <InstallButton label="Install" className="btn btn-primary btn-sm shrink-0" />

      {/*
       * The banner does NOT dismiss itself when the install completes — it does not have
       * to. `appinstalled` clears the shared state and the whole bar unmounts, on this tab
       * and on any other one open, however the install was started.
       */}
    </Bar>
  );
}

/**
 * The bar itself.
 *
 * FIXED, AND CLEAR OF BOTH BOTTOM FURNITURE. The console's mobile tab bar is 56px plus the
 * home indicator, and a notice sitting on top of the punch tab would be worse than no
 * notice. The offset clears both; on desktop, where there is no tab bar, it drops to a
 * normal margin.
 *
 * `print:hidden` for the same reason the console chrome is: this must not appear on a
 * printed payslip.
 */
function Bar({ children }: { children: React.ReactNode }) {
  return (
    <div
      // Above the tab bar's z-30 — a notice that renders behind the thing it is trying to
      // avoid is worse than one that overlaps it.
      className="fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+72px)] z-40 px-4 print:hidden lg:bottom-6"
      // role=status rather than an alert: it is worth announcing, but it must not steal
      // focus from whatever the person is doing.
      role="status"
    >
      <div className="mx-auto flex max-w-xl items-center gap-3 rounded-card border border-line bg-surface p-3 shadow-lg">
        {children}
      </div>
    </div>
  );
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  DISMISSED_KEY,
  detectBrowser,
  installSteps,
  isDismissalActive,
  isStandalone,
  type BeforeInstallPromptEvent,
  type Browser,
  type InstallSteps,
} from '../../lib/pwa';

/**
 * The install state of this browser, as one hook.
 *
 * THE PROBLEM IT SOLVES. `beforeinstallprompt` fires ONCE, early — often before React has
 * hydrated, and always before any component that wants it has mounted. A component that
 * only starts listening in its own `useEffect` misses it on a fast connection and shows no
 * install button on a browser that would happily have installed the app. There is no way
 * to ask the browser for the event again.
 *
 * So the listener is attached at MODULE SCOPE, on first import, and the event is held.
 * Anything that mounts later is handed the captured event rather than waiting for a second
 * one that will never come.
 */

let captured: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    /*
     * Chrome's default action is its own mini-infobar at the bottom of the screen, and
     * preventing it is what transfers the decision to this app: without it the browser
     * shows one banner, this app shows another, and the user gets two competing prompts
     * for the same thing.
     */
    event.preventDefault();
    captured = event as BeforeInstallPromptEvent;
    notify();
  });

  /*
   * Fired after an install completes by ANY route — this app's button, the address-bar
   * icon, or the browser's own menu. It is the only signal for the last two, and without
   * it somebody who installed from the menu keeps being offered the banner in the tab they
   * still have open.
   */
  window.addEventListener('appinstalled', () => {
    installed = true;
    captured = null;
    /*
     * REMEMBERED ACROSS SESSIONS, and this is what stops the worst version of this feature:
     * offering to install an app that is already installed.
     *
     * Once a browser has installed a web app it stops firing `beforeinstallprompt` for it
     * — permanently, not for a while. Without a record of the install, every later visit
     * sees "no event" and cannot tell that apart from "not installable yet", so the button
     * falls through to a page of manual instructions aimed at somebody who already has the
     * app on their Start menu. That is the single most annoying thing this could do.
     */
    rememberInstalled();
    notify();
  });
}

/** Where the install is recorded. See the note in the `appinstalled` listener. */
const INSTALLED_KEY = 'la.pwa.installed-at';

function rememberInstalled() {
  try {
    window.localStorage.setItem(INSTALLED_KEY, String(Date.now()));
  } catch {
    // Private mode. The in-memory flag still holds for this page view.
  }
}

/**
 * Undoes that record, for somebody who has UNINSTALLED the app.
 *
 * There is no `appuninstalled` event on any browser, so a remembered install would
 * otherwise be permanent and the person who removed the app could never be offered it
 * again. /install exposes this behind "Not installed?" — deliberately a manual escape,
 * because the alternative is guessing, and guessing wrong in the other direction is the
 * nagging this whole mechanism exists to prevent.
 */
export function forgetInstalled(): void {
  installed = false;
  try {
    window.localStorage.removeItem(INSTALLED_KEY);
  } catch {
    // Nothing stored to remove.
  }
  notify();
}

/**
 * Waits for `beforeinstallprompt`, up to a deadline.
 *
 * Chrome does not fire it synchronously on load — it waits for the manifest and the service
 * worker to be checked, which on a cold start can land after somebody has already clicked.
 * Without this, a click a moment too early gives up and shows manual instructions for an
 * install that was about to become available on its own.
 *
 * Resolves true if an event is in hand, false if the deadline passed.
 */
export function waitForPrompt(timeoutMs: number): Promise<boolean> {
  if (captured) return Promise.resolve(true);

  return new Promise((resolve) => {
    const finish = (result: boolean) => {
      clearTimeout(timer);
      listeners.delete(listener);
      resolve(result);
    };
    // Reuses the same subscriber set the hook re-renders from — the capture already
    // notifies, so there is no second listener on the window to leak.
    const listener = () => {
      if (captured) finish(true);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);

    listeners.add(listener);
  });
}

export interface InstallState {
  /** Null until after mount — see the note on hydration below. */
  browser: Browser | null;
  steps: InstallSteps | null;
  /** True when this page IS the installed app. Everything install-related hides. */
  standalone: boolean;
  /** True when a one-tap install is available right now. */
  canPrompt: boolean;
  /** True once installed in this session, by any route. */
  installed: boolean;
  /** True when the banner has been dismissed recently enough to stay hidden. */
  dismissed: boolean;
  /**
   * Triggers the browser's install dialog. Resolves to what the person chose, or
   * 'unavailable' when there was no captured event to prompt with.
   */
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  dismiss: () => void;
}

export function useInstall(): InstallState {
  /*
   * EVERY FIELD STARTS AT ITS "NOTHING TO SHOW" VALUE, and that is a hydration
   * requirement, not caution.
   *
   * The server has no user agent to detect from, no display-mode to match and no
   * localStorage to read. Rendering an install banner on the server and then discovering
   * on the client that the app is already installed is a hydration mismatch — React
   * responds by throwing away the server markup for the whole subtree. Starting empty and
   * filling in after mount means the banner fades in a frame late, which nobody notices.
   */
  const [browser, setBrowser] = useState<Browser | null>(null);
  const [standalone, setStandalone] = useState(false);
  const [dismissed, setDismissed] = useState(true);
  const [, forceRender] = useState(0);

  useEffect(() => {
    setBrowser(detectBrowser(navigator.userAgent, navigator.maxTouchPoints));
    setStandalone(isStandalone());

    try {
      setDismissed(isDismissalActive(window.localStorage.getItem(DISMISSED_KEY), Date.now()));
    } catch {
      // Safari in private mode throws on localStorage. A browser that cannot remember a
      // dismissal should still show the banner rather than crash the page.
      setDismissed(false);
    }

    // Re-render when the module-scope event arrives or an install completes.
    const listener = () => forceRender((n) => n + 1);
    listeners.add(listener);

    /*
     * WAS IT INSTALLED ON A PREVIOUS VISIT? Two signals, both read here rather than during
     * render so the server's markup and the client's first pass still agree.
     *
     * The stored stamp is the reliable one: it is written whenever `appinstalled` fires,
     * which covers this app's own button, the address-bar icon and the browser's own menu.
     */
    try {
      if (window.localStorage.getItem(INSTALLED_KEY)) {
        installed = true;
        forceRender((n) => n + 1);
      }
    } catch {
      // Private mode. The offer stays up, which is the harmless direction to be wrong in.
    }

    /*
     * The second signal, and it is BEST-EFFORT. `getInstalledRelatedApps` is Chromium-only
     * and returns this app only because the manifest lists itself under
     * `related_applications` — see app/manifest.ts. Where it works it is authoritative and
     * survives cleared site data, which the stamp above does not.
     *
     * It can only ever turn the flag ON. An empty result is not evidence of anything: it is
     * also what Firefox, Safari and a mismatched manifest URL return.
     */
    const withRelated = navigator as Navigator & {
      getInstalledRelatedApps?: () => Promise<{ platform?: string }[]>;
    };
    void withRelated
      .getInstalledRelatedApps?.()
      .then((apps) => {
        if (apps.some((app) => app.platform === 'webapp')) {
          installed = true;
          forceRender((n) => n + 1);
        }
      })
      .catch(() => {});

    /*
     * Installing from the address bar does not reload the page, and on desktop the same
     * tab is often what becomes the app window. Watching display-mode means the banner
     * disappears the moment that happens instead of on the next navigation.
     */
    const media = window.matchMedia('(display-mode: standalone)');
    const onDisplayChange = () => setStandalone(isStandalone());
    media.addEventListener('change', onDisplayChange);

    return () => {
      listeners.delete(listener);
      media.removeEventListener('change', onDisplayChange);
    };
  }, []);

  const promptInstall = useCallback(async () => {
    if (!captured) return 'unavailable' as const;

    const event = captured;
    /*
     * Dropped BEFORE awaiting the choice. The event is single-use — calling prompt() twice
     * on one event throws — and the await below is long enough for an impatient second tap
     * to land. Clearing first makes that second tap a no-op instead of an exception.
     */
    captured = null;
    notify();

    await event.prompt();
    const { outcome } = await event.userChoice;
    return outcome;
  }, []);

  const dismiss = useCallback(() => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISSED_KEY, String(Date.now()));
    } catch {
      // Nothing to do: the banner is hidden for this page view either way.
    }
  }, []);

  return {
    browser,
    steps: browser ? installSteps(browser) : null,
    standalone,
    canPrompt: captured !== null,
    installed,
    dismissed,
    promptInstall,
    dismiss,
  };
}

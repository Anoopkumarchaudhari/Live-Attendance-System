/**
 * Working out how — and whether — this browser can install the app.
 *
 * PURE FUNCTIONS ONLY. Everything here takes the user agent and touch-point count as
 * arguments rather than reading `navigator`, so the whole matrix is unit-testable
 * (tests/pwa.test.ts) instead of being verifiable only by picking up five devices. The
 * React side that actually reads the browser is components/pwa/useInstall.ts.
 *
 * WHY ANY OF THIS IS NEEDED. The web platform has exactly one install API,
 * `beforeinstallprompt`, and it is Chromium-only. On iOS — which is not optional for this
 * product, because half the staff punching in are on iPhones — there is no event, no API,
 * and no way to trigger the install from JavaScript. The only route is the user tapping
 * Share and then "Add to Home Screen", and the only thing an app can do is TELL THEM SO,
 * accurately, for the browser they are actually holding.
 *
 * "Accurately" is the hard part: the instruction differs between iPhone and iPad, and on
 * iOS a third-party browser cannot install at all no matter what the user does.
 */

/**
 * `beforeinstallprompt`, which is not in lib.dom.
 *
 * It is a Chromium extension to the spec — it exists in Chrome, Edge, Samsung Internet
 * and Opera, and nowhere else — so TypeScript has no built-in type for it.
 */
export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

export type Platform = 'ios' | 'ipados' | 'android' | 'windows' | 'macos' | 'unknown';

export interface Browser {
  platform: Platform;
  /**
   * Safari on iOS or iPadOS. The distinction is load-bearing rather than pedantic: Chrome
   * and Firefox on iOS are Safari's engine in a different wrapper, and Apple does not let
   * them add anything to the home screen. Somebody following iPhone instructions in Chrome
   * finds no "Add to Home Screen" in the share sheet and concludes the app is broken.
   */
  isIosSafari: boolean;
  /** Chromium-family, so `beforeinstallprompt` is expected to fire eventually. */
  supportsInstallEvent: boolean;
}

/**
 * iPadOS 13 AND LATER LIE.
 *
 * Safari on an iPad reports a desktop Macintosh user agent — deliberately, to stop sites
 * serving it a phone layout. There is no iPad string anywhere in it. The one signal that
 * survives is the touch-point count: a real Mac reports 0 (or 1 with some trackpads), an
 * iPad reports 5. Without this check every iPad is treated as a Mac and shown Chrome's
 * install-button instructions for a browser that has no install button.
 */
const IPAD_TOUCH_POINTS = 2;

export function detectBrowser(userAgent: string, maxTouchPoints = 0): Browser {
  const ua = userAgent;

  const isIphone = /iPhone|iPod/.test(ua);
  const isIpadByName = /iPad/.test(ua);
  const isMacLike = /Macintosh|Mac OS X/.test(ua);
  const isIpadByTouch = isMacLike && maxTouchPoints >= IPAD_TOUCH_POINTS;
  const isIpad = isIpadByName || isIpadByTouch;
  const isIos = isIphone || isIpad;

  /*
   * The in-app browsers, which is where a lot of first visits actually happen — a link
   * shared to staff over WhatsApp opens in WhatsApp's own webview, and a webview cannot
   * install anything on any platform. Detected so the instructions can say "open this in
   * Safari/Chrome first" instead of describing a button that is not there.
   */
  const isIosThirdParty = /CriOS|FxiOS|EdgiOS|OPiOS|Instagram|FBAN|FBAV|Line\//.test(ua);
  const isIosSafari = isIos && !isIosThirdParty;

  let platform: Platform;
  if (isIphone) platform = 'ios';
  else if (isIpad) platform = 'ipados';
  else if (/Android/.test(ua)) platform = 'android';
  else if (/Windows NT/.test(ua)) platform = 'windows';
  else if (isMacLike) platform = 'macos';
  else platform = 'unknown';

  /*
   * Chromium-family, and NOT on iOS — where CriOS and EdgiOS are Chrome and Edge in NAME
   * only, wrapping WebKit, with no install event between them.
   *
   * Opera and Samsung Internet are listed because both are Chromium and both fire the
   * event; Firefox and desktop Safari are absent because neither does. This is a HINT
   * used to choose wording, never a gate: the button appears when the event actually
   * fires, so being wrong here costs a sentence, not the feature.
   */
  const supportsInstallEvent = !isIos && /Chrome|Chromium|Edg\/|SamsungBrowser|OPR\//.test(ua);

  return { platform, isIosSafari, supportsInstallEvent };
}

/**
 * Is this page ALREADY the installed app?
 *
 * Four checks, because the platforms disagree on all of them:
 *
 *   display-mode: standalone         Chromium, and Safari from iOS 16.4.
 *   navigator.standalone             The only signal on older iOS. Non-standard, iOS-only.
 *   window-controls-overlay          A desktop installed window whose title bar the app
 *                                    has taken over — still installed.
 *   minimal-ui                       A display_override fallback; still not a browser tab.
 *
 * Getting this wrong in the FALSE direction is the visible bug: an installed app that
 * keeps nagging its user to install the app they are already inside.
 */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;

  const modes = ['standalone', 'window-controls-overlay', 'minimal-ui'];
  if (modes.some((mode) => window.matchMedia(`(display-mode: ${mode})`).matches)) return true;

  // iOS < 16.4 supports neither display-mode nor a typed property for this.
  return (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export interface InstallSteps {
  /** The heading — what this platform calls the thing being done. */
  title: string;
  /** Ordered, and written to be followed while holding the device. */
  steps: string[];
  /**
   * Set when the browser in hand CANNOT install, whatever the person does. The UI leads
   * with this instead of the steps, because steps that cannot work are worse than none.
   */
  blocker?: string;
}

/**
 * The wording for each platform, in the second person, naming the actual control.
 *
 * These are prose rather than a link to a support article on purpose: the person reading
 * them is standing at a factory gate at 9am with one bar of signal, and a support article
 * is another page that has to load.
 */
export function installSteps(browser: Browser): InstallSteps {
  switch (browser.platform) {
    case 'ios':
    case 'ipados': {
      const isPad = browser.platform === 'ipados';
      /*
       * The share control moved. On iPhone it is in the bar at the BOTTOM of Safari; on
       * iPad, and on an iPhone in landscape, it is at the top. Saying "the Share button"
       * without saying where sends people hunting through the wrong end of the screen.
       */
      const where = isPad
        ? 'in the toolbar at the top'
        : 'in the bar at the bottom of the screen';

      if (!browser.isIosSafari) {
        return {
          title: 'Open this page in Safari first',
          blocker:
            'On iPhone and iPad, only Safari can add an app to the Home Screen — Chrome, ' +
            'Firefox and in-app browsers such as WhatsApp cannot. Copy this page’s link and ' +
            'open it in Safari.',
          steps: [
            'Tap the address bar and copy the link.',
            'Open Safari, paste the link and press Go.',
            'Follow the “Add to Home Screen” steps shown there.',
          ],
        };
      }

      return {
        title: 'Add to your Home Screen',
        steps: [
          `Tap the Share button — the square with an arrow pointing up — ${where}.`,
          'Scroll down the list and tap “Add to Home Screen”.',
          'Tap “Add” at the top right. The app appears on your Home Screen.',
        ],
      };
    }

    case 'android':
      return {
        title: 'Install on Android',
        steps: [
          'Open the browser menu — the three dots at the top right.',
          'Tap “Install app”, or “Add to Home screen”.',
          'Confirm. The app appears in your app drawer like any other.',
        ],
      };

    case 'windows':
      return {
        title: 'Install on Windows',
        steps: [
          'Look for the install icon — a monitor with a downward arrow — at the ' +
            'right-hand end of the address bar.',
          'Click it, then click “Install”.',
          'No icon there? Open the browser menu (⋮ or …), then “Cast, save and share” or ' +
            '“Apps”, then “Install this site as an app”.',
          'The app opens in its own window and is pinned to the Start menu.',
        ],
      };

    case 'macos':
      return {
        title: 'Install on Mac',
        steps: [
          'In Safari, open the File menu and choose “Add to Dock”.',
          'In Chrome or Edge, click the install icon at the right-hand end of the address ' +
            'bar, or open the menu and choose “Install”.',
          'The app is added to your Dock and Launchpad.',
        ],
      };

    default:
      return {
        title: 'Install this app',
        steps: [
          'Open your browser’s menu.',
          'Look for “Install”, “Install app”, “Add to Dock” or “Add to Home screen”.',
        ],
      };
  }
}

/**
 * Where a dismissal is remembered, and for how long.
 *
 * The banner is suppressed for a month rather than forever. Forever is wrong because the
 * commonest reason to dismiss it is "not now, I am mid-punch", and a permanent dismissal
 * turns one badly-timed moment into never being offered the app again. A month is long
 * enough that it does not read as nagging.
 *
 * The /install page ignores this entirely — somebody who navigated there is asking.
 */
export const DISMISSED_KEY = 'la.pwa.install-dismissed-at';
export const DISMISS_DAYS = 30;

export function isDismissalActive(storedValue: string | null, now: number): boolean {
  if (!storedValue) return false;
  const at = Number(storedValue);
  // A garbled value — cleared storage, a manual edit — must not suppress the banner
  // forever. NaN fails this comparison, so an unreadable stamp behaves as "never dismissed".
  if (!Number.isFinite(at)) return false;
  return now - at < DISMISS_DAYS * 24 * 60 * 60 * 1000;
}

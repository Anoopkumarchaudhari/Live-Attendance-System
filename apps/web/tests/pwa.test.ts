import { describe, expect, it } from 'vitest';
import {
  DISMISS_DAYS,
  detectBrowser,
  installSteps,
  isDismissalActive,
} from '../lib/pwa';

/**
 * Which device is this, and can it install the app?
 *
 * WHY THIS IS TESTED AND MOST UI IS NOT. There is no install API on iOS, so on half the
 * phones this product runs on the only thing the app can do is print the right sentence.
 * A wrong sentence is indistinguishable from a broken app to the person reading it — they
 * go looking through a share sheet for a row that is not there and conclude it does not
 * work on their phone. And the failure is invisible from a desk: every one of these cases
 * requires a different physical device to reproduce, which is exactly the situation a
 * table of real user-agent strings is for.
 *
 * The strings below are genuine, not invented.
 */

const UA = {
  iphoneSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  iphoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1',
  iphoneWhatsApp:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0]',
  /** iPadOS 13+ Safari. Note there is no "iPad" anywhere in it — see the touch-point check. */
  ipadSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  androidChrome:
    'Mozilla/5.0 (Linux; Android 13; SM-A536E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  androidSamsung:
    'Mozilla/5.0 (Linux; Android 13; SM-A536E) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
  androidFirefox:
    'Mozilla/5.0 (Android 13; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0',
  windowsEdge:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.2592.68',
  windowsChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  windowsFirefox:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0',
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  macChrome:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
} as const;

describe('detectBrowser', () => {
  it('names the platform for every device the product ships to', () => {
    expect(detectBrowser(UA.iphoneSafari).platform).toBe('ios');
    expect(detectBrowser(UA.androidChrome).platform).toBe('android');
    expect(detectBrowser(UA.windowsEdge).platform).toBe('windows');
    expect(detectBrowser(UA.macChrome).platform).toBe('macos');
  });

  /**
   * THE IPAD CASE, which is the one that is wrong in most implementations.
   *
   * Safari on iPadOS 13+ sends a desktop Macintosh user agent — byte for byte the same one
   * a real Mac sends. The strings here are IDENTICAL on purpose; the only thing separating
   * them is the touch-point count. Without it every iPad is told to look for an install
   * button in an address bar that has none.
   */
  it('tells an iPad from a Mac by touch points, since the user agent cannot', () => {
    expect(UA.ipadSafari).toBe(UA.macSafari);

    expect(detectBrowser(UA.ipadSafari, 5).platform).toBe('ipados');
    expect(detectBrowser(UA.macSafari, 0).platform).toBe('macos');
  });

  it('still catches an iPad that names itself', () => {
    const ua =
      'Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1';
    // Zero touch points, so the name is the only signal — an older iPad, or a spoofed one.
    expect(detectBrowser(ua, 0).platform).toBe('ipados');
  });

  /**
   * On iOS, only Safari can add to the home screen. Chrome, Firefox and every in-app
   * webview are WebKit in a wrapper with no access to the install path, so they get
   * different wording — see the blocker assertion below.
   */
  it('recognises Safari on iOS, and the browsers pretending to be others', () => {
    expect(detectBrowser(UA.iphoneSafari).isIosSafari).toBe(true);
    expect(detectBrowser(UA.iphoneChrome).isIosSafari).toBe(false);
    expect(detectBrowser(UA.iphoneWhatsApp).isIosSafari).toBe(false);
    expect(detectBrowser(UA.ipadSafari, 5).isIosSafari).toBe(true);
  });

  it('expects the install event from Chromium, and never from iOS or Gecko', () => {
    for (const ua of [UA.androidChrome, UA.androidSamsung, UA.windowsEdge, UA.windowsChrome, UA.macChrome]) {
      expect(detectBrowser(ua).supportsInstallEvent).toBe(true);
    }

    for (const ua of [UA.androidFirefox, UA.windowsFirefox, UA.macSafari, UA.iphoneSafari]) {
      expect(detectBrowser(ua).supportsInstallEvent).toBe(false);
    }

    /*
     * The trap: "CriOS" contains no "Chrome", but Chrome on iOS still reports
     * "Safari/604.1" and is often matched by a loose Chromium check. It cannot install
     * anything.
     */
    expect(detectBrowser(UA.iphoneChrome).supportsInstallEvent).toBe(false);
  });
});

describe('installSteps', () => {
  it('sends an iPhone to the Share button at the bottom, an iPad to the top', () => {
    const iphone = installSteps(detectBrowser(UA.iphoneSafari));
    const ipad = installSteps(detectBrowser(UA.ipadSafari, 5));

    expect(iphone.steps[0]).toContain('bottom');
    expect(ipad.steps[0]).toContain('top');
    // Both name the row to look for, which is the step people give up on.
    expect(iphone.steps.join(' ')).toContain('Add to Home Screen');
    expect(ipad.steps.join(' ')).toContain('Add to Home Screen');
  });

  /**
   * The most useful thing this page can say to the largest group it fails: somebody who
   * opened a shared link on an iPhone, which lands in an in-app browser far more often
   * than in Safari. Without the blocker they follow iPhone instructions that cannot work.
   */
  it('leads with a blocker on iOS outside Safari, rather than with steps', () => {
    for (const ua of [UA.iphoneChrome, UA.iphoneWhatsApp]) {
      const steps = installSteps(detectBrowser(ua));
      expect(steps.blocker).toBeDefined();
      expect(steps.blocker).toContain('Safari');
    }

    expect(installSteps(detectBrowser(UA.iphoneSafari)).blocker).toBeUndefined();
  });

  /**
   * These steps are rendered in TWO places — the /install page, where a button sits above
   * them, and the sheet the install button opens, where the person has just pressed that
   * button and it is nowhere on screen. They used to open with 'Click "Install app" above.
   * If nothing happens, use the steps below', which in the sheet points at nothing and tells
   * somebody to do the thing they just did.
   *
   * So: no step may refer to the button or to page furniture. They are the manual route,
   * and they have to read correctly with nothing around them.
   */
  it('never refers to a button or to somewhere else on the page', () => {
    const all = [
      UA.iphoneSafari,
      UA.ipadSafari,
      UA.androidChrome,
      UA.windowsEdge,
      UA.macSafari,
      'unknown browser',
    ].flatMap((ua) => installSteps(detectBrowser(ua, 5)).steps);

    for (const step of all) {
      expect(step, step).not.toMatch(/\babove\b|\bbelow\b/i);
      expect(step, step).not.toMatch(/“Install app”\s*(above|below)/i);
    }
  });

  it('gives every platform a title and at least one step, including an unknown one', () => {
    const browsers = [
      detectBrowser(UA.iphoneSafari),
      detectBrowser(UA.ipadSafari, 5),
      detectBrowser(UA.androidChrome),
      detectBrowser(UA.windowsEdge),
      detectBrowser(UA.macSafari),
      detectBrowser('some browser nobody has heard of'),
    ];

    for (const browser of browsers) {
      const steps = installSteps(browser);
      expect(steps.title.length).toBeGreaterThan(0);
      expect(steps.steps.length).toBeGreaterThan(0);
    }
  });
});

describe('isDismissalActive', () => {
  const now = Date.UTC(2026, 7, 7);
  const day = 24 * 60 * 60 * 1000;

  it('hides the banner for the dismissal window and then offers again', () => {
    expect(isDismissalActive(String(now - day), now)).toBe(true);
    expect(isDismissalActive(String(now - (DISMISS_DAYS - 1) * day), now)).toBe(true);
    expect(isDismissalActive(String(now - (DISMISS_DAYS + 1) * day), now)).toBe(false);
  });

  it('treats nothing stored as never dismissed', () => {
    expect(isDismissalActive(null, now)).toBe(false);
  });

  /**
   * A garbled value must not suppress the banner FOREVER. `Number('')` is 0, which is a
   * finite timestamp in 1970 and correctly reads as long expired; anything unparseable is
   * NaN, and every comparison against NaN is false — so the guard has to be explicit or an
   * empty string would be the only unreadable value handled by accident.
   */
  it('ignores a stamp it cannot read', () => {
    expect(isDismissalActive('not-a-number', now)).toBe(false);
    expect(isDismissalActive('', now)).toBe(false);
    // A stamp from the future — a device with a wrong clock that has since been corrected.
    // Negative elapsed time is under the window, so it stays dismissed rather than
    // reappearing on every load, which is the less annoying of the two wrong answers.
    expect(isDismissalActive(String(now + day), now)).toBe(true);
  });
});

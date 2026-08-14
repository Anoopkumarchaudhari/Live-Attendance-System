import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectBrowser } from '../lib/pwa';
import {
  askPermission,
  isPermissionDenial,
  PERMISSION_COPY,
  PermissionBlockedError,
  permissionStanding,
  unblockSteps,
  type PermissionKind,
} from '../lib/permissions';

/**
 * The failures this file exists for, and why none of them is visible any other way.
 *
 * 1. CLASSIFYING A REFUSAL. Three different objects mean "the user said no" — a
 *    `DOMException` named NotAllowedError from the camera, our own wrapped
 *    `Geolocation(1)` Error, and the raw `GeolocationPositionError`, which is not an Error
 *    at all. Miss one and the recovery dialog never opens for that path; over-match and a
 *    broken camera or a dead GPS sends somebody hunting through browser settings for a
 *    switch that was never off. Neither mistake is visible to the type checker, and both
 *    look identical from the outside: a button that does not work.
 *
 * 2. THE STEPS. They are prose, so nothing else can check them — and they are the entire
 *    value of the feature, because a permission cannot be re-granted from JavaScript. The
 *    assertions here are about the mistakes that would send somebody to the wrong place:
 *    telling an INSTALLED app's user to tap a padlock in an address bar their copy does not
 *    have, or describing Chrome's site settings to an iPhone.
 *
 * 3. THE STANDING. 'unsupported' must never be reported as 'denied'. Safari answers
 *    `permissions.query` for fewer names than Chrome and Firefox has no 'camera' entry at
 *    all, so the browsers that cannot tell us are common — and treating silence as a
 *    refusal would put a recovery dialog in front of people whose permissions are fine.
 */

const original = globalThis.navigator;

function withNavigator(value: unknown) {
  Object.defineProperty(globalThis, 'navigator', {
    value,
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  withNavigator(original);
});

describe('isPermissionDenial', () => {
  it('recognises a refused camera', () => {
    // What getUserMedia throws. Constructed by name rather than with `new DOMException`,
    // because that is all this can rely on: the class is not present in every runtime this
    // module is parsed in, and the name is the contract.
    expect(isPermissionDenial({ name: 'NotAllowedError', message: 'Permission denied' })).toBe(
      true,
    );
    // Old Chromium, which is still what a lot of cheap Android handsets are running.
    expect(isPermissionDenial({ name: 'PermissionDeniedError' })).toBe(true);
  });

  it('recognises a refused location, wrapped and raw', () => {
    // The wrapper's shape — see lib/geolocate, which keeps the numeric code on `name`.
    const wrapped = new Error('This site is not allowed to see your location');
    wrapped.name = 'Geolocation(1)';
    expect(isPermissionDenial(wrapped)).toBe(true);

    // And the object the browser itself rejects with, for the call sites that use
    // navigator.geolocation directly.
    expect(isPermissionDenial({ code: 1, message: '', PERMISSION_DENIED: 1 })).toBe(true);
  });

  it('does not mistake the other two geolocation failures for a refusal', () => {
    /*
     * THE MISTAKE THIS PREVENTS. POSITION_UNAVAILABLE and TIMEOUT are what a phone in a
     * basement or a laptop on wifi produces, constantly. Calling either of them "blocked"
     * would open a dialog telling somebody to un-block a permission they had already
     * granted — and, worse, would hide the real message, which says to move near a window
     * or try again.
     */
    expect(isPermissionDenial({ code: 2, PERMISSION_DENIED: 1 })).toBe(false);
    expect(isPermissionDenial({ code: 3, PERMISSION_DENIED: 1 })).toBe(false);
  });

  it('is not fooled by an unrelated error that happens to carry code 1', () => {
    // A bare `code: 1` is far too common to trust — plenty of libraries use it. The
    // companion property is what makes it a GeolocationPositionError.
    expect(isPermissionDenial({ code: 1, message: 'exit status 1' })).toBe(false);
    expect(isPermissionDenial(new TypeError('x is not a function'))).toBe(false);
    expect(isPermissionDenial('nope')).toBe(false);
    expect(isPermissionDenial(null)).toBe(false);
  });
});

describe('PermissionBlockedError', () => {
  it('carries a sentence the alert dialog can show, and a code support can use', () => {
    const err = new PermissionBlockedError('location');

    // A REAL Error: describeError branches on `instanceof Error`, and anything else lands
    // in its last case as "An unexpected error occurred" with nothing to act on.
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe(PERMISSION_COPY.location.stillBlocked);
    expect(err.message).toMatch(/still blocked/i);
    expect(err.name).toBe('PermissionBlocked');
    expect(err.kind).toBe('location');
  });
});

/** The three devices whose instructions differ, built from real user agents. */
const IPHONE = detectBrowser(
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
);
const ANDROID = detectBrowser(
  'Mozilla/5.0 (Linux; Android 13; SM-A135F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36',
);
const WINDOWS = detectBrowser(
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36',
);

const KINDS: PermissionKind[] = ['location', 'camera', 'notifications'];

describe('unblockSteps', () => {
  it('never sends an installed app to an address bar it does not have', () => {
    /*
     * THE BUG THIS IS HERE TO STOP. Staff are told to install the app, they do, and then
     * every permission instruction ever written describes tapping a padlock beside a web
     * address — which a standalone window does not display. Somebody following those steps
     * looks for a control that is not on their screen and concludes they cannot fix it.
     */
    const installed = unblockSteps('location', ANDROID, true);
    const tab = unblockSteps('location', ANDROID, false);

    expect(installed.steps.join(' ')).toMatch(/App info/i);
    expect(installed.steps.join(' ')).not.toMatch(/address/i);
    expect(tab.steps.join(' ')).toMatch(/left of the web address/i);
  });

  it('sends an iPhone to the Settings app, and to Location Services first', () => {
    const steps = unblockSteps('location', IPHONE, false).steps.join(' ');

    // Two switches, and the phone's is the one that overrides the other. Somebody sent only
    // to per-site settings changes a value that cannot take effect.
    expect(steps).toMatch(/Settings app/i);
    expect(steps).toMatch(/Location Services/i);
  });

  it('leads with a blocker when nothing on the screen can help', () => {
    /*
     * iOS delivers push only to a web app added to the Home Screen. Steps for allowing
     * notifications in a Safari TAB cannot work, whatever the person does, so the honest
     * answer is "install it first" — placed above the steps, because a step that cannot
     * work is worse than no step.
     */
    const tab = unblockSteps('notifications', IPHONE, false);
    expect(tab.blocker).toMatch(/Home Screen/i);

    // Installed, the switch is real again and there is nothing to warn about.
    expect(unblockSteps('notifications', IPHONE, true).blocker).toBeUndefined();
  });

  it('names the setting the person is looking for, on every device', () => {
    for (const kind of KINDS) {
      for (const browser of [IPHONE, ANDROID, WINDOWS]) {
        for (const standalone of [true, false]) {
          const guide = unblockSteps(kind, browser, standalone);
          const words = `${guide.title} ${guide.steps.join(' ')}`;

          // Steps with no steps in them is the one failure mode that would make the dialog
          // pointless rather than merely wrong.
          expect(guide.steps.length).toBeGreaterThanOrEqual(2);
          // The label as the browser's own settings list writes it — "Location", "Camera",
          // "Notifications" — because that is the row they have to find.
          expect(words).toContain(PERMISSION_COPY[kind].setting);
        }
      }
    }
  });
});

describe('permissionStanding', () => {
  it('reports what the Permissions API says', async () => {
    for (const [state, expected] of [
      ['granted', 'granted'],
      ['denied', 'denied'],
      ['prompt', 'prompt'],
    ] as const) {
      withNavigator({
        geolocation: {},
        permissions: { query: () => Promise.resolve({ state }) },
      });
      await expect(permissionStanding('location')).resolves.toBe(expected);
    }
  });

  it('says unsupported — never denied — when the browser will not answer', async () => {
    /*
     * Firefox throws a TypeError for `{ name: 'camera' }`. Reading that as a refusal would
     * open a recovery dialog on every Firefox punch, in front of a camera that works.
     */
    withNavigator({
      mediaDevices: { getUserMedia: () => Promise.resolve({}) },
      permissions: {
        query: () => Promise.reject(new TypeError("'camera' is not a valid permission name")),
      },
    });
    await expect(permissionStanding('camera')).resolves.toBe('unsupported');

    // And a browser with no Permissions API at all.
    withNavigator({ geolocation: {} });
    await expect(permissionStanding('location')).resolves.toBe('unsupported');
  });

  it('answers for a capability the device does not have without asking anybody', async () => {
    // A laptop with no camera is not a refusal, and telling somebody to un-block a device
    // that does not exist is worse than saying nothing at all.
    const query = vi.fn();
    withNavigator({ permissions: { query } });

    await expect(permissionStanding('camera')).resolves.toBe('unsupported');
    await expect(permissionStanding('location')).resolves.toBe('unsupported');
    expect(query).not.toHaveBeenCalled();
  });
});

describe('askPermission', () => {
  it('treats only PERMISSION_DENIED as a refusal', async () => {
    withNavigator({
      geolocation: {
        getCurrentPosition: (_ok: unknown, fail: (e: { code: number }) => void) =>
          fail({ code: 1 }),
      },
    });
    await expect(askPermission('location')).resolves.toBe('denied');

    /*
     * A TIMEOUT MEANS THE PERMISSION WAS GIVEN. Resolving 'granted' here is deliberate: the
     * caller then proceeds and the punch reports the real problem in the real words. Calling
     * it 'denied' would send somebody into their settings to fix a permission that was
     * working, and hide the sentence that told them to try again.
     */
    withNavigator({
      geolocation: {
        getCurrentPosition: (_ok: unknown, fail: (e: { code: number }) => void) =>
          fail({ code: 3 }),
      },
    });
    await expect(askPermission('location')).resolves.toBe('granted');
  });

  it('releases the camera it opened only to ask', async () => {
    /*
     * This asked a question; it did not open a camera. A track left running lights the
     * recording indicator over a dialog with no video in it — and on some Android handsets
     * it also holds the device so the scanner that runs next cannot open it.
     */
    const stop = vi.fn();
    withNavigator({
      mediaDevices: {
        getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop }] }),
      },
    });

    await expect(askPermission('camera')).resolves.toBe('granted');
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('reports a camera that is missing rather than blocked as unsupported', async () => {
    // NotFoundError is not something a browser setting can fix, so the caller carries on
    // and the real failure gets to speak for itself.
    withNavigator({
      mediaDevices: {
        getUserMedia: () => Promise.reject({ name: 'NotFoundError' }),
      },
    });
    await expect(askPermission('camera')).resolves.toBe('unsupported');
  });
});

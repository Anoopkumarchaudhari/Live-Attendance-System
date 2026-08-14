import { detectBrowser, isStandalone, type Browser } from './pwa';

/**
 * A PERMISSION SOMEBODY BLOCKED BY MISTAKE, AND THE WAY BACK OUT OF IT.
 *
 * THE FAILURE THIS EXISTS FOR. The browser asks "Allow location?" exactly once. It asks
 * at the worst possible moment — the first tap on CHECK IN, at the gate, at nine in the
 * morning — and the dialog appears under a thumb that is already moving. One mistaken tap
 * on Block and, from then on, `getCurrentPosition` rejects INSTANTLY and SILENTLY with
 * PERMISSION_DENIED. No prompt is ever shown again. The browser will not ask, and a page
 * cannot make it ask: there is no API to re-open that dialog, on any browser, by design.
 *
 * What the person sees is a button that does nothing, or an error telling them to "allow
 * location in your browser settings" — a place most people have never opened, whose route
 * is different on every phone in the building. The realistic outcome is that they stop
 * trying and ask a colleague to punch for them, which is the one thing geo-verified
 * attendance exists to prevent.
 *
 * WHAT CAN ACTUALLY BE DONE, and it is the whole of this module:
 *
 *   1. ASK BEFORE ACTING. `permissionStanding` reads the Permissions API, so the app knows
 *      the answer is "blocked" BEFORE it fires an action that will fail — no fifteen-second
 *      wait, no camera warm-up, no ten megabytes of face models downloaded for a scan that
 *      cannot happen.
 *   2. ASK AGAIN WHERE ASKING STILL WORKS. `askPermission` re-triggers the native prompt.
 *      On a permission that was DISMISSED rather than blocked — and in Firefox, where a
 *      refusal without "Remember this decision" is not sticky — this genuinely re-opens the
 *      browser's own dialog, which is the fix in one tap.
 *   3. SAY EXACTLY WHERE THE SWITCH IS when asking cannot work. `unblockSteps` names the
 *      control on the device in hand, the way `installSteps` does for Add to Home Screen.
 *   4. NOTICE THE MOMENT IT IS FIXED. `watchPermission` fires when the standing changes, so
 *      somebody who flips the switch in another tab or in the Settings app comes back to an
 *      app that has already moved on and carries on with the punch they were making.
 *
 * PURE WHERE IT CAN BE. The wording matrix takes a `Browser` and a boolean rather than
 * reading `navigator`, so all of it is unit-testable (tests/permissions.test.ts) instead of
 * being verifiable only by blocking a permission on five real devices. The React side that
 * shows the dialog is components/ui/PermissionDialog.tsx.
 */

/** The three things this app asks a device for. Nothing else prompts. */
export type PermissionKind = 'location' | 'camera' | 'notifications';

/**
 * Where a permission stands, without asking anybody anything.
 *
 * `unsupported` is NOT a failure and must never be treated as one — it means this browser
 * would not tell us (Safari answers for fewer names than Chrome, and Firefox has no
 * 'camera' entry at all). The only safe reading is "carry on and let the real call speak
 * for itself": guessing 'denied' here would put a recovery dialog in front of somebody
 * whose permission was fine.
 */
export type PermissionStanding = 'granted' | 'prompt' | 'denied' | 'unsupported';

/**
 * The Permissions API name for each, which is NOT the name we use.
 *
 * 'geolocation' rather than 'location', because that is the string the spec defines. Typed
 * loosely and cast at the call site: `PermissionName` in lib.dom does not include 'camera'
 * on every TypeScript version, and a query for a name the browser does not know throws
 * rather than returning anything — which is handled below either way.
 */
const QUERY_NAME: Record<PermissionKind, string> = {
  location: 'geolocation',
  camera: 'camera',
  notifications: 'notifications',
};

function standingOf(state: PermissionState): PermissionStanding {
  return state === 'granted' ? 'granted' : state === 'denied' ? 'denied' : 'prompt';
}

/**
 * What the browser thinks, right now, WITHOUT prompting.
 *
 * The distinction that matters is 'denied' versus everything else: it is the one state
 * where doing the thing the user asked for is guaranteed to fail, and the only state that
 * justifies interrupting them with a dialog of our own.
 */
export async function permissionStanding(kind: PermissionKind): Promise<PermissionStanding> {
  if (typeof navigator === 'undefined') return 'unsupported';

  /*
   * NOTIFICATIONS ANSWER SYNCHRONOUSLY, AND EVERYWHERE. `Notification.permission` predates
   * the Permissions API and is supported by every browser that has notifications at all —
   * including the ones whose `permissions.query` does not know the name. Reading it first
   * means this never returns 'unsupported' for a permission the device plainly has.
   */
  if (kind === 'notifications') {
    if (typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission === 'granted'
      ? 'granted'
      : Notification.permission === 'denied'
        ? 'denied'
        : 'prompt';
  }

  // Capability before permission: a laptop with no camera is not a refusal, and telling
  // somebody to un-block a device that does not exist is worse than saying nothing.
  if (kind === 'location' && !('geolocation' in navigator)) return 'unsupported';
  if (kind === 'camera' && !navigator.mediaDevices?.getUserMedia) return 'unsupported';

  const permissions = navigator.permissions;
  if (!permissions?.query) return 'unsupported';

  try {
    const status = await permissions.query({
      name: QUERY_NAME[kind] as PermissionName,
    });
    return standingOf(status.state);
  } catch {
    // A name this browser does not implement throws a TypeError. Firefox does this for
    // 'camera'. Not knowing is 'unsupported' — see the type's note.
    return 'unsupported';
  }
}

/**
 * Call back when the standing CHANGES, and return the unsubscribe.
 *
 * THIS IS THE PART THAT MAKES THE RECOVERY FEEL LIKE IT WORKED. Somebody following the
 * steps leaves this page — another tab, the browser's site settings, the Settings app —
 * flips the switch, and comes back. Without this they return to a dialog still insisting
 * the permission is blocked, and have to find and press a "check again" button to be
 * believed. With it, the app already knows, and the punch they were making continues.
 *
 * Silent where the API is missing: the dialog re-checks on focus as well, which covers
 * iOS, where the switch is in the Settings app and no change event is delivered to a page
 * that was in the background at the time.
 */
export function watchPermission(
  kind: PermissionKind,
  onChange: (standing: PermissionStanding) => void,
): () => void {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) return () => {};

  let status: PermissionStatus | null = null;
  let cancelled = false;
  const handler = () => {
    if (status) onChange(standingOf(status.state));
  };

  void navigator.permissions
    .query({ name: QUERY_NAME[kind] as PermissionName })
    .then((result) => {
      // The await can outlive the dialog. Subscribing after that would leak a listener
      // onto a PermissionStatus nothing will ever unsubscribe from.
      if (cancelled) return;
      status = result;
      result.addEventListener('change', handler);
    })
    .catch(() => {
      // A name this browser does not know. The focus re-check is the fallback.
    });

  return () => {
    cancelled = true;
    status?.removeEventListener('change', handler);
  };
}

/**
 * ASK THE BROWSER, PROPERLY — the native prompt, from the user's own tap.
 *
 * WORTH TRYING EVEN WHEN THE STANDING SAYS 'denied', which is not obvious. A hard block is
 * final in Chrome, but "denied" also covers cases that are not final at all: Firefox
 * treats a refusal without "Remember this decision" as this-time-only, and a prompt the
 * person swiped away rather than answered can be re-shown. So this is offered first and
 * the written steps second — one tap beats four, when one tap is possible.
 *
 * CALL IT FROM A GESTURE AND NOWHERE ELSE. Browsers require user activation for these, and
 * Chrome hardens the block after repeated asks. Nothing in this app asks on load.
 */
export async function askPermission(kind: PermissionKind): Promise<PermissionStanding> {
  if (typeof navigator === 'undefined') return 'unsupported';

  if (kind === 'notifications') {
    if (typeof Notification === 'undefined') return 'unsupported';
    const answer = await Notification.requestPermission();
    return answer === 'granted' ? 'granted' : answer === 'denied' ? 'denied' : 'prompt';
  }

  if (kind === 'camera') {
    if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      // RELEASED IMMEDIATELY. This asked a question; it did not open a camera. Leaving the
      // track live would light the recording indicator over a dialog with no video in it,
      // and the scanner that runs next opens its own stream.
      for (const track of stream.getTracks()) track.stop();
      return 'granted';
    } catch (err) {
      // NotFoundError, NotReadableError — a permission that is not the problem. Reported
      // as 'unsupported' so the caller carries on and the real failure gets to speak.
      return isPermissionDenial(err) ? 'denied' : 'unsupported';
    }
  }

  if (!('geolocation' in navigator)) return 'unsupported';
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      () => resolve('granted'),
      /*
       * ONLY code 1 IS A REFUSAL. POSITION_UNAVAILABLE and TIMEOUT mean the permission was
       * given and the hardware could not answer — so this resolves 'granted', the caller
       * proceeds, and the punch reports the real problem in the real words (see
       * geolocationMessage). Calling those two "denied" would send somebody into their
       * browser settings to un-block something that was never blocked.
       */
      (err) => resolve(err.code === 1 ? 'denied' : 'granted'),
      {
        // A cheap answer: this is a question about permission, not a fix to punch against.
        // Five minutes of staleness is fine, and it costs no hardware wake-up at all when
        // the browser already has a position.
        maximumAge: 300_000,
        timeout: 15_000,
      },
    );
  });
}

/**
 * Was this failure a refusal, as opposed to any other kind of failure?
 *
 * THREE SHAPES, because the platform APIs disagree, and getting it wrong in either
 * direction is bad: miss one and the recovery dialog never appears; over-match and a flat
 * battery or a broken camera sends somebody hunting through browser settings.
 *
 *   NotAllowedError       `getUserMedia`, and DOM permission failures generally.
 *   Geolocation(1)        our own wrapper's name — see lib/geolocate, which converts the
 *                         non-Error the geolocation API rejects with into a real Error and
 *                         keeps the numeric code on `name`.
 *   { code: 1, PERMISSION_DENIED }  the raw `GeolocationPositionError`, for the call sites
 *                         that use `navigator.geolocation` directly. The companion property
 *                         is checked because a bare `code: 1` is far too common to trust —
 *                         plenty of unrelated errors carry one.
 */
export function isPermissionDenial(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;

  const name = (err as { name?: unknown }).name;
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return true;
  if (name === 'Geolocation(1)') return true;

  return (err as { code?: unknown }).code === 1 && 'PERMISSION_DENIED' in err;
}

/**
 * What each permission is FOR, in the second person.
 *
 * `why` is the part that earns the second ask. Somebody who blocked location once did it
 * because a dialog appeared with no context; the way to a different answer is to say what
 * it is used for and, just as importantly, when it is not.
 */
export const PERMISSION_COPY: Record<
  PermissionKind,
  {
    /** The word this permission is called in a browser's own settings list. */
    setting: string;
    title: string;
    why: string;
    /** Shown when the person closes the dialog with it still blocked. */
    stillBlocked: string;
  }
> = {
  location: {
    setting: 'Location',
    title: 'Location is blocked for this app',
    why:
      'Attendance is recorded against where you were standing, so a punch cannot be saved ' +
      'without your location. It is read at the moment you check in or out, and at no ' +
      'other time — this app cannot follow you around.',
    stillBlocked:
      'Location is still blocked for this app, so nothing was recorded. Allow it and ' +
      'press the button again.',
  },
  camera: {
    setting: 'Camera',
    title: 'Camera is blocked for this app',
    why:
      'Your company checks your face when you punch, which needs the camera. The check ' +
      'runs on this device — the photo of the punch is all that is sent.',
    stillBlocked:
      'The camera is still blocked for this app, so nothing was recorded. Allow it and ' +
      'press the button again.',
  },
  notifications: {
    setting: 'Notifications',
    title: 'Notifications are blocked for this app',
    why:
      'Notifications are how a leave decision or a request reaches you without your ' +
      'having to open the app and look.',
    stillBlocked:
      'Notifications are still blocked for this app, so this device will not be notified.',
  },
};

/**
 * Thrown when an action was abandoned because its permission is still blocked.
 *
 * A REAL Error CARRYING A SENTENCE, for the same reason lib/geolocate builds one: the
 * alert dialog reads `message`, and the punch path it travels through — PunchCard's catch —
 * reports whatever it is handed. The `name` is set so the code shown for support says
 * PermissionBlocked rather than nothing.
 */
export class PermissionBlockedError extends Error {
  readonly kind: PermissionKind;

  constructor(kind: PermissionKind) {
    super(PERMISSION_COPY[kind].stillBlocked);
    this.name = 'PermissionBlocked';
    this.kind = kind;
  }
}

/**
 * The steps, for the device in hand.
 *
 * Same shape and same spirit as `installSteps`: ordered, second-person, naming the actual
 * control rather than linking to a support article. The person reading this is standing at
 * a gate with one bar of signal — another page that has to load is not a fix.
 *
 * `blocker` LEADS when there is one, because a step that cannot work is worse than no step.
 * It is set for the one case where nothing on this screen can help: notifications on an
 * iPhone, which Apple delivers only to a web app added to the Home Screen.
 */
export interface RecoverySteps {
  title: string;
  steps: string[];
  blocker?: string;
}

export function unblockSteps(
  kind: PermissionKind,
  browser: Browser,
  standalone: boolean,
): RecoverySteps {
  const setting = PERMISSION_COPY[kind].setting;
  // "Come back here" rather than "reload": every caller reaches this mid-action, and the
  // dialog notices the change by itself — see watchPermission.
  const returnHere = 'Come back to this screen. It carries on by itself.';

  switch (browser.platform) {
    case 'ios':
    case 'ipados': {
      if (kind === 'notifications' && !standalone) {
        return {
          title: 'Add the app to your Home Screen first',
          blocker:
            'On iPhone and iPad, notifications only work once the app has been added to ' +
            'the Home Screen — a Safari tab cannot receive them, whatever the settings say.',
          steps: [
            'Tap the Share button, then “Add to Home Screen”.',
            'Open the app from your Home Screen.',
            'Turn Notifications on from Settings inside the app, and tap Allow.',
          ],
        };
      }

      /*
       * TWO SWITCHES ON iOS, AND THE FIRST ONE IS THE PHONE'S.
       *
       * Safari can only ask for a location the operating system is willing to give it, so
       * a phone with Location Services off — or with Safari itself denied — produces a
       * refusal that no per-site setting explains. Both are listed, in the order they
       * override each other, because somebody who only fixes the second one is told to
       * check settings they have already changed.
       */
      const app = standalone ? 'this app' : 'Safari';
      return {
        title: `Allow ${setting} in Settings`,
        steps: [
          'Open the Settings app on your iPhone or iPad.',
          kind === 'location'
            ? 'Tap Privacy & Security → Location Services and make sure it is switched on.'
            : `Tap Privacy & Security → ${setting} and make sure ${app} is allowed.`,
          `Back in Settings, find ${app} in the list, tap ${setting}, and choose Ask or Allow.`,
          returnHere,
        ],
      };
    }

    case 'android':
      /*
       * AN INSTALLED APP HAS NO ADDRESS BAR, so the padlock everybody's instructions point
       * at is not on screen. This is the commonest way these steps go wrong: staff are told
       * to install the app, they do, and then every permission instruction on the web
       * describes a control their copy does not have.
       */
      if (standalone) {
        return {
          title: `Allow ${setting} for this app`,
          steps: [
            'Press and hold this app’s icon on your home screen, then tap App info — the ⓘ.',
            `Tap Permissions, then ${setting}, and choose Allow.`,
            returnHere,
          ],
        };
      }

      return {
        title: `Allow ${setting} for this site`,
        steps: [
          'Tap the icon just left of the web address — a padlock, or a pair of sliders.',
          `Tap Permissions, then ${setting}, and choose Allow.`,
          ...(kind === 'location'
            ? ['Check that Location is also switched on in your phone’s quick settings.']
            : []),
          returnHere,
        ],
      };

    default:
      /*
       * ONE SET OF STEPS FOR EVERY DESKTOP, naming both controls.
       *
       * Chromium and Firefox put this in different places behind the same padlock, and the
       * browser detection here cannot tell them apart — it exists to answer "can this
       * install?", not "which vendor is this?". Describing both is what `installSteps` does
       * for macOS, and it costs one sentence rather than a detection matrix that would go
       * stale on its own.
       */
      return {
        title: `Allow ${setting} for this site`,
        steps: [
          'Click the icon at the left-hand end of the address bar — a padlock, a pair of ' +
            'sliders, or a circled i.',
          `In Chrome or Edge, set ${setting} to Allow. In Firefox, clear the “Blocked” ` +
            `entry for ${setting} with the ✕ beside it.`,
          'Reload this page.',
        ],
      };
  }
}

/**
 * The steps for the browser this code is actually running in.
 *
 * The only impure function here, and it does nothing but read the two facts the matrix
 * above takes as arguments.
 */
export function unblockStepsForThisDevice(kind: PermissionKind): RecoverySteps {
  const browser = detectBrowser(
    typeof navigator === 'undefined' ? '' : navigator.userAgent,
    typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints,
  );
  return unblockSteps(kind, browser, isStandalone());
}

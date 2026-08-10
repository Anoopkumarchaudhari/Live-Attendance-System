/**
 * Asking the device where it is, in a way the punch path can survive.
 *
 * TWO FAILURES THIS FIXES, and the first is the one that reaches people.
 *
 * 1. A GEOLOCATION FAILURE WAS UNREADABLE. `getCurrentPosition` rejects with a
 *    `GeolocationPositionError`, which is NOT an `Error` — it is a plain interface with
 *    a numeric `code`. `describeError` (lib/errors) tests `err instanceof Error`, so
 *    every one of these fell through to its last branch and rendered as "Something went
 *    wrong / An unexpected error occurred." with no code at all. Three completely
 *    different problems — permission refused, no fix available, took too long — all
 *    arrived as the same sentence, and none of them said what to do. On the one screen
 *    where the user's whole task is a single button, that is the difference between
 *    "turn location on" and "this app is broken".
 *
 * 2. IT INSISTED ON A FRESH FIX. `maximumAge` defaults to 0, which forbids the browser
 *    from answering with the position it already has, so every punch waited on the
 *    hardware to produce a brand-new one inside 15 seconds. On a laptop positioning by
 *    wifi — accuracy in the hundreds of metres — that is a coin flip, and it fails as a
 *    TIMEOUT after fifteen seconds of the button doing nothing.
 *
 *    Both Live screens already run `watchPosition` with `maximumAge: 30_000` and print
 *    what it says: "3 m — inside the allowed area". Making the punch then go and get a
 *    DIFFERENT reading is not more rigorous, it is slower and less honest — the fence is
 *    checked against a position the person was never shown. Accepting the same recent
 *    fix the card is displaying makes the two agree.
 *
 * The server still measures the distance and still decides. This only changes which
 * reading it is handed, and how a refusal to produce one is explained.
 */

/**
 * The three ways a browser says no, in the user's terms.
 *
 * Exported for its own test: the mapping is a `switch` over integers with no types to
 * catch a mistake, and a wrong branch here tells somebody to change a setting that was
 * never the problem.
 */
export function geolocationMessage(code: number): string {
  switch (code) {
    case 1: // PERMISSION_DENIED
      return (
        'This site is not allowed to see your location, so attendance cannot be ' +
        'recorded. Allow location for this site in your browser settings, then try again.'
      );
    case 2: // POSITION_UNAVAILABLE
      return (
        'Your device could not work out where it is. Check that location is switched ' +
        'on — indoors it sometimes helps to move near a window — and try again.'
      );
    case 3: // TIMEOUT
      return (
        'Finding your location took too long. Stay on this screen for a moment and try ' +
        'again — it is usually quicker on the second attempt.'
      );
    default:
      return 'Your location could not be read, so attendance was not recorded. Try again.';
  }
}

/**
 * The device's position, or a rejection somebody can act on.
 *
 * @param maxAgeMs How old a fix may be and still be used. Defaults to the 30 seconds
 *   the Live screens' own `watchPosition` already allows, so the punch is measured
 *   against the reading the person is looking at.
 */
export function currentPosition(maxAgeMs = 30_000): Promise<GeolocationPosition> {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    return Promise.reject(
      new Error(
        'This device cannot report its location, so attendance cannot be recorded here.',
      ),
    );
  }

  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      resolve,
      // Rejected with a REAL Error carrying the sentence, because that is the only
      // shape the alert dialog can read. The numeric code is kept on `name` so a
      // support conversation can still get at which of the three it was.
      (err) => {
        const error = new Error(geolocationMessage(err.code));
        error.name = `Geolocation(${err.code})`;
        reject(error);
      },
      {
        // The fence is metres wide, so a coarse fix is worse than useless.
        enableHighAccuracy: true,
        /*
         * TWENTY SECONDS, up from fifteen. The old value was chosen for a tap that
         * asked for the position immediately; a late check-in now types a reason first,
         * and a cold GPS on a phone that has been in a pocket genuinely takes longer
         * than fifteen seconds to answer. This only matters when there is no recent fix
         * to reuse — with one, the promise resolves at once.
         */
        timeout: 20_000,
        maximumAge: maxAgeMs,
      },
    );
  });
}

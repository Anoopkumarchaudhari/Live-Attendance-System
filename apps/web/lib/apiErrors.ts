/**
 * The API error type, and the two rules that classify one.
 *
 * SPLIT OUT OF api.ts FOR ONE REASON: that module imports `./env`, which THROWS when the
 * NEXT_PUBLIC_* keys are absent. That is correct for the browser bundle — a missing key
 * should fail the build rather than the first request that reads it — and it makes the
 * module unimportable from a plain node test. The rules below decide whether somebody
 * stays signed in and whether their punch is kept or thrown away, which puts them firmly
 * in the category the sync-badge note describes: a rule left where nothing can check it
 * is a rule that regresses silently.
 *
 * Nothing here imports anything. That is the point.
 */

export interface ApiErrorShape {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * "This device could not get an answer" — as opposed to "the server answered, and the
 * answer was no".
 *
 * THE DISTINCTION IS THE WHOLE POINT, and conflating the two is what made staff feel
 * signed out every time they walked into a dead spot. A refused session and an
 * unreachable server both arrive as a thrown ApiError, and the caller that cannot tell
 * them apart has to guess — the old guess was "signed out", which threw away a perfectly
 * good session because a phone had one bar.
 *
 * Everything listed is a failure of the PATH rather than a verdict on the caller:
 *
 *   status 0      fetch itself rejected. No route, DNS failure, captive portal, aeroplane
 *                 mode. The request never reached anything.
 *   BAD_GATEWAY   something answered on the API's URL without being the API — a proxy
 *                 error page, a load balancer, a captive portal's login splash.
 *   BAD_RESPONSE  a 2xx whose body was not JSON. Same class: not our API talking.
 *   502/503/504   the API is restarting, overloaded, or behind a proxy that timed out.
 *
 * A 401 is deliberately NOT here. That IS a verdict, and the session really is over.
 */
export function isOfflineError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  return (
    err.status === 0 ||
    err.code === 'BAD_GATEWAY' ||
    err.code === 'BAD_RESPONSE' ||
    err.status === 502 ||
    err.status === 503 ||
    err.status === 504
  );
}

/**
 * Whether a failed punch is worth sending again — the rule that decides whether somebody's
 * attendance survives.
 *
 * THE DEFAULT FOR A RECOGNISED REFUSAL IS "NO", and that is the safe direction here rather
 * than the timid one. A punch retried forever against a verdict that will never change is
 * a queue that never drains, a "syncing" dot that never clears, and — because the server
 * refuses anything more than 24 hours old — a punch that expires anyway having told nobody.
 * Better to stop and REPORT it while the person can still ask for the day to be corrected.
 *
 * The states below are the ones where the SAME request genuinely may succeed later:
 *
 *   offline      never reached the server at all
 *   401 / 403    the access token expired, or the session is mid-restore. The punch is
 *                fine; this device just is not holding a usable token this second.
 *   408 / 429    a timeout, or rate limiting. Both are explicitly "try again".
 *   5xx          the API is down, restarting, or its database is.
 *
 * Everything else — a malformed body, CLOCK_SKEW, LATE_REASON_REQUIRED — is a verdict.
 *
 * AN UNRECOGNISED THROW IS RETRIED, which looks inconsistent with the above and is not: a
 * TypeError from a bug in this code is not evidence that the server rejected anything, and
 * discarding attendance on it would turn a crash into lost pay.
 */
export function isRetryableError(err: unknown): boolean {
  if (isOfflineError(err)) return true;
  if (!(err instanceof ApiError)) return true;
  return (
    err.status === 401 ||
    err.status === 403 ||
    err.status === 408 ||
    err.status === 429 ||
    err.status >= 500
  );
}

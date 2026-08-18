import { describe, expect, it } from 'vitest';
import { ApiError, isOfflineError, isRetryableError } from '../lib/apiErrors';

/**
 * The two classifiers, and why they are worth a test file of their own.
 *
 * `isOfflineError` decides whether somebody STAYS SIGNED IN. Getting it wrong in the
 * permissive direction — treating a real 401 as a network blip — leaves a browser looping
 * between a console it cannot load and a sign-in form it is redirected away from. Getting
 * it wrong in the strict direction is the bug this whole change exists to fix: staff on a
 * factory floor being signed out, and made to re-enter an email, a password and a
 * twelve-character company code, every time they walked into a dead spot.
 *
 * `isRetryableError` decides whether A PUNCH IS KEPT OR THROWN AWAY. Too permissive and a
 * rejected punch is retried until it silently expires; too strict and a punch is discarded
 * over a token that was about to be refreshed anyway. Both failures are somebody's pay,
 * and both are invisible until payroll.
 *
 * Neither rule has a UI, so nothing else in the suite would notice them regressing.
 */

/** The shape `apiFetch` throws when `fetch` itself rejects — no route to the server. */
const unreachable = () =>
  new ApiError(0, 'NETWORK_UNREACHABLE', 'We could not reach the server.');

describe('isOfflineError', () => {
  it('treats a failed fetch as offline', () => {
    expect(isOfflineError(unreachable())).toBe(true);
  });

  it('treats a non-API responder on the API URL as offline', () => {
    // A proxy error page or a captive portal splash: it answered, but not with our
    // envelope, so it says nothing about the session.
    expect(isOfflineError(new ApiError(502, 'BAD_GATEWAY', 'Bad gateway.'))).toBe(true);
    expect(isOfflineError(new ApiError(200, 'BAD_RESPONSE', 'Unreadable.'))).toBe(true);
  });

  it('treats a server that is down or restarting as offline', () => {
    for (const status of [502, 503, 504]) {
      expect(isOfflineError(new ApiError(status, 'UNKNOWN', 'Down.'))).toBe(true);
    }
  });

  it('does NOT treat a refused session as offline', () => {
    // The load-bearing negative. A 401 is a verdict: the session really is over, the hint
    // cookie must be dropped, and the person really does have to sign in again.
    expect(isOfflineError(new ApiError(401, 'NOT_AUTHENTICATED', 'Sign in.'))).toBe(false);
    expect(isOfflineError(new ApiError(401, 'TOKEN_EXPIRED', 'Expired.'))).toBe(false);
  });

  it('does NOT treat an ordinary refusal as offline', () => {
    expect(isOfflineError(new ApiError(403, 'FORBIDDEN', 'No.'))).toBe(false);
    expect(isOfflineError(new ApiError(409, 'CONFLICT', 'Already exists.'))).toBe(false);
    expect(isOfflineError(new ApiError(500, 'UNKNOWN', 'Broke.'))).toBe(false);
  });

  it('ignores anything that is not an ApiError', () => {
    expect(isOfflineError(new Error('boom'))).toBe(false);
    expect(isOfflineError('offline')).toBe(false);
    expect(isOfflineError(null)).toBe(false);
  });
});

describe('isRetryableError', () => {
  it('retries a punch that never reached the server', () => {
    expect(isRetryableError(unreachable())).toBe(true);
  });

  it('retries while the session is being restored', () => {
    // The queue outlives an access token by design; a 401 mid-drain means "not holding a
    // usable token this second", not "this punch is invalid".
    expect(isRetryableError(new ApiError(401, 'TOKEN_EXPIRED', 'Expired.'))).toBe(true);
    expect(isRetryableError(new ApiError(403, 'FORBIDDEN', 'No.'))).toBe(true);
  });

  it('retries a timeout, rate limiting, and a server fault', () => {
    for (const status of [408, 429, 500, 503]) {
      expect(isRetryableError(new ApiError(status, 'UNKNOWN', 'Later.'))).toBe(true);
    }
  });

  it('gives up on a verdict retrying cannot change', () => {
    // CLOCK_SKEW is the one that actually happens: the server refuses a punch more than
    // 24 hours from its own clock, so a stale queued punch can never be delivered and
    // must be REPORTED while the person can still have the day corrected.
    expect(isRetryableError(new ApiError(400, 'CLOCK_SKEW', 'Clock is wrong.'))).toBe(
      false,
    );
    expect(
      isRetryableError(new ApiError(428, 'LATE_REASON_REQUIRED', 'Needs a reason.')),
    ).toBe(false);
    expect(isRetryableError(new ApiError(422, 'VALIDATION', 'Bad body.'))).toBe(false);
  });

  it('retries an unrecognised throw rather than discarding attendance', () => {
    // A TypeError from a bug in our own code is not evidence the server rejected
    // anything. Defaulting to "keep" turns a crash into a delay instead of lost pay.
    expect(isRetryableError(new TypeError('undefined is not a function'))).toBe(true);
  });
});

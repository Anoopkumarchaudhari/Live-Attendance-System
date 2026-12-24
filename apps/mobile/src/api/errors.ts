/**
 * An answer from the API that wasn't a success — or no answer at all (status 0).
 *
 * `message` is shown to the person as it is: every API message is written to say what
 * to do next (see apps/web/lib/api.ts), so replacing it with a generic one would lose
 * the only useful part.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Shown when nothing answered. Taken off the screen when the network returns (recover.ts). */
export const NO_SERVER = 'Could not reach the server. Check your internet connection and try again.';

/** The request never reached the server: no signal, airplane mode, server down. */
export function isOffline(err: unknown): boolean {
  return err instanceof ApiError && err.status === 0;
}

/**
 * No answer from the API itself: no signal, or a proxy in front of it saying the API is
 * down (502/503/504, or a page that isn't JSON). The same rule as the website's
 * isOfflineError (apps/web/lib/apiErrors.ts). A punch that fails this way is kept on the
 * phone and sent later (src/punch/outbox.ts); any other failure is a real answer.
 */
export function isUnreachable(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  return (
    err.status === 0 ||
    err.status === 502 ||
    err.status === 503 ||
    err.status === 504 ||
    err.code === 'BAD_GATEWAY' ||
    err.code === 'BAD_RESPONSE'
  );
}

/**
 * Whether a queued punch is worth sending again. The website's isRetryableError: a lost
 * connection, a signed-out session (the person signs in again and it goes), throttling
 * and server errors. A refusal the server meant (outside the area, a missing late
 * reason) is not retried: it is shown to the person instead.
 */
export function isRetryable(err: unknown): boolean {
  if (isUnreachable(err)) return true;
  if (!(err instanceof ApiError)) return true;
  return (
    err.status === 401 ||
    err.status === 403 ||
    err.status === 408 ||
    err.status === 429 ||
    err.status >= 500
  );
}

/**
 * Whether a punch that just failed is kept on the phone and sent again: anything but a
 * refusal the server meant. A server fault must not cost somebody their check-in.
 */
export function shouldKeep(err: unknown): boolean {
  return isRetryable(err) && !(err instanceof ApiError && (err.status === 401 || err.status === 403));
}

/**
 * The session is over and only signing in again will help. Everything else (no
 * signal, a server error) keeps the person signed in: being thrown back to the sign-in
 * screen because a tower dropped is the failure non-technical staff can least recover
 * from.
 */
export function endsSession(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    (err.status === 401 || err.code === 'ACCOUNT_NOT_ACTIVE' || err.code === 'COMPANY_INACTIVE')
  );
}

/** A sentence for anything thrown, including errors that aren't ours. */
export function messageOf(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return 'Something went wrong. Try again.';
}

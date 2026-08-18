import { env } from './env';
import { ApiError, type ApiErrorShape } from './apiErrors';

/**
 * The browser's view of the API.
 *
 * `credentials: 'include'` on every call, because the refresh token is an httpOnly
 * cookie — the browser must send it and JavaScript must never be able to read it.
 */

/*
 * The error type and its classifiers live in ./apiErrors, which imports nothing — this
 * module imports ./env, which throws when the NEXT_PUBLIC_* keys are absent and so cannot
 * be reached from a plain node test. Re-exported here so every existing caller keeps
 * importing them from the module it already does.
 */
export { ApiError, isOfflineError, isRetryableError } from './apiErrors';
export type { ApiErrorShape } from './apiErrors';

export async function apiFetch<T>(
  path: string,
  // `token` is explicitly `| undefined`: exactOptionalPropertyTypes is on, and callers
  // pass `accessToken ?? undefined` because there genuinely may not be one.
  init: { method?: string; body?: unknown; token?: string | undefined } = {},
): Promise<T> {
  // Built conditionally rather than with `body: undefined`: exactOptionalPropertyTypes
  // treats an explicit undefined as a value, and RequestInit does not accept one.
  //
  // Content-Type is only declared when there IS a body: Fastify 400s an empty body
  // that claims to be JSON, which silently broke every body-less POST — most
  // visibly /auth/refresh, where the 400 read as "session ended" right after a
  // successful sign-in.
  const request: RequestInit = {
    method: init.method ?? 'GET',
    credentials: 'include',
    headers: {
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
    },
  };
  if (init.body !== undefined) request.body = JSON.stringify(init.body);

  let response: Response;
  try {
    response = await fetch(`${env.NEXT_PUBLIC_API_URL}${path}`, request);
  } catch {
    // A network failure is not a server error, and saying "something went wrong on
    // our side" when the user's wifi dropped sends them to the wrong place.
    throw new ApiError(
      0,
      'NETWORK_UNREACHABLE',
      'We could not reach the server. Check your connection and try again.',
    );
  }

  const text = await response.text();

  /**
   * PARSED DEFENSIVELY, because not every response comes from our API.
   *
   * This used to be a bare `JSON.parse`, before the `response.ok` check. Anything that
   * answers on this URL without being the API — the Next dev proxy when the API process
   * is down, a load balancer, a captive portal — replies with plain text, and the parse
   * threw a raw SyntaxError. The user was shown `Unexpected token 'I', "Internal S"...
   * is not valid JSON`, which names the wrong problem entirely: the API was not running,
   * and nothing about that sentence would lead anybody there.
   */
  let payload: unknown = {};
  let parsed = true;
  if (text) {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      parsed = false;
    }
  }

  if (!response.ok) {
    const error = parsed ? (payload as { error?: ApiErrorShape }).error : undefined;
    throw new ApiError(
      response.status,
      error?.code ?? (parsed ? 'UNKNOWN' : 'BAD_GATEWAY'),
      // Every API message is written to say what to do next, so it is shown as-is
      // rather than replaced with a generic one.
      error?.message ??
        (parsed
          ? 'Something went wrong. Try again.'
          : // No envelope means this did not come from the API at all. Say the thing
            // that is actually true and actionable, rather than quoting the body.
            'The server is not responding correctly. It may be restarting — wait a moment and try again.'),
      error?.details,
    );
  }

  /*
   * A 2xx that is not JSON is a broken response, not data. Returning the empty object
   * would hand the caller a payload with every field undefined, and the failure would
   * surface later as a blank screen with no error at all.
   */
  if (!parsed) {
    throw new ApiError(
      response.status,
      'BAD_RESPONSE',
      'The server sent something we could not read. Wait a moment and try again.',
    );
  }

  return payload as T;
}

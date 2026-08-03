import { env } from './env';

/**
 * The browser's view of the API.
 *
 * `credentials: 'include'` on every call, because the refresh token is an httpOnly
 * cookie — the browser must send it and JavaScript must never be able to read it.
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
  const payload = text ? (JSON.parse(text) as unknown) : {};

  if (!response.ok) {
    const error = (payload as { error?: ApiErrorShape }).error;
    throw new ApiError(
      response.status,
      error?.code ?? 'UNKNOWN',
      // Every API message is written to say what to do next, so it is shown as-is
      // rather than replaced with a generic one.
      error?.message ?? 'Something went wrong. Try again.',
      error?.details,
    );
  }

  return payload as T;
}

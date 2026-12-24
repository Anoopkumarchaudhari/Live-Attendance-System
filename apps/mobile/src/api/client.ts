import {
  MIN_VERSION_HEADER,
  NATIVE_APP_VERSION_HEADER,
  NATIVE_CLIENT_HEADER,
  NATIVE_CLIENT_VALUE,
  NATIVE_DEVICE_HEADER,
  NATIVE_PLATFORM_HEADER,
  NativeRefreshResponse,
} from '@liveattendance/shared';
import { API_URL } from '../config';
import { BUILD, PLATFORM } from '../update/build';
import { storage } from '../session/storage';
import { ApiError, NO_SERVER, endsSession } from './errors';

/**
 * The app's view of the API. The same response handling as the website's apiFetch
 * (apps/web/lib/api.ts), with the session carried the native way: the access token in
 * memory, the refresh and device tokens in secure storage, and every request marked
 * `X-Vision-Client: native` (apps/mobile/DEVELOPMENT.md, "How the app signs in").
 */

/*
 * ONE PERSON PER PHONE, so the session is module state rather than a context. The
 * no-module-state lint rule is about the API server, where a singleton would mix up two
 * companies. Here there is exactly one signed-in account, and React state mirrors it in
 * SessionContext.
 */
let accessToken: string | null = null;
let deviceToken: string | null = null;
let refreshing: Promise<NativeRefreshResponse> | null = null;
/** Goes up at sign-in and sign-out: a refresh begun before then must not bring the old session back. */
let turn = 0;
let sessionEnded: (() => void) | null = null;
let minimumSeen: ((minimum: number) => void) | null = null;

export const session = {
  setAccessToken(token: string | null) {
    accessToken = token;
  },
  setDeviceToken(token: string | null) {
    deviceToken = token;
  },
  /** Someone is signing in or out: whatever refresh is running is no longer about them. */
  change() {
    turn += 1;
    refreshing = null;
    accessToken = null;
  },
  /** Called when a refresh proves the session is over, so the app can show sign-in. */
  onEnded(handler: (() => void) | null) {
    sessionEnded = handler;
  },
  /**
   * Called with the oldest build the API accepts, which it sends on every response
   * (MIN_VERSION_HEADER), so a raised minimum is noticed at the next request of any kind.
   */
  onMinimumVersion(handler: ((minimum: number) => void) | null) {
    minimumSeen = handler;
  },
};

interface RequestInit {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
}

const REQUEST_TIMEOUT_MS = 20_000;

/** One request, no retry. Throws ApiError for every failure, including no signal. */
async function send<T>(path: string, init: RequestInit, token: string | null): Promise<T> {
  const headers: Record<string, string> = {
    [NATIVE_CLIENT_HEADER]: NATIVE_CLIENT_VALUE,
    [NATIVE_PLATFORM_HEADER]: PLATFORM,
    [NATIVE_APP_VERSION_HEADER]: String(BUILD),
    Accept: 'application/json',
  };
  // Content-Type only with a body: Fastify refuses an empty body that claims to be JSON.
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (deviceToken) headers[NATIVE_DEVICE_HEADER] = deviceToken;

  // No answer in 20 s counts as no signal (VIS-003). Without it a Wi-Fi with no internet
  // behind it (an office login page) never answers, and a punch or the queue waits forever.
  // A punch cut off this way stays on the phone and is sent again with the same id.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method: init.method ?? 'GET',
      headers,
      signal: controller.signal,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    text = await response.text();
  } catch {
    throw new ApiError(
      0,
      'NETWORK_UNREACHABLE',
      NO_SERVER,
    );
  } finally {
    clearTimeout(timer);
  }

  const minimum = Number(response.headers.get(MIN_VERSION_HEADER) ?? '');
  if (Number.isInteger(minimum) && minimum > 0) minimumSeen?.(minimum);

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
    const error = parsed
      ? (payload as { error?: { code?: string; message?: string; details?: unknown } }).error
      : undefined;
    throw new ApiError(
      response.status,
      error?.code ?? (parsed ? 'UNKNOWN' : 'BAD_GATEWAY'),
      error?.message ??
        (parsed
          ? 'Something went wrong. Try again.'
          : 'The server is not responding correctly. Wait a moment and try again.'),
      error?.details,
    );
  }
  if (!parsed) {
    throw new ApiError(
      response.status,
      'BAD_RESPONSE',
      'The server sent something the app could not read. Wait a moment and try again.',
    );
  }
  return payload as T;
}

/**
 * Restores the session from the stored refresh token, and stores the renewed one.
 *
 * SINGLE-FLIGHT: when several requests find the access token expired at once, they all
 * wait on one refresh instead of sending one each.
 *
 * If the server says the session is over, the stored session is cleared and the app
 * is told, so it shows sign-in. With no signal, nothing is cleared and the error is
 * thrown, so the person stays signed in.
 */
export function refreshSession(include?: 'me'): Promise<NativeRefreshResponse> {
  if (refreshing) return refreshing;
  const mine = turn;
  const stillMine = () => {
    if (mine !== turn) throw new ApiError(0, 'SESSION_CHANGED', 'Sign in to continue.');
  };
  const run: Promise<NativeRefreshResponse> = (async () => {
    const refreshToken = await storage.getRefreshToken();
    if (!refreshToken) {
      throw new ApiError(401, 'NOT_AUTHENTICATED', 'Sign in to continue.');
    }
    try {
      const raw = await send<unknown>(
        '/auth/refresh',
        { method: 'POST', body: { refreshToken, ...(include ? { include } : {}) } },
        null,
      );
      const result = NativeRefreshResponse.parse(raw);
      stillMine();
      accessToken = result.accessToken;
      await storage.setRefreshToken(result.refreshToken);
      return result;
    } catch (err) {
      stillMine();
      if (endsSession(err)) {
        accessToken = null;
        await storage.clearSession();
        sessionEnded?.();
      }
      throw err;
    }
  })().finally(() => {
    if (refreshing === run) refreshing = null;
  });
  refreshing = run;
  return run;
}

/**
 * An authenticated request. An expired access token is refreshed once and the request
 * is sent again. Every other failure is thrown as it came.
 */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!accessToken) await refreshSession();
  try {
    return await send<T>(path, init, accessToken);
  } catch (err) {
    const expired =
      err instanceof ApiError &&
      err.status === 401 &&
      (err.code === 'TOKEN_EXPIRED' || err.code === 'NOT_AUTHENTICATED');
    if (!expired) throw err;
    await refreshSession();
    return send<T>(path, init, accessToken);
  }
}

/** A request that needs no session: sign-in itself. */
export function publicApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  return send<T>(path, init, null);
}

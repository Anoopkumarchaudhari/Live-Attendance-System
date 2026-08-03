import { ApiError } from './api';

/**
 * Turning anything that was thrown into something a person can act on.
 *
 * ONE FUNCTION, because a `catch` receives `unknown` and every screen was making its
 * own guess about what to do with it — `err instanceof ApiError ? err.message : 'Could
 * not save that.'`, repeated, each with a slightly different fallback. That pattern
 * has two failures baked in: a thrown string or a TypeError from a bug becomes the
 * generic sentence, so real crashes read as ordinary refusals; and the API's
 * `details.issues` — the field-by-field reason the request was rejected — is dropped
 * on the floor at every single call site.
 *
 * That second one is not hypothetical. `/attendance/upload-url` rejected every photo
 * upload this app ever attempted because a required field was missing, and the server
 * said exactly which field. Nothing displayed it. The visible symptom was
 * "Some of the values sent are not valid" with no clue which value.
 */

export type ErrorKind =
  | 'network'
  | 'validation'
  | 'auth'
  | 'permission'
  | 'notfound'
  | 'conflict'
  | 'ratelimit'
  | 'required'
  | 'server'
  | 'unknown';

export interface FieldIssue {
  /** Dotted path from the API, e.g. `coords.lat`. Empty for whole-body problems. */
  path: string;
  message: string;
}

export interface PresentableError {
  /** A short heading. Says what KIND of thing went wrong, not what to do. */
  title: string;
  /** The sentence to show. The API writes these to say what to do next. */
  message: string;
  /** Field-level detail, when the server sent any. */
  issues: FieldIssue[];
  /** Shown small, for support: nobody can help with "it said an error". */
  code: string | null;
  status: number | null;
  kind: ErrorKind;
  /** Whether trying the same thing again could plausibly work. */
  retryable: boolean;
}

const TITLES: Record<ErrorKind, string> = {
  network: 'Cannot reach the server',
  validation: 'Some details need fixing',
  auth: 'You are signed out',
  permission: 'Not allowed',
  notfound: 'Not found',
  conflict: 'This has already changed',
  ratelimit: 'Too many attempts',
  required: 'One more step first',
  server: 'Something went wrong on our side',
  unknown: 'Something went wrong',
};

function kindOf(status: number, code: string): ErrorKind {
  // Code first: it is the specific thing the server meant, and several share a status.
  if (code === 'NETWORK_UNREACHABLE') return 'network';
  if (code === 'VALIDATION_FAILED') return 'validation';
  if (code === 'PHOTO_TOO_LARGE') return 'validation';

  switch (status) {
    case 0:
      return 'network';
    case 400:
      return 'validation';
    case 401:
      return 'auth';
    case 403:
      return 'permission';
    case 404:
      return 'notfound';
    case 409:
      return 'conflict';
    case 428:
      return 'required';
    case 429:
      return 'ratelimit';
    default:
      return status >= 500 ? 'server' : 'unknown';
  }
}

/**
 * Reads `details.issues` if it is there and is what it claims to be.
 *
 * Defensive on purpose: this runs on a payload from the network inside an error path.
 * A malformed `details` throwing here would replace the error the user needs to see
 * with a crash in the code that was trying to show it.
 */
function issuesFrom(details: Record<string, unknown> | undefined): FieldIssue[] {
  const raw = details?.['issues'];
  if (!Array.isArray(raw)) return [];

  return raw.flatMap((entry): FieldIssue[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const path = (entry as { path?: unknown }).path;
    const message = (entry as { message?: unknown }).message;
    if (typeof message !== 'string') return [];
    return [{ path: typeof path === 'string' ? path : '', message }];
  });
}

export function describeError(err: unknown): PresentableError {
  if (err instanceof ApiError) {
    const kind = kindOf(err.status, err.code);
    return {
      title: TITLES[kind],
      message: err.message,
      issues: issuesFrom(err.details),
      code: err.code,
      status: err.status,
      kind,
      // A 5xx or a dropped connection may well work on the next attempt. A 403 will
      // not, and offering "Try again" for one is how a dead end becomes a loop.
      retryable: kind === 'network' || kind === 'server' || kind === 'ratelimit',
    };
  }

  /*
   * NOT an ApiError — so it is a bug, not a refusal.
   *
   * Shown as such rather than dressed up as "could not save that": a TypeError from
   * our own code is not something the user did, and telling them to correct their
   * details sends them off to fix something that was never wrong.
   */
  if (err instanceof Error) {
    return {
      title: TITLES.unknown,
      message: err.message || 'An unexpected error occurred.',
      issues: [],
      code: err.name === 'Error' ? null : err.name,
      status: null,
      kind: 'unknown',
      retryable: true,
    };
  }

  // A thrown string, a rejected promise with no reason, a number. Rare, and always a
  // bug — but it still has to reach a human rather than vanish.
  return {
    title: TITLES.unknown,
    message:
      typeof err === 'string' && err.trim() ? err : 'An unexpected error occurred.',
    issues: [],
    code: null,
    status: null,
    kind: 'unknown',
    retryable: true,
  };
}

/**
 * A field path the way a person reads it: `addressFull` -> "Address full".
 *
 * The API's paths are the schema's own names, which is right for a log and wrong for
 * a dialog. This does not try to be a full label map — it makes the path legible
 * without inventing a translation table that would silently go stale.
 */
export function humanisePath(path: string): string {
  if (!path) return '';
  const last = path.split('.').pop() ?? path;
  const spaced = last.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

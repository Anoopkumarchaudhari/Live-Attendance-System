import { NextResponse, type NextRequest } from 'next/server';

/**
 * SIGNED-IN VISITORS SKIP THE FRONT DOOR.
 *
 * Somebody who has already registered and signed in on this browser should not be shown
 * the marketing pitch again, or a sign-in form for a session they already have. They go
 * straight to the console they punch in from: the owner to /owner/live, staff to
 * /employee/live.
 *
 * WHY THIS IS MIDDLEWARE and not an effect in a client component.
 *
 * The obvious version — render the landing page, ask the API "am I signed in?", then
 * redirect — shows the landing page first. On a phone on mobile data that is a second or
 * more of the wrong screen, and then the layout is yanked away mid-read. Running here
 * means the redirect is decided before a single byte of the page is sent.
 *
 * WHAT IT READS. The `la_session` cookie, set by the API alongside the refresh token. It
 * holds one word — `owner` or `employee` — and is NOT a credential; see the long note on
 * `sessionHintCookieOptions` in the API's token service for why that is safe. It exists
 * because the refresh token deliberately cannot be read here: it is httpOnly and scoped
 * to /api/auth, so the browser does not even send it on a page navigation.
 *
 * WHAT IT DOES NOT DO. It grants nothing. Every console route still restores the real
 * session on load and shows "please sign in" if that fails, and the API still refuses
 * every request without an access token. A forged cookie sends its own browser to a
 * console that turns it away.
 */

const SESSION_HINT = 'la_session';

/** Where each role lands. §9's punch card is the reason both are /live. */
const CONSOLE_HOME: Record<string, string> = {
  owner: '/owner/live',
  employee: '/employee/live',
};

/**
 * THE ESCAPE HATCH.
 *
 * `?signin=1` on any of these routes turns the redirect off for that request, so a
 * browser with a session can still reach a sign-in form — to sign in as somebody else on
 * a shared device, or if a hint ever outlives the session it describes. The web app also
 * deletes the cookie itself the moment a session restore fails (see `restoreSession`), so
 * this is the second line of defence rather than the first.
 */
const BYPASS_PARAM = 'signin';

export function middleware(request: NextRequest) {
  /*
   * Prefetches are speculative — Next warms the pages a visible <Link> points at, and
   * nobody has gone anywhere yet. Answering one with a redirect caches a redirect
   * against a route the person may never visit.
   */
  if (
    request.headers.get('next-router-prefetch') === '1' ||
    request.headers.get('purpose') === 'prefetch'
  ) {
    return NextResponse.next();
  }

  if (request.nextUrl.searchParams.has(BYPASS_PARAM)) return NextResponse.next();

  const destination = CONSOLE_HOME[request.cookies.get(SESSION_HINT)?.value ?? ''];
  // The overwhelmingly common case: no cookie, or one holding something we did not
  // write. The landing page renders exactly as it always has.
  if (!destination) return NextResponse.next();

  return NextResponse.redirect(new URL(destination, request.url));
}

/**
 * The FRONT DOOR ONLY — the landing page and the four ways into an account.
 *
 * Deliberately a list rather than a pattern. /terms, /privacy and /refund stay reachable
 * while signed in, because the console's own footer links to them and being bounced to
 * /owner/live for asking to read the privacy policy would be absurd. The console routes
 * are absent for the same reason they must be: this only ever redirects TOWARDS them.
 */
export const config = {
  matcher: [
    '/',
    '/choose-role',
    '/owner/login',
    '/owner/signup',
    '/employee/login',
    '/employee/signup',
  ],
};

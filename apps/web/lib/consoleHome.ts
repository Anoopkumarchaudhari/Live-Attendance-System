"use client";

/**
 * WHERE THIS PERSON'S APP ACTUALLY STARTS — written somewhere the service worker can read.
 *
 * THE PROBLEM THIS SOLVES, which is not a session problem however much it looks like one.
 * The installed app's `start_url` is `/`, and `middleware.ts` turns that into the right
 * console by reading the session hint cookie. That works perfectly — right up until the
 * service worker answers the navigation from its own cache, at which point nothing reaches
 * the server and the middleware never runs at all. What the cache holds for `/` is the
 * LANDING PAGE, because that is what `/` returns to a signed-out browser and every user is
 * signed out exactly once: on their first visit, before their first sign-in.
 *
 * So on a slow connection the app deterministically opened on the marketing page. The
 * session was fine, the cookie was fine, and no amount of fixing either would have helped.
 *
 * WHY THE CACHE API AND NOT localStorage. A service worker cannot read localStorage and
 * cannot read cookies — `document` does not exist in it. The Cache API is shared between
 * the page and the worker, which makes it the one place both can meet. It holds a plain
 * text body under a key that is not a real route, so nothing else can collide with it.
 */

/** Deliberately NOT version-suffixed: this outlives a worker update. sw.js keeps it. */
const HOME_CACHE = 'la-home';

/** Not a real route — `/__` is reserved by nothing and routed by nothing. */
const HOME_KEY = '/__console-home';

/**
 * Records the console this browser should open into.
 *
 * Called by both shells once a session is established, so it always names the console the
 * person actually reached rather than one guessed from a role.
 */
export async function rememberConsoleHome(path: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(HOME_CACHE);
    await cache.put(
      HOME_KEY,
      new Response(path, { headers: { 'Content-Type': 'text/plain' } }),
    );
  } catch {
    // Private mode, or a storage policy that refuses. The app is unchanged; it just
    // loses the offline shortcut and falls back to the offline page.
  }
}

/**
 * Cleared on the way out, so the next person to open this handset is not redirected into
 * a console the previous person was signed into. These are shared shop-floor devices —
 * the same reasoning as dropping the push subscription and the cached rules on sign-out.
 */
export async function forgetConsoleHome(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    await caches.delete(HOME_CACHE);
  } catch {
    // Nothing to clear if the Cache API is unavailable.
  }
}

/**
 * The service worker.
 *
 * Three jobs. It is the technical precondition for Chrome offering to install the app at
 * all — no worker with a fetch handler, no install prompt on Android, Windows or macOS —
 * and it is what makes the installed app open to something other than the dinosaur when
 * the phone is on a factory floor with no signal.
 *
 * THE THIRD IS THE ONE THAT RUNS WHEN NOBODY HAS THE APP OPEN. Caching only matters while
 * somebody is looking at the screen; a `push` event is delivered to a worker the operating
 * system STARTS for the purpose, with every tab closed. That is what turns a leave request
 * from a badge waiting to be discovered into a line on a lock screen. See the notification
 * section below the update handshake.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: queue writes. Not here, in the CACHE — and the
 * distinction matters, because punches made offline ARE now held on the device.
 *
 * This file used to argue that holding them anywhere on the client would be a SECOND
 * source of truth for attendance, with no way to reconcile the two when a phone that was
 * offline for a day finally reconnects. That is still exactly right about a queue built
 * out of the Cache API: replaying opaque POSTs that carry no identity is unreconcilable.
 * It is not right about a queue that carries the reconciliation key, and one always
 * existed — `client_event_id` is UNIQUE on `punches`, so the same punch arriving twice is
 * discarded by the database rather than doubling somebody's day.
 *
 * So the device queue lives in IndexedDB, in lib/punchOutbox.ts, where it can hold a
 * timestamp, a position, a face descriptor and a photo Blob as structured data and replay
 * them as ordinary authenticated requests. The server's outbox (apps/api/src/offline/) is
 * unchanged and still owns the other half of the problem — the API up, PostgreSQL down.
 * Neither is a source of truth; both are delivery buffers in front of the one that is.
 *
 * What this file does about offline is unchanged: the app OPENS and says so.
 *
 * WRITTEN BY HAND, and not with Workbox or next-pwa. next-pwa is unmaintained and pins an
 * old Workbox; both generate a precache manifest over the whole build, which for this app
 * would mean precaching 10MB of face-recognition weights before the first screen renders.
 * The caching this app actually needs is four rules, and they are below.
 */

/// <reference lib="webworker" />

/**
 * `self`, TYPED — the one cast in this file, and the reason it is here.
 *
 * TypeScript types the global `self` in a checked .js file as `WorkerGlobalScope`, which
 * is the common ancestor of every worker kind and has none of the things a SERVICE
 * worker has: no `skipWaiting`, no `clients`, no `registration`, and event handlers that
 * receive a bare `Event` rather than the `ExtendableEvent`/`FetchEvent` this file relies
 * on. There is no way to declare it from inside the file, because a service worker is
 * not a module and has no import to hang a type on.
 *
 * Through `unknown` rather than `any`: `any` would switch checking OFF for everything
 * reached through it, which on the one file that decides what the whole app is served
 * from is the opposite of what this is for. The double cast asserts a narrower type
 * exactly once and leaves every use of it checked.
 */
const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));

/**
 * BUMP THIS WHEN THE CACHING RULES CHANGE.
 *
 * It is the only thing that evicts a bad cache from a device already carrying one. The
 * browser byte-compares sw.js on every navigation and installs a new worker when it
 * differs — so editing anything in this file ships an update — but the CACHE CONTENTS
 * survive that update unless the names change. Old versions are deleted on activate.
 */
const VERSION = 'v5';

/**
 * DEVELOPMENT MODE, switched on by the `?dev` on the registration URL.
 *
 * This worker used not to be registered at all under `next dev`, and that was a mistake
 * with a consequence nobody would guess from the symptom: CHROME WILL NOT OFFER TO INSTALL
 * A SITE THAT HAS NO SERVICE WORKER WITH A FETCH HANDLER. So on the dev server there was no
 * `beforeinstallprompt`, the Install button had nothing to prompt with, and it fell back to
 * telling the developer to install the app by hand from the browser menu — which reads as
 * the feature being broken, because from the outside it is.
 *
 * The reason for not registering was real, though, and it is why this is a MODE rather than
 * a straight reversal: the caching rules below are cache-first on `/_next/static/`, which is
 * correct in production where those paths carry a content hash and can never change under a
 * URL, and catastrophic in dev where they are hot-module-replacement chunks at stable URLs.
 * A developer would be served their own code from before the last save.
 *
 * So in dev the worker EXISTS and handles fetches — enough for installability — but caches
 * nothing at all. Navigations go to the network and fall back to the offline page; every
 * other request is left entirely alone, so HMR is untouched.
 *
 * Read from the script's own URL because a worker has no build-time environment: the page
 * registers `/sw.js?dev` and the flag arrives with it.
 */
const DEV = new URL(sw.location.href).searchParams.has('dev');

/**
 * WHERE THIS BROWSER'S CONSOLE LIVES — written by the page, read here.
 *
 * NOT version-suffixed, and it is in CURRENT below so `activate` does not sweep it away:
 * it describes the person using the device, not the shape of this worker's caches, and
 * losing it on every worker update would put them back on the landing page for exactly one
 * bad-network launch each time. See lib/consoleHome.ts for why this is a Cache entry and
 * not localStorage — a worker can read neither storage nor cookies.
 */
const HOME_CACHE = 'la-home';
const HOME_KEY = '/__console-home';

const SHELL_CACHE = `la-shell-${VERSION}`;
const PAGE_CACHE = `la-pages-${VERSION}`;
const ASSET_CACHE = `la-assets-${VERSION}`;
const MODEL_CACHE = `la-models-${VERSION}`;
const CURRENT = new Set([SHELL_CACHE, PAGE_CACHE, ASSET_CACHE, MODEL_CACHE, HOME_CACHE]);

/** The page shown when a navigation cannot be served from the network or the cache. */
const OFFLINE_URL = '/offline.html';

/**
 * Everything precached at install time — and it is a SHORT LIST on purpose.
 *
 * Install fails atomically: one 404 in here and the worker never activates, so the app
 * silently loses its offline behaviour AND its install prompt. Only files that are
 * committed to the repo and served from public/ are listed. Nothing from /_next/ can be:
 * those paths carry a build hash that this static file cannot know.
 */
const PRECACHE = [OFFLINE_URL, '/icons/icon-192.png', '/icons/icon-512.png'];

/** How long a navigation waits for the network before falling back to the cache. */
const NAVIGATION_TIMEOUT_MS = 4000;

sw.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(PRECACHE)),
    /*
     * NO `skipWaiting()` HERE, and the reason is the page, not the worker.
     *
     * Activating at install is harmless to the cache — this worker precaches no HTML and
     * no /_next/ asset — but activation fires `controllerchange` in every open tab, and
     * the page answers that by RELOADING (useServiceWorker.ts: it is how "Update now" is
     * applied). So a deploy reloaded every open console at the moment the browser happened
     * to find the new file, which on an installed phone is the moment it comes back to the
     * foreground: mid-form, mid-correction, mid-sentence of a rejection note.
     *
     * The worker waits instead, the page notices it waiting and offers "Update now / Later"
     * (AppBanners), and the SKIP_WAITING message below is what applies it when the person
     * says so. On a phone where the app is never fully closed that bar is the update path,
     * which is what it was built to be.
     */
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      /*
       * Navigation preload starts the network request for a page IN PARALLEL with booting
       * this worker, instead of after it. Without it every navigation in an installed app
       * pays the worker's start-up cost — tens of milliseconds on a desktop, and enough to
       * be felt on a cheap Android.
       */
      if (sw.registration.navigationPreload) {
        await sw.registration.navigationPreload.enable();
      }

      const names = await caches.keys();
      await Promise.all(
        names.filter((name) => name.startsWith('la-') && !CURRENT.has(name)).map((name) => caches.delete(name)),
      );

      // Take over tabs that were open before this worker existed, so the very first load
      // after install is already controlled rather than the one after it.
      await sw.clients.claim();
    })(),
  );
});

/**
 * The update handshake.
 *
 * A worker that has installed while a page is open cannot replace the running one on its
 * own — see the note on skipWaiting above. ServiceWorkerRegistrar detects the waiting
 * worker, shows a bar, and posts this message when the person accepts.
 */
sw.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') sw.skipWaiting();
});

/**
 * ---------------------------------------------------------------------------
 * NOTIFICATIONS — the only part of this file that runs when nobody has the app open.
 * ---------------------------------------------------------------------------
 *
 * This is the whole reason a service worker can do something a page cannot. Everything
 * above is caching, and caching only matters while somebody is looking at the app. A
 * `push` event is delivered to a worker the operating system STARTS for the purpose:
 * the tab is closed, the browser may be closed, the phone is in a pocket, and this
 * function runs anyway. It is the difference between a badge somebody has to go and
 * find and a line on a lock screen.
 *
 * THE ONE RULE THE PLATFORM ENFORCES: every push MUST result in a visible notification.
 * The subscription is created `userVisibleOnly: true` — the browsers require it — and a
 * push handler that finishes without calling `showNotification()` gets a generic "This
 * site has been updated in the background" drawn on its behalf, and repeat offenders
 * have their subscription revoked. So there is no early return anywhere below: every
 * path ends in a notification, including the ones where the payload was unreadable.
 */

/** Shown when a payload cannot be read, so the platform's rule above is still met. */
const PUSH_FALLBACK = {
  title: 'Something needs your attention',
  body: 'Open the app to see what it is.',
  url: '/',
  tag: 'generic',
};

sw.addEventListener('push', (event) => {
  /*
   * DEFENSIVE PARSE, and not out of habit. This payload is decrypted by the browser from
   * bytes that arrived over the network, and the handler that reads it runs with no page,
   * no error boundary and nowhere to report a throw. A `JSON.parse` that threw here would
   * mean the notification is simply never drawn — which is indistinguishable, from the
   * outside, from the push never having been sent.
   */
  let payload = PUSH_FALLBACK;
  try {
    const data = event.data ? event.data.json() : null;
    if (data && typeof data.title === 'string' && data.title.length > 0) {
      payload = {
        title: data.title,
        body: typeof data.body === 'string' ? data.body : '',
        // Root-relative only. A payload naming an absolute URL would let anything able
        // to reach this subscription open a page of its choosing from a notification
        // that wears our icon; `notificationclick` resolves this against our own origin.
        url: typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/',
        tag: typeof data.tag === 'string' ? data.tag : 'generic',
      };
    }
  } catch {
    // payload stays as the fallback — see above for why there is no early return.
  }

  /**
   * ASSERTED, and for one property: `renotify`.
   *
   * It is not in lib.dom's `NotificationOptions` — TypeScript's DOM types lag the
   * Notifications spec here — while being shipped and load-bearing on Android, which is
   * where most of these land. Dropping it to satisfy the checker would mean the second
   * urgent notice of the day silently replaces the first with no buzz at all, which is
   * the failure this whole file exists to avoid.
   *
   * The assertion is narrow on purpose: one object literal, written out in full, rather
   * than an `any` that would switch checking off for the call. Same reasoning as the
   * `sw` cast at the top of the file.
   */
  const options = /** @type {NotificationOptions} */ ({
    body: payload.body,
    // The full-colour app icon in the tray. `badge` is the small monochrome glyph
    // Android draws in the status bar; it is silhouetted, so the maskable icon is the
    // closest thing this app has and is better than the browser's default globe.
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    // Read back by notificationclick — the only channel between the two handlers.
    data: { url: payload.url },
    /*
     * THE COLLAPSE KEY. A second notification with the same tag REPLACES the first
     * rather than stacking beside it, which is what stops three employees filing leave
     * before breakfast becoming three identical rows to dismiss one at a time. The
     * server chooses the tags per KIND for exactly that reason (push.service.ts).
     */
    tag: payload.tag,
    /*
     * `renotify` makes a REPLACEMENT alert again — buzz, sound, light — instead of
     * swapping silently. Without it, collapsing by tag would mean the second urgent
     * notice of the day arrives with no signal at all, which is worse than stacking.
     */
    renotify: true,
    // Not `requireInteraction`: a notification that will not go away until it is
    // tapped is an app that thinks it is more important than the phone it is on.
  });

  event.waitUntil(sw.registration.showNotification(payload.title, options));
});

/**
 * The tap.
 *
 * WHAT MAKES THIS WORTH MORE THAN A BADGE. A notification that opens the app somewhere
 * arbitrary has cost somebody a tap and told them to go looking; this lands on the screen
 * that answers it — Requests for the owner, Live for the employee whose leave was decided.
 *
 * FOCUS AN EXISTING WINDOW BEFORE OPENING A NEW ONE. On a phone the installed app is
 * usually already running in the background, and `openWindow` unconditionally would leave
 * two copies of a single-window app. Matched by pathname rather than by identity because
 * a client already sitting on the target screen needs neither a navigation nor a new
 * window — just focus.
 */
sw.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const target = new URL(event.notification.data?.url || '/', sw.location.origin);

  event.waitUntil(
    (async () => {
      const clients = await sw.clients.matchAll({
        type: 'window',
        // Windows that this worker does not yet control — one opened before the worker
        // activated — are still this app's windows, and focusing one beats opening a
        // second copy beside it.
        includeUncontrolled: true,
      });

      for (const client of clients) {
        if (new URL(client.url).pathname === target.pathname) {
          await client.focus();
          return;
        }
      }

      const existing = clients[0];
      if (existing) {
        /*
         * `navigate()` is not implemented everywhere and rejects on a client this worker
         * does not control. Focusing regardless is the honest fallback: the person ends
         * up in the app rather than nowhere, one screen from where the tap promised.
         */
        await existing.focus();
        await existing.navigate(target.href).catch(() => {});
        return;
      }

      await sw.clients.openWindow(target.href);
    })(),
  );
});

/**
 * Requests this worker must not touch, checked in order of how badly it would go wrong.
 *
 * THE API IS THE IMPORTANT ONE. /api/* carries the access token, the refresh exchange, the
 * roster, and the punch itself. A cached attendance response served to the next person to
 * sign in on a shared phone would be a data leak between tenants; a cached punch response
 * would tell somebody they checked in when they did not. Network only, always, no
 * exceptions and no "but GETs are safe".
 *
 * RSC PAYLOADS are the subtle one. Next fetches a React Server Component payload for a
 * client-side navigation, keyed to the build that produced it. Serving a stale one to a
 * newer build is a hydration mismatch that manifests as a blank screen, not as an error.
 */
/**
 * @param {URL} url
 * @param {Request} request
 * @returns {boolean}
 */
function isBypassed(url, request) {
  return (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/sw.js' ||
    url.searchParams.has('_rsc') ||
    request.headers.get('RSC') === '1'
  );
}

/**
 * THE FRONT DOOR — the landing page and the four ways into an account.
 *
 * These are the routes `middleware.ts` governs, and that is exactly why this worker must
 * never answer one from its own cache. Their correct response depends on a COOKIE the
 * cache cannot evaluate: `/` is the marketing page to a signed-out browser and a redirect
 * into the console to a signed-in one, and the two are indistinguishable once stored.
 *
 * THIS WAS THE BUG. `/` is the installed app's `start_url`, so every launch begins here.
 * Every user is signed out exactly once — on their first visit — and that visit cached the
 * landing page under `/`. From then on, any launch where the network did not answer inside
 * NAVIGATION_TIMEOUT_MS was served that copy: the app opened on the marketing page, the
 * middleware never ran because nothing reached the server, and the session was never at
 * fault. On a slow connection it happened every single time.
 *
 * Kept in step with `middleware.ts` by hand, and short enough that it is obvious when it
 * drifts. A route missing from here is cached and can go stale; a route wrongly added
 * merely loses its offline copy.
 */
const FRONT_DOOR = new Set([
  '/',
  '/choose-role',
  '/owner/login',
  '/owner/signup',
  '/employee/login',
  '/employee/signup',
]);

/** @param {URL} url @returns {boolean} */
function isFrontDoor(url) {
  return FRONT_DOOR.has(url.pathname);
}

/**
 * The console this browser was last signed into, as the page recorded it.
 *
 * Read rather than guessed: a worker cannot see the session cookie, and guessing a role
 * would send owners to the staff console and back again.
 */
/** @returns {Promise<string | null>} */
async function readConsoleHome() {
  try {
    const cache = await caches.open(HOME_CACHE);
    const hit = await cache.match(HOME_KEY);
    if (!hit) return null;
    const path = (await hit.text()).trim();
    /*
     * Root-relative and NOT itself a front door — the same shape check the push handler
     * applies to a notification URL, and here it also rules out the one redirect that
     * could loop: a stored '/' would send this straight back into itself.
     */
    return path.startsWith('/') && !FRONT_DOOR.has(path) ? path : null;
  } catch {
    return null;
  }
}

/** Content-hashed build output. The filename changes when the bytes do, so this is safe. */
/** @param {URL} url @returns {boolean} */
function isImmutableAsset(url) {
  return url.pathname.startsWith('/_next/static/');
}

/** The face-recognition weights: ~10MB, unhashed, and rarely changed. */
/** @param {URL} url @returns {boolean} */
function isModel(url) {
  return url.pathname.startsWith('/models/');
}

/** Images and fonts served from public/ — the logo, the icon set. */
/** @param {URL} url @returns {boolean} */
function isStaticAsset(url) {
  return (
    url.pathname.startsWith('/icons/') ||
    /\.(?:png|jpg|jpeg|svg|gif|webp|avif|ico|woff2?)$/i.test(url.pathname)
  );
}

/** Only a real, complete, same-origin 200 is worth storing. */
/** @param {Response} response @returns {boolean} */
function isCacheable(response) {
  return Boolean(response) && response.status === 200 && response.type === 'basic';
}

/**
 * CACHE FIRST — for bytes that cannot change without their URL changing.
 *
 * The models are the exception to that rule and are cached this way anyway, deliberately:
 * they are 10MB and they are on the critical path of the one action the app exists for.
 * Re-downloading them over a mobile connection every time somebody opens the face scanner
 * is a worse failure than serving a superseded model until the cache is version-bumped.
 */
/**
 * @param {Request} request
 * @param {string} cacheName
 * @returns {Promise<Response>}
 */
async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;

  const response = await fetch(request);
  if (isCacheable(response)) await cache.put(request, response.clone());
  return response;
}

/**
 * STALE WHILE REVALIDATE — the cached copy now, a fresh copy for next time.
 *
 * For assets that are neither hashed nor huge: the logo, the icons. A stale logo for one
 * load is not a defect; a blocking round trip for it on every load is.
 */
/**
 * @param {Request} request
 * @param {string} cacheName
 * @returns {Promise<Response>}
 */
async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);

  const network = fetch(request)
    .then((response) => {
      if (isCacheable(response)) void cache.put(request, response.clone());
      return response;
    })
    // Swallowed on purpose: with a cache hit in hand, a failed refresh is not an error the
    // page needs to hear about. Without one, the caller below is already awaiting this.
    .catch(() => undefined);

  if (hit) return hit;

  const response = await network;
  if (response) return response;
  throw new Error('Offline and not cached.');
}

/**
 * The network, or a deadline — whichever answers first.
 *
 * "Waiting for the network" and "there is no network" are indistinguishable to a phone on
 * one bar, and a navigation that hangs for thirty seconds before failing is the single
 * worst thing an installed app can do: it looks broken rather than slow.
 *
 * NO TIMER IN DEV. The race only pays off when there is something to fall back to, and dev
 * caches no pages — so there it can only convert "slow" into "offline". `next dev` compiles
 * a route on demand the first time it is visited, which regularly passes four seconds, so
 * the timer made editing a page and reloading it a reliable way to be told you had no
 * connection while the server was busy compiling the very page you asked for.
 *
 * @param {Promise<Response>} network
 * @returns {Promise<Response>}
 */
function raceTheNetwork(network) {
  if (DEV) return network;
  return Promise.race([
    network,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Network timed out.')), NAVIGATION_TIMEOUT_MS),
    ),
  ]);
}

/**
 * A FRONT-DOOR NAVIGATION — network only, and never stored.
 *
 * The response is not cached, because what is correct here depends on a cookie (see
 * FRONT_DOOR). And when the network cannot answer, the fallback is NOT the offline page:
 * somebody who has signed in on this device has a console sitting in the page cache, and
 * that is where they were going. Sending them there is the difference between an app that
 * opens on a punch button with no signal and one that opens on a marketing page.
 *
 * A REDIRECT rather than serving the console's HTML under `/`: the router would hydrate a
 * page whose markup belongs to a different route, which is a blank screen rather than a
 * wrong one. The redirect re-enters this worker at the console path, where the ordinary
 * network-first rule serves the cached copy.
 *
 * @param {FetchEvent} event
 * @returns {Promise<Response>}
 */
async function frontDoorNavigation(event) {
  try {
    const preloaded = await event.preloadResponse;
    return await raceTheNetwork(preloaded || fetch(event.request));
  } catch {
    const home = await readConsoleHome();
    if (home) return Response.redirect(new URL(home, sw.location.origin).href, 302);

    // Nobody has signed in on this device, so there is no console to fall back to and the
    // landing page is genuinely the right destination — we just cannot reach it.
    const offline = await caches.match(OFFLINE_URL);
    if (offline) return offline;

    return new Response('Offline.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

/**
 * NETWORK FIRST, with a deadline — for pages.
 *
 * A page must be fresh: a cached console screen is somebody's roster from yesterday. But
 * "wait for the network" and "no network" are indistinguishable to a phone with one bar,
 * and a navigation that hangs for thirty seconds before failing is the single worst thing
 * an installed app can do — it looks broken rather than offline.
 *
 * So: race the network against a timer. Whichever answers first wins, and if neither can,
 * fall through to the last copy of this page, then to the offline page.
 */
/**
 * @param {FetchEvent} event
 * @returns {Promise<Response>}
 */
async function pageFromNetworkFirst(event) {
  const cache = await caches.open(PAGE_CACHE);

  try {
    const network = (async () => {
      // The preload response, if activate enabled it — already in flight before this
      // worker woke up. Falls back to a plain fetch where it is unsupported (Safari).
      const preloaded = await event.preloadResponse;
      return preloaded || fetch(event.request);
    })();

    /*
     * NO TIMEOUT IN DEV, and this is a correctness fix rather than a convenience.
     *
     * The race exists to stop a navigation hanging when there is a CACHED PAGE worth
     * falling back to. In dev there is no page cache — see the `DEV ? undefined` below —
     * so the timer cannot fall back to anything: it can only convert "slow" into the
     * offline screen, which then tells the developer their device has no connection.
     *
     * And `next dev` is slow on exactly this path. A route is compiled on demand the
     * first time it is visited, and on a cold cache that regularly passes four seconds
     * — so editing a page and reloading it was a reliable way to be told you were
     * offline while the dev server was busy compiling the very page you asked for.
     */
    /*
     * NO TIMEOUT IN DEV, and this is a correctness fix rather than a convenience.
     *
     * The race exists to stop a navigation hanging when there is a CACHED PAGE worth
     * showing instead. In dev there is no page cache — see the `DEV ? undefined` below —
     * so the timer cannot fall back to anything: it can only convert "slow" into the
     * offline screen, which then tells the developer their device has no connection.
     *
     * And `next dev` is slow on exactly this path. A route is compiled on demand the
     * first time it is visited, and on a cold cache that regularly passes four seconds
     * — so editing a page and reloading it was a reliable way to be told you were
     * offline while the dev server was busy compiling the very page you asked for.
     */
    const response = await raceTheNetwork(network);

    /*
     * The response is cached as a FALLBACK for this exact URL, not as the way it is
     * normally served — the network-first order above means a cached page is only ever
     * reached when the network could not answer.
     *
     * Not in dev. A dev-server page references HMR chunk URLs that stop existing the moment
     * the server restarts, so a stale copy of one is not a degraded page, it is a blank
     * screen — and the developer would have to work out that a cache they did not know was
     * running had served it.
     */
    if (!DEV && isCacheable(response)) void cache.put(event.request, response.clone());
    return response;
  } catch {
    const hit = DEV ? undefined : await cache.match(event.request);
    if (hit) return hit;

    const offline = await caches.match(OFFLINE_URL);
    if (offline) return offline;

    // Precache failed and there is no network. Nothing left to serve, but a worded
    // response beats the browser's own error page, which blames the site.
    return new Response('Offline.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

sw.addEventListener('fetch', (event) => {
  const { request } = event;

  /*
   * Non-GET is never touched. A POST is a punch, a sign-in, a leave decision — replaying
   * one from a cache would duplicate it, and the Cache API cannot store one anyway.
   */
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Cross-origin — Google Maps tiles, anything else. Left entirely alone: those responses
  // are opaque, so caching them stores an unreadable blob against an unbounded quota.
  if (url.origin !== sw.location.origin) return;

  if (isBypassed(url, request)) return;

  if (request.mode === 'navigate') {
    // The front door is decided by a cookie this worker cannot read, so it is never served
    // from cache — see FRONT_DOOR for the launch-on-the-landing-page bug that caused.
    event.respondWith(
      isFrontDoor(url) ? frontDoorNavigation(event) : pageFromNetworkFirst(event),
    );
    return;
  }

  /*
   * DEV STOPS HERE. Navigations above are handled — that is a real fetch handler, which is
   * all Chrome's installability check asks for, and it keeps the offline page working — but
   * no asset is read from or written to a cache. `next dev` serves HMR chunks from stable
   * URLs, and the cache-first rules below would pin a developer to a stale build.
   */
  if (DEV) return;

  if (isImmutableAsset(url)) {
    event.respondWith(cacheFirst(request, ASSET_CACHE));
    return;
  }

  if (isModel(url)) {
    event.respondWith(cacheFirst(request, MODEL_CACHE));
    return;
  }

  if (isStaticAsset(url)) {
    event.respondWith(staleWhileRevalidate(request, ASSET_CACHE));
  }

  // Anything else falls through to the network untouched, which is the correct default
  // for a rule set this small: an unrecognised request is one nobody has reasoned about.
});

/**
 * The service worker.
 *
 * Two jobs, and only two. It is the technical precondition for Chrome offering to install
 * the app at all — no worker with a fetch handler, no install prompt on Android, Windows
 * or macOS — and it is what makes the installed app open to something other than the
 * dinosaur when the phone is on a factory floor with no signal.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: queue writes. A punch that happens offline is not
 * held here. The API owns that queue (apps/api/src/offline/) and it is durable, ordered
 * and replayed by a worker on the server — a copy of it in a browser cache would be a
 * SECOND source of truth for attendance, with no way to reconcile the two when a phone
 * that was offline for a day finally reconnects. Offline here means the app opens and
 * says so; it does not mean the app quietly accepts a punch it may never deliver.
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
const VERSION = 'v3';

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

const SHELL_CACHE = `la-shell-${VERSION}`;
const PAGE_CACHE = `la-pages-${VERSION}`;
const ASSET_CACHE = `la-assets-${VERSION}`;
const MODEL_CACHE = `la-models-${VERSION}`;
const CURRENT = new Set([SHELL_CACHE, PAGE_CACHE, ASSET_CACHE, MODEL_CACHE]);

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
      .then((cache) => cache.addAll(PRECACHE))
      /*
       * ACTIVATE IMMEDIATELY rather than waiting for every tab to close.
       *
       * The default is to sit in "waiting" until the last controlled tab is gone, which on
       * a phone where the app is never fully closed can be weeks. That is the right default
       * for a worker that precaches a whole app shell — swapping it under a running page
       * would leave the page's HTML and its chunks from different builds. It is safe here
       * because this worker precaches no HTML and no /_next/ asset: a page already open
       * keeps talking to the network exactly as before.
       */
      .then(() => sw.skipWaiting()),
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
    const response = DEV
      ? await network
      : await Promise.race([
          network,
          new Promise((_, reject) =>
            setTimeout(
              () => reject(new Error('Network timed out.')),
              NAVIGATION_TIMEOUT_MS,
            ),
          ),
        ]);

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
    event.respondWith(pageFromNetworkFirst(event));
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

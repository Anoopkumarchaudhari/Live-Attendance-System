import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The service worker's routing rules, run as the real file.
 *
 * WHY THIS IS TESTED AT ALL, when almost nothing else in the browser layer is. A service
 * worker sits between every request this app makes and the network, it is invisible when
 * it is wrong, and it is STICKY — a bad rule shipped to a phone keeps being applied from
 * the device's own cache until a new worker replaces it. There is no "just reload".
 *
 * The rule that must never break is the API bypass. /api/* carries the access token, the
 * refresh exchange, the roster and the punch itself; a cached response served to the next
 * person to sign in on a shared phone would be one tenant's attendance shown to another.
 * That is a one-line mistake to make and it produces no error when made.
 *
 * HOW. public/sw.js is a classic worker script — no imports, no bundler — so it can be run
 * verbatim in a stubbed worker global and driven with synthetic events. Testing the real
 * file rather than a copy of its logic is the whole point: a test against a re-implemented
 * predicate would pass while the shipped file said something else.
 */

const SW_SOURCE = readFileSync(join(__dirname, '..', 'public', 'sw.js'), 'utf8');

const ORIGIN = 'https://attendance.example.com';

/** A Response stub. The real one cannot be given `type: 'basic'`, which sw.js checks. */
class FakeResponse {
  status: number;
  type: string;
  body: string;

  constructor(body = '', init: { status?: number; type?: string } = {}) {
    this.body = body;
    this.status = init.status ?? 200;
    // 'basic' is what a same-origin fetch produces, and what sw.js requires before it
    // will store anything.
    this.type = init.type ?? 'basic';
  }

  clone() {
    return new FakeResponse(this.body, { status: this.status, type: this.type });
  }

  /** The console-home entry is stored as a plain text body and read back with .text(). */
  async text() {
    return this.body;
  }

  /** Used by the front-door fallback to send a launch to the cached console instead. */
  static redirect(url: string, status = 302) {
    const response = new FakeResponse('', { status });
    (response as FakeResponse & { url?: string }).url = url;
    return response;
  }
}

/** A Cache stub keyed on request URL, which is what the real one does for GETs. */
class FakeCache {
  store = new Map<string, FakeResponse>();

  async match(request: { url: string } | string) {
    return this.store.get(typeof request === 'string' ? request : request.url);
  }

  async put(request: { url: string } | string, response: FakeResponse) {
    this.store.set(typeof request === 'string' ? request : request.url, response);
  }

  async addAll(urls: string[]) {
    for (const url of urls) this.store.set(url, new FakeResponse(url));
  }
}

interface Harness {
  handlers: Map<string, (event: unknown) => void>;
  caches: Map<string, FakeCache>;
  fetchMock: ReturnType<typeof vi.fn>;
  skipWaiting: ReturnType<typeof vi.fn>;
  /** Dispatches a fetch event and reports whether the worker took the request over. */
  request(init: {
    url: string;
    method?: string;
    mode?: string;
    headers?: Record<string, string>;
  }): Promise<{ handled: boolean; response?: FakeResponse }>;
  waitUntil(name: 'install' | 'activate'): Promise<void>;
  /** Looks a URL up across every cache, the way `caches.match` does. */
  match(url: string): Promise<FakeResponse | undefined>;
}

function boot({ dev = false } = {}): Harness {
  const handlers = new Map<string, (event: unknown) => void>();
  const cacheStore = new Map<string, FakeCache>();
  const fetchMock = vi.fn(async (request: { url: string }) => new FakeResponse(request.url));
  const skipWaiting = vi.fn(async () => {});

  const cachesApi = {
    async open(name: string) {
      let cache = cacheStore.get(name);
      if (!cache) {
        cache = new FakeCache();
        cacheStore.set(name, cache);
      }
      return cache;
    },
    async keys() {
      return [...cacheStore.keys()];
    },
    async delete(name: string) {
      return cacheStore.delete(name);
    },
    async match(url: string) {
      for (const cache of cacheStore.values()) {
        const hit = await cache.match(url);
        if (hit) return hit;
      }
      return undefined;
    },
  };

  const self = {
    addEventListener: (type: string, handler: (event: unknown) => void) =>
      handlers.set(type, handler),
    /*
     * `href` matters as much as `origin`: the worker reads its own query string to decide
     * whether it is running against `next dev`. Registering as /sw.js?dev is what turns the
     * caching off — see the DEV constant in public/sw.js.
     */
    location: { origin: ORIGIN, href: `${ORIGIN}/sw.js${dev ? '?dev' : ''}` },
    registration: { navigationPreload: { enable: async () => {} } },
    clients: { claim: async () => {} },
    skipWaiting,
  };

  const context = createContext({
    self,
    caches: cachesApi,
    fetch: fetchMock,
    Response: FakeResponse,
    URL,
    setTimeout,
    clearTimeout,
    console,
  });

  runInContext(SW_SOURCE, context);

  /** Runs a lifecycle handler and awaits whatever it passed to waitUntil. */
  const waitUntil = async (name: 'install' | 'activate') => {
    let pending: Promise<unknown> = Promise.resolve();
    handlers.get(name)?.({ waitUntil: (promise: Promise<unknown>) => (pending = promise) });
    await pending;
  };

  const request: Harness['request'] = async ({ url, method = 'GET', mode = 'cors', headers = {} }) => {
    let responded: Promise<FakeResponse> | undefined;

    const event = {
      request: {
        url,
        method,
        mode,
        headers: { get: (key: string) => headers[key] ?? headers[key.toLowerCase()] ?? null },
      },
      preloadResponse: Promise.resolve(undefined),
      respondWith: (promise: Promise<FakeResponse>) => {
        responded = promise;
      },
    };

    handlers.get('fetch')?.(event);

    // No respondWith means the worker declined the request and the browser goes to the
    // network itself — which for /api is the entire point.
    if (!responded) return { handled: false };
    return { handled: true, response: await responded };
  };

  return {
    handlers,
    caches: cacheStore,
    fetchMock,
    skipWaiting,
    request,
    waitUntil,
    match: (url: string) => cachesApi.match(url),
  };
}

describe('service worker lifecycle', () => {
  let sw: Harness;

  beforeEach(async () => {
    sw = boot();
    await sw.waitUntil('install');
  });

  it('precaches the offline page and the icons it references', async () => {
    expect(await sw.match('/offline.html')).toBeDefined();
    // The offline page shows this icon. Precaching the page but not its image would render
    // a broken image at the one moment nothing can be fetched.
    expect(await sw.match('/icons/icon-192.png')).toBeDefined();
  });

  it('waits to be asked rather than activating under every open tab', () => {
    // Activation reloads every controlled page (useServiceWorker reacts to
    // controllerchange), so a worker that skipped waiting at install reloaded the whole
    // fleet mid-form on every deploy. The page offers "Update now" and sends SKIP_WAITING.
    expect(sw.skipWaiting).not.toHaveBeenCalled();
  });

  it('deletes caches from previous versions and keeps its own', async () => {
    sw.caches.set('la-pages-v0', new FakeCache());
    // Something else on the origin. Not ours to delete.
    sw.caches.set('some-other-cache', new FakeCache());

    await sw.waitUntil('activate');

    expect(sw.caches.has('la-pages-v0')).toBe(false);
    expect(sw.caches.has('some-other-cache')).toBe(true);
    expect([...sw.caches.keys()].some((name) => name.startsWith('la-shell-'))).toBe(true);
  });

  it('hands over when the app asks it to', async () => {
    sw.skipWaiting.mockClear();
    sw.handlers.get('message')?.({ data: { type: 'SKIP_WAITING' } });
    expect(sw.skipWaiting).toHaveBeenCalled();

    sw.skipWaiting.mockClear();
    sw.handlers.get('message')?.({ data: { type: 'something-else' } });
    expect(sw.skipWaiting).not.toHaveBeenCalled();
  });
});

describe('what the service worker refuses to touch', () => {
  let sw: Harness;

  beforeEach(async () => {
    sw = boot();
    await sw.waitUntil('install');
  });

  /**
   * THE ONE THAT MATTERS. Every /api path, including the ones that look harmless, goes
   * straight to the network with no cache read and no cache write.
   */
  it('never handles an API request', async () => {
    const paths = [
      '/api/auth/me',
      '/api/auth/refresh',
      '/api/sync/status',
      '/api/owner/employees',
      '/api/attendance/today',
    ];

    for (const path of paths) {
      const result = await sw.request({ url: `${ORIGIN}${path}` });
      expect(result.handled, `${path} must not be handled by the worker`).toBe(false);
    }

    for (const cache of sw.caches.values()) {
      const cached = [...cache.store.keys()].filter((url) => url.includes('/api/'));
      expect(cached, 'no API response may ever be stored').toEqual([]);
    }
  });

  it('never handles a write, whatever the URL', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const result = await sw.request({ url: `${ORIGIN}/employee/live`, method, mode: 'navigate' });
      expect(result.handled).toBe(false);
    }
  });

  /**
   * An RSC payload is keyed to the build that produced it. Serving a stale one to a newer
   * build is a hydration mismatch, which shows up as a blank screen rather than an error.
   */
  it('never handles a React Server Component payload', async () => {
    expect((await sw.request({ url: `${ORIGIN}/owner/salary?_rsc=1a2b3c` })).handled).toBe(false);
    expect(
      (await sw.request({ url: `${ORIGIN}/owner/salary`, headers: { RSC: '1' } })).handled,
    ).toBe(false);
  });

  it('leaves cross-origin requests alone', async () => {
    const result = await sw.request({ url: 'https://maps.googleapis.com/maps/api/js?key=x' });
    expect(result.handled).toBe(false);
  });

  it('does not intercept itself', async () => {
    expect((await sw.request({ url: `${ORIGIN}/sw.js` })).handled).toBe(false);
  });
});

describe('what the service worker caches', () => {
  let sw: Harness;

  beforeEach(async () => {
    sw = boot();
    await sw.waitUntil('install');
  });

  it('serves hashed build output from cache on the second request', async () => {
    const url = `${ORIGIN}/_next/static/chunks/8b9e9954-567ebab5db635b9e.js`;

    await sw.request({ url });
    expect(sw.fetchMock).toHaveBeenCalledTimes(1);

    const second = await sw.request({ url });
    expect(second.handled).toBe(true);
    // Cache-first: no second network request. The filename carries a content hash, so the
    // bytes behind it can never change.
    expect(sw.fetchMock).toHaveBeenCalledTimes(1);
  });

  /**
   * The face weights are ~10MB and sit on the critical path of the one action the app
   * exists for. Re-downloading them over mobile data every time somebody opens the scanner
   * is the failure this rule prevents.
   */
  it('keeps the face models', async () => {
    const url = `${ORIGIN}/models/faceres.bin`;

    await sw.request({ url });
    await sw.request({ url });

    expect(sw.fetchMock).toHaveBeenCalledTimes(1);
    expect([...sw.caches.keys()].some((name) => name.startsWith('la-models-'))).toBe(true);
  });

  it('refuses to store anything that is not a clean same-origin 200', async () => {
    sw.fetchMock.mockResolvedValueOnce(new FakeResponse('', { status: 404 }));
    await sw.request({ url: `${ORIGIN}/_next/static/chunks/missing.js` });

    sw.fetchMock.mockResolvedValueOnce(new FakeResponse('', { type: 'opaque' }));
    await sw.request({ url: `${ORIGIN}/_next/static/chunks/opaque.js` });

    for (const cache of sw.caches.values()) {
      expect([...cache.store.keys()]).not.toContain(`${ORIGIN}/_next/static/chunks/missing.js`);
      expect([...cache.store.keys()]).not.toContain(`${ORIGIN}/_next/static/chunks/opaque.js`);
    }
  });
});

/**
 * The dev build of the worker.
 *
 * It exists for ONE reason that is not obvious from the code: Chrome will not offer to
 * install a site unless a service worker with a fetch handler is controlling it. Skipping
 * registration under `next dev` — which is what this used to do — meant the Install button
 * had nothing to prompt with on localhost and silently degraded to manual instructions, for
 * the only person who ever runs the dev server.
 *
 * So it must keep a real fetch handler while touching none of the caches that would pin a
 * developer to a stale HMR chunk. Both halves are asserted here, because getting either
 * wrong is invisible: too much caching looks like "my edits do nothing", too little looks
 * like "the install button is broken".
 */
describe('the worker under next dev', () => {
  let sw: Harness;

  beforeEach(async () => {
    sw = boot({ dev: true });
    await sw.waitUntil('install');
  });

  it('still answers navigations, which is what makes the app installable', async () => {
    const result = await sw.request({ url: `${ORIGIN}/employee/live`, mode: 'navigate' });
    expect(result.handled).toBe(true);
  });

  it('caches no build output, so hot module replacement is untouched', async () => {
    const chunk = `${ORIGIN}/_next/static/chunks/app/page.js`;

    const first = await sw.request({ url: chunk });
    expect(first.handled, 'dev must leave /_next/static entirely to the network').toBe(false);

    // And nothing was written behind its back, so a later production run cannot inherit a
    // dev chunk under a URL that now means something else.
    for (const cache of sw.caches.values()) {
      expect([...cache.store.keys()]).not.toContain(chunk);
    }
  });

  it('caches no pages either — a dev page references chunks that die with the server', async () => {
    const url = `${ORIGIN}/owner/dashboard`;
    await sw.request({ url, mode: 'navigate' });

    for (const cache of sw.caches.values()) {
      expect([...cache.store.keys()]).not.toContain(url);
    }
  });

  it('still shows the offline page, so that path stays testable in dev', async () => {
    sw.fetchMock.mockRejectedValueOnce(new Error('Failed to fetch'));
    const result = await sw.request({ url: `${ORIGIN}/employee/live`, mode: 'navigate' });
    expect(result.response?.body).toBe('/offline.html');
  });
});

describe('navigating with no network', () => {
  let sw: Harness;

  beforeEach(async () => {
    sw = boot();
    await sw.waitUntil('install');
  });

  it('prefers the network for a page, so a roster is never yesterday’s', async () => {
    const url = `${ORIGIN}/owner/live`;

    const first = await sw.request({ url, mode: 'navigate' });
    expect(first.response?.body).toBe(url);

    // Second visit still hits the network even though the first is now cached — the cached
    // copy exists only as a fallback.
    await sw.request({ url, mode: 'navigate' });
    expect(sw.fetchMock).toHaveBeenCalledTimes(2);
  });

  it('falls back to the last copy of that page when the network is gone', async () => {
    const url = `${ORIGIN}/employee/live`;
    await sw.request({ url, mode: 'navigate' });

    sw.fetchMock.mockRejectedValueOnce(new Error('Failed to fetch'));
    const offline = await sw.request({ url, mode: 'navigate' });

    expect(offline.response?.body).toBe(url);
  });

  /**
   * A cold navigation with nothing cached — somebody tapping the installed icon on a page
   * they have never opened, with no signal. The browser's own error page blames the site;
   * the offline page explains, and says whether the punch they just made counted.
   */
  it('serves the offline page for a page it has never seen', async () => {
    sw.fetchMock.mockRejectedValueOnce(new Error('Failed to fetch'));

    const result = await sw.request({ url: `${ORIGIN}/employee/salary`, mode: 'navigate' });

    expect(result.handled).toBe(true);
    expect(result.response?.body).toBe('/offline.html');
  });
});

/**
 * A navigation that is SLOW is not a navigation that FAILED.
 *
 * The worker races the network against a four-second timer so a page never hangs when
 * there is a cached copy worth showing instead. In dev there is no page cache, so that
 * timer has nothing to fall back TO — it can only turn a slow response into the offline
 * screen, which then tells a developer with a working connection that their device has
 * none. `next dev` compiles a route the first time it is asked for, and on a cold cache
 * that regularly runs past four seconds, so this fired on exactly the reload that
 * followed an edit.
 *
 * Fake timers are installed BEFORE boot() deliberately: the worker's sandbox captures
 * `setTimeout` when the context is created, so a later swap would leave the real one in
 * the race and the test would take four real seconds to find out.
 */
describe('a slow navigation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A fetch that answers only after `ms` of fake time. */
  const slowFetch = (sw: Harness, ms: number) =>
    sw.fetchMock.mockImplementationOnce(
      (request: { url: string }) =>
        new Promise((resolve) => {
          setTimeout(() => resolve(new FakeResponse(request.url)), ms);
        }),
    );

  it('is waited for in dev rather than reported as being offline', async () => {
    const sw = boot({ dev: true });
    await sw.waitUntil('install');

    const url = `${ORIGIN}/employee/attendance`;
    slowFetch(sw, 10_000);

    const pending = sw.request({ url, mode: 'navigate' });
    await vi.advanceTimersByTimeAsync(10_000);

    // The page itself, ten seconds late. Not the offline screen four seconds early.
    expect((await pending).response?.body).toBe(url);
  });

  it('still falls back in production, where the timer has a cache to fall back to', async () => {
    const sw = boot();
    await sw.waitUntil('install');

    const url = `${ORIGIN}/employee/live`;

    // Seed the page cache with a good copy, which is the case the race exists for.
    await sw.request({ url, mode: 'navigate' });

    slowFetch(sw, 30_000);
    const pending = sw.request({ url, mode: 'navigate' });
    await vi.advanceTimersByTimeAsync(30_000);

    // The last copy of this page rather than a thirty-second wait for the live one.
    expect((await pending).response?.body).toBe(url);
    expect(sw.fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reaches the offline page in production when it has never seen the page', async () => {
    const sw = boot();
    await sw.waitUntil('install');

    slowFetch(sw, 30_000);
    const pending = sw.request({ url: `${ORIGIN}/owner/salary`, mode: 'navigate' });
    await vi.advanceTimersByTimeAsync(30_000);

    expect((await pending).response?.body).toBe('/offline.html');
  });
});

/**
 * THE LANDING-PAGE BUG, and why it is worth this many assertions.
 *
 * The installed app's `start_url` is `/`, and `middleware.ts` turns that into the right
 * console by reading the session hint cookie. That works — until this worker answers the
 * navigation from its own cache, at which point nothing reaches the server and the
 * middleware never runs. What the cache held for `/` was the LANDING PAGE, because that is
 * what `/` returns to a signed-out browser and every user is signed out exactly once: on
 * the visit before their first sign-in.
 *
 * So on a slow connection the app opened on the marketing page every single time, with a
 * perfectly good session and a perfectly good cookie. It looked like a session bug and no
 * amount of fixing the session could reach it.
 */
describe('the front door, which a cookie decides and this worker cannot read', () => {
  let sw: Harness;

  beforeEach(async () => {
    sw = boot();
    await sw.waitUntil('install');
    await sw.waitUntil('activate');
  });

  /** Records a console home the way lib/consoleHome.ts does from the page. */
  const rememberHome = async (path: string) => {
    // The page writes this, so the cache exists before the worker ever opens it. The
    // harness exposes the raw store, which `caches.open` inside the worker reads back.
    let cache = sw.caches.get('la-home');
    if (!cache) {
      cache = new FakeCache();
      sw.caches.set('la-home', cache);
    }
    await cache.put('/__console-home', new FakeResponse(path));
  };

  it('NEVER stores the landing page, however many times it is fetched', async () => {
    for (let i = 0; i < 3; i += 1) {
      await sw.request({ url: `${ORIGIN}/`, mode: 'navigate' });
    }
    // The exact entry that used to be served on every slow launch.
    expect(await sw.match(`${ORIGIN}/`)).toBeUndefined();
  });

  it('never stores a sign-in page either — it is a cookie decision too', async () => {
    for (const path of ['/choose-role', '/employee/login', '/owner/login']) {
      await sw.request({ url: `${ORIGIN}${path}`, mode: 'navigate' });
      expect(await sw.match(`${ORIGIN}${path}`)).toBeUndefined();
    }
  });

  it('sends a launch that cannot reach the network to the console, not the landing page', async () => {
    await rememberHome('/employee/live');
    sw.fetchMock.mockRejectedValueOnce(new Error('offline'));

    const { response } = await sw.request({ url: `${ORIGIN}/`, mode: 'navigate' });

    // A redirect rather than the console's HTML served under `/`: the router would
    // otherwise hydrate markup belonging to a different route.
    expect(response?.status).toBe(302);
    expect((response as unknown as { url: string }).url).toBe(`${ORIGIN}/employee/live`);
  });

  it('sends an owner to the owner console, not a guessed one', async () => {
    await rememberHome('/owner/live');
    sw.fetchMock.mockRejectedValueOnce(new Error('offline'));

    const { response } = await sw.request({ url: `${ORIGIN}/`, mode: 'navigate' });
    expect((response as unknown as { url: string }).url).toBe(`${ORIGIN}/owner/live`);
  });

  it('falls back to the offline page when nobody has signed in on this device', async () => {
    // No console home recorded, so the landing page genuinely IS the right destination —
    // we simply cannot reach it, and saying so beats redirecting somewhere arbitrary.
    sw.fetchMock.mockRejectedValueOnce(new Error('offline'));

    const { response } = await sw.request({ url: `${ORIGIN}/`, mode: 'navigate' });
    expect(response?.body).toBe('/offline.html');
  });

  it('refuses a stored home that would redirect to itself', async () => {
    // A '/' in there would bounce the front door straight back into this handler.
    await rememberHome('/');
    sw.fetchMock.mockRejectedValueOnce(new Error('offline'));

    const { response } = await sw.request({ url: `${ORIGIN}/`, mode: 'navigate' });
    expect(response?.body).toBe('/offline.html');
  });

  it('refuses a stored home pointing off-origin', async () => {
    await rememberHome('https://example.com/phish');
    sw.fetchMock.mockRejectedValueOnce(new Error('offline'));

    const { response } = await sw.request({ url: `${ORIGIN}/`, mode: 'navigate' });
    expect(response?.body).toBe('/offline.html');
  });

  it('keeps the console home across a worker update, unlike every other cache', async () => {
    await rememberHome('/employee/live');
    // A version bump sweeps la-* caches; this one describes the PERSON, not the worker,
    // and losing it would cost one landing-page launch after every deploy.
    await sw.waitUntil('activate');
    expect(sw.caches.has('la-home')).toBe(true);
  });

  it('still prefers the network when there is one', async () => {
    await rememberHome('/employee/live');
    const { response } = await sw.request({ url: `${ORIGIN}/`, mode: 'navigate' });
    // The signed-out case has to keep working: a real landing page, freshly fetched.
    expect(response?.body).toBe(`${ORIGIN}/`);
  });
});

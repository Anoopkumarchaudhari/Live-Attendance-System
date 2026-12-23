import type { NextConfig } from 'next';
// Order matters and is load-bearing: loadRootEnv populates process.env from the
// monorepo root .env, then lib/env validates it. ES module side effects run in
// import order, so swapping these two lines makes every key look missing.
import './lib/loadRootEnv';
import './lib/env';

/**
 * Importing lib/env here is deliberate: it runs the Zod validation during `next
 * build` and `next dev` startup, so a missing key fails the build rather than the
 * first request that happens to read it.
 */
const config: NextConfig = {
  reactStrictMode: true,
  /**
   * `next dev` only. By default it throws a compiled page away after a minute unused and
   * keeps just a handful, so going back to any console screen recompiled it (measured: 0.07 s
   * warm, 1.1 s after 75 s idle). Keep every screen compiled for an hour instead. No effect
   * on `next build` / production.
   */
  onDemandEntries: { maxInactiveAge: 60 * 60 * 1000, pagesBufferLength: 100 },
  transpilePackages: ['@liveattendance/shared'],
  poweredByHeader: false,
  // Catches a link to a route that does not exist at build time rather than as a 404
  // in front of a user.
  typedRoutes: true,

  /**
   * @liveattendance/shared is consumed straight from TypeScript source, and its
   * internal imports carry `.js` extensions — required by NodeNext, which is what the
   * API compiles with. The bundler has to be told that `./schemas/common.js` means
   * `./schemas/common.ts`, or every one of them fails to resolve.
   *
   * The alternative — dropping the extensions — would break the API's own build, and
   * pre-building shared to dist would put a compile step between editing a schema and
   * seeing it in the browser.
   */
  /**
   * The API, served from the web app's OWN ORIGIN.
   *
   * `/api/*` is proxied to the API process instead of the browser calling it directly.
   * That is what makes the app reachable through a single tunnel or a single LAN
   * address, and it removes three separate failures at once:
   *
   *   - MIXED CONTENT. A page served over https cannot call http://localhost:4000.
   *     Same-origin means the request inherits the page's scheme.
   *   - CORS. There is no cross-origin request left to allow.
   *   - THE REFRESH COOKIE. It is SameSite=Strict, so between two different hostnames
   *     the browser would never send it — login would look like it worked and every
   *     session restore afterwards would fail.
   *
   * The API still listens on its own port; this only changes who the BROWSER talks to.
   * Set NEXT_PUBLIC_API_URL to an absolute URL to bypass this and call it directly.
   */
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `http://127.0.0.1:${process.env.API_PORT ?? '4000'}/api/:path*`,
      },
    ];
  },

  /**
   * THE SERVICE WORKER MUST NOT BE CACHED, and this is the one header that can strand a
   * fleet of installed phones on an old build.
   *
   * sw.js is a static file under public/, so by default it is served the way every other
   * static file is — cacheable. A browser holding a cached copy never re-fetches it, never
   * notices the bytes changed, and therefore never installs the new worker. The update
   * mechanism in useServiceWorker.ts is built entirely on the browser byte-comparing this
   * file, and a cached response defeats all of it. Nobody sees a symptom: the app keeps
   * working, on last month's code, indefinitely.
   *
   * Browsers do cap service-worker script caching at 24 hours regardless, so the worst case
   * without this is a day's delay rather than forever — but a day is still a day, and the
   * cap is a safety net rather than a guarantee.
   *
   * The same applies to the offline page and the manifest for weaker reasons: both are
   * small, both are read at moments when being stale is confusing, and neither is on a hot
   * path where a revalidation round trip costs anything.
   */
  async headers() {
    const noStore = {
      key: 'Cache-Control',
      value: 'public, max-age=0, must-revalidate',
    };

    return [
      {
        source: '/sw.js',
        headers: [
          noStore,
          /**
           * Lets a worker served from /sw.js control the whole origin. It already can —
           * scope defaults to the script's own directory, which for a root-level file is
           * '/' — but stating it means moving the file later fails loudly at registration
           * rather than silently narrowing what the worker sees.
           */
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
      { source: '/offline.html', headers: [noStore] },
      { source: '/manifest.webmanifest', headers: [noStore] },
    ];
  },

  webpack(webpackConfig, { isServer }) {
    webpackConfig.resolve.extensionAlias = {
      ...webpackConfig.resolve.extensionAlias,
      '.js': ['.ts', '.tsx', '.js'],
    };

    /**
     * The face engine is a BROWSER-ONLY dependency, and the server build must not
     * follow it.
     *
     * @vladmandic/human publishes `node` and `import` as export CONDITIONS rather than
     * subpaths, so there is no specifier that names the browser file. During the server
     * compile webpack picks the `node` condition, which is a build requiring the native
     * `@tensorflow/tfjs-node` addon — absent here, and pointless in a bundle that never
     * runs it. The import is inside a client-only component, so on the server the
     * module is replaced with `false` (an empty module) and nothing tries to resolve
     * the addon. The browser build resolves normally and gets the ESM bundle.
     */
    if (isServer) {
      webpackConfig.resolve.alias = {
        ...webpackConfig.resolve.alias,
        '@vladmandic/human': false,
      };
    }

    return webpackConfig;
  },
};

export default config;

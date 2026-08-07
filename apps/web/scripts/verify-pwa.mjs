/**
 * Is the deployed app actually installable?
 *
 * Everything below is checked against a RUNNING SERVER, because most of the ways this
 * feature breaks are deployment failures rather than code failures: a reverse proxy that
 * caches /sw.js, a static handler that never serves public/, an origin on plain http. None
 * of those show up in a unit test or a build, and all of them present the same way to a
 * user — the install option simply never appears, with no error anywhere.
 *
 * The rules Chrome gates installability on are few and specific, so this checks exactly
 * them, and says plainly which parts need a real device instead.
 *
 * Usage: node scripts/verify-pwa.mjs [baseUrl]
 *
 *   node scripts/verify-pwa.mjs                        # http://127.0.0.1:3000
 *   node scripts/verify-pwa.mjs https://your-host.com  # a real deployment
 */

const base = (process.argv[2] ?? 'http://127.0.0.1:3000').replace(/\/$/, '');

const failures = [];
const warnings = [];
const notes = [];

const check = (condition, message) => {
  if (!condition) failures.push(message);
};

async function get(path) {
  try {
    const response = await fetch(`${base}${path}`, { redirect: 'manual' });
    return { ok: response.ok, status: response.status, headers: response.headers, response };
  } catch (error) {
    failures.push(`${path} could not be fetched: ${error.message}`);
    return null;
  }
}

// ── The manifest ──────────────────────────────────────────────────────────────

const manifestResult = await get('/manifest.webmanifest');
let manifest = null;

if (manifestResult) {
  check(manifestResult.ok, `/manifest.webmanifest returned ${manifestResult.status}`);

  /*
   * The content type is not cosmetic. A manifest served as text/plain or text/html is
   * fetched successfully and then IGNORED, so the page looks fine and never becomes
   * installable — the single most confusing way this can fail.
   */
  const type = manifestResult.headers.get('content-type') ?? '';
  check(
    type.includes('application/manifest+json') || type.includes('application/json'),
    `The manifest is served as "${type}". Browsers ignore a manifest that is not application/manifest+json.`,
  );

  try {
    manifest = await manifestResult.response.json();
  } catch {
    failures.push('The manifest is not valid JSON.');
  }
}

if (manifest) {
  check(Boolean(manifest.name), 'The manifest has no name.');
  check(Boolean(manifest.short_name), 'The manifest has no short_name — the home-screen label.');
  check(Boolean(manifest.start_url), 'The manifest has no start_url.');
  check(
    ['standalone', 'fullscreen', 'minimal-ui'].includes(manifest.display),
    `display is "${manifest.display}". Chrome will not install an app that opens as a browser tab.`,
  );
  check(
    /^#[0-9a-f]{6}$/i.test(manifest.theme_color ?? ''),
    'theme_color is missing or not a hex colour — the status bar will not match the app.',
  );
  check(
    /^#[0-9a-f]{6}$/i.test(manifest.background_color ?? ''),
    'background_color is missing — Android will paint a white splash screen.',
  );

  const icons = manifest.icons ?? [];
  const sized = (size, purpose) =>
    icons.filter(
      (icon) =>
        icon.sizes?.split(' ').includes(`${size}x${size}`) &&
        (icon.purpose ?? 'any').split(' ').includes(purpose),
    );

  // 192 is Chrome's floor; without it there is no install prompt at all.
  check(sized(192, 'any').length > 0, 'No 192x192 icon with purpose "any". Chrome requires one.');
  check(sized(512, 'any').length > 0, 'No 512x512 icon with purpose "any". The splash will be blank.');

  if (sized(512, 'maskable').length === 0) {
    warnings.push(
      'No maskable icon. Android launchers will crop the transparent icon to a circle and ' +
        'may clip the mark. Run: node scripts/generate-pwa-icons.mjs',
    );
  }

  // Every icon must actually exist. A 404 here disqualifies the whole manifest silently.
  for (const icon of icons) {
    const result = await get(icon.src);
    if (result) {
      check(result.ok, `The manifest lists ${icon.src}, which returns ${result.status}.`);
      const iconType = result.headers.get('content-type') ?? '';
      check(iconType.startsWith('image/'), `${icon.src} is served as "${iconType}", not an image.`);
    }
  }
}

// ── The service worker ────────────────────────────────────────────────────────

const sw = await get('/sw.js');

if (sw) {
  check(sw.ok, `/sw.js returned ${sw.status}. Without a service worker there is no install prompt.`);

  const type = sw.headers.get('content-type') ?? '';
  check(
    type.includes('javascript'),
    `/sw.js is served as "${type}". Browsers refuse to register a worker that is not JavaScript.`,
  );

  /*
   * THE ONE THAT STRANDS A FLEET. Updates work by the browser byte-comparing this file; a
   * cached copy is never re-fetched, so the difference is never seen and every installed
   * device stays on the version it has. Nothing appears broken — it is simply frozen.
   *
   * This is a WARNING rather than a failure because browsers cap worker-script caching at
   * 24 hours regardless, so the worst case is a day's delay. A day is still a day.
   */
  const cacheControl = sw.headers.get('cache-control') ?? '';
  const revalidates = /no-cache|no-store|must-revalidate|max-age=0/.test(cacheControl);
  if (!revalidates) {
    warnings.push(
      `/sw.js is served with "Cache-Control: ${cacheControl || '(none)'}". It must revalidate, ` +
        'or installed devices will not pick up new versions. Check for a proxy or CDN ' +
        'overriding the app’s own header.',
    );
  }

  const source = await sw.response.text();
  /*
   * A worker with no fetch handler registers fine and does not count towards
   * installability — Chrome specifically requires a fetch handler to exist.
   */
  check(
    /addEventListener\(\s*['"]fetch['"]/.test(source),
    '/sw.js has no fetch handler. Chrome does not treat a worker without one as installable.',
  );
}

const offline = await get('/offline.html');
if (offline) {
  check(offline.ok, `/offline.html returned ${offline.status}. The worker precaches it, and a 404 ` +
    'makes the whole install step fail — so no offline behaviour AND no install prompt.');
}

// ── The document ──────────────────────────────────────────────────────────────

const home = await get('/');
if (home?.ok) {
  const html = await home.response.text();

  check(
    /<link[^>]+rel="manifest"/.test(html),
    'The page has no <link rel="manifest">, so nothing points at the manifest.',
  );
  check(
    /<meta[^>]+name="theme-color"/.test(html),
    'The page has no theme-color meta tag — iOS reads this one rather than the manifest.',
  );
  check(
    /<link[^>]+rel="apple-touch-icon"/.test(html),
    'The page has no apple-touch-icon. iOS ignores the manifest icons entirely, so an ' +
      'iPhone install would get a screenshot of the page as its icon.',
  );
  check(
    /<meta[^>]+name="apple-mobile-web-app-capable"[^>]+content="yes"/.test(html),
    'apple-mobile-web-app-capable is missing. On iOS below 17.4 the home-screen icon will ' +
      'open a Safari tab instead of a full-screen app.',
  );
  check(
    /viewport-fit=cover/.test(html),
    'The viewport is missing viewport-fit=cover, so an installed app will letterbox around ' +
      'the iPhone notch.',
  );
}

const installPage = await get('/install');
if (installPage) {
  check(
    installPage.status === 200,
    `/install returned ${installPage.status}. It is the link an owner sends to staff, and it ` +
      'must be reachable while signed out AND while signed in — check middleware.ts has not ' +
      'started matching it.',
  );
}

// ── What cannot be checked from here ──────────────────────────────────────────

if (!base.startsWith('https://') && !/^https?:\/\/(127\.0\.0\.1|localhost)/.test(base)) {
  failures.push(
    `${base} is not https. Service workers are refused on any insecure origin except ` +
      'localhost, so nothing here will work in production over http.',
  );
}

notes.push(
  'HTTPS is required in production. localhost is the only exception browsers make, which is ' +
    'why this passes locally and fails on a LAN address like http://192.168.x.x.',
);
notes.push(
  'The iOS install path cannot be checked from here — there is no API for it. Verify on a ' +
    'real iPhone: Safari > Share > Add to Home Screen, then confirm the app opens with no ' +
    'address bar and the icon is not a black square.',
);
notes.push(
  'Chrome’s own verdict is under DevTools > Application > Manifest, which reports exactly ' +
    'why an install is being refused.',
);

// ── Report ────────────────────────────────────────────────────────────────────

console.log(`\nPWA check — ${base}\n`);

for (const warning of warnings) console.log(`  ! ${warning}`);
for (const note of notes) console.log(`  · ${note}`);

if (failures.length > 0) {
  console.log(`\n${failures.length} problem${failures.length === 1 ? '' : 's'}:\n`);
  for (const failure of failures) console.log(`  ✗ ${failure}`);
  console.log('');
  process.exit(1);
}

console.log('\n  ✓ Installable: manifest, icons, service worker, offline page and iOS tags all present.\n');

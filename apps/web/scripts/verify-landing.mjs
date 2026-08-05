/**
 * Phase 7 Definition of Done, checked against real server-rendered HTML.
 *
 *   - Blanking NEXT_PUBLIC_SOCIAL_TWITTER removes the icon cleanly — no gap, no
 *     broken link
 *   - Mobile responsive at 360 px
 *   - Lighthouse >= 90 performance and accessibility
 *
 * The first is fully checkable here. The second and third need a browser, so this
 * checks the properties a browser would be measuring — no fixed widths wider than the
 * viewport, no render-blocking external requests, one h1 per page, every link with a
 * discernible name — and says plainly which parts it cannot prove.
 *
 * Usage: node scripts/verify-landing.mjs <baseUrl>
 */

const base = process.argv[2] ?? 'http://127.0.0.1:3000';

const failures = [];
const notes = [];

const check = (condition, message) => {
  if (!condition) failures.push(message);
};

async function fetchPage(path) {
  const response = await fetch(`${base}${path}`);
  if (!response.ok) {
    failures.push(`${path} returned ${response.status}`);
    return '';
  }
  return response.text();
}

function textOf(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------------------

const landing = await fetchPage('/');

check(landing.includes('<html lang="en"'), 'the html element has no lang attribute');
check((landing.match(/<h1[\s>]/g) ?? []).length === 1, 'the landing page must have exactly one h1');
check(landing.includes('<main'), 'the landing page has no main landmark');
check(landing.includes('Skip to content'), 'the landing page has no skip link');

// §7a–d, the four on-page sections.
for (const heading of ['How it works', 'Features', 'How to create an account']) {
  check(landing.includes(heading), `the landing page is missing the "${heading}" section`);
}
check(
  // rounded-card, not rounded-lg: DESIGN_PROMPT §1.2 replaced Tailwind's radius scale
  // with named tokens. This check silently passed on nothing until it was updated.
  (landing.match(/<li[^>]*class="[^"]*rounded-card[^"]*"/g) ?? []).length >= 9,
  'the features grid should have nine entries',
);

// §7e — the footer columns.
for (const column of ['Contact', 'Legal', 'Terms of Service', 'Privacy Policy', 'Refund Policy']) {
  check(landing.includes(column), `the footer is missing "${column}"`);
}
check(/mailto:/.test(landing), 'the contact email is not a mailto: link');

// THE DoD ITEM: a blank social env removes the icon entirely.
const socialEnvs = [
  ['NEXT_PUBLIC_SOCIAL_LINKEDIN', 'LinkedIn'],
  ['NEXT_PUBLIC_SOCIAL_TWITTER', 'X'],
  ['NEXT_PUBLIC_SOCIAL_INSTAGRAM', 'Instagram'],
  ['NEXT_PUBLIC_SOCIAL_FACEBOOK', 'Facebook'],
];

for (const [key, label] of socialEnvs) {
  const configured = (process.env[key] ?? '').trim().length > 0;
  const rendered = landing.includes(`<span class="sr-only">${label}</span>`);
  if (configured) {
    check(rendered, `${key} is set but the ${label} icon is not rendered`);
  } else {
    check(!rendered, `${key} is blank but the ${label} icon is still rendered`);
  }
}

const anyConfigured = socialEnvs.some(([key]) => (process.env[key] ?? '').trim().length > 0);
check(
  anyConfigured || !landing.includes('aria-label="Social links"'),
  'every social link is blank, so the whole list should be absent rather than empty',
);
notes.push(
  anyConfigured
    ? 'social links: at least one configured, presence verified'
    : 'social links: all blank, absence verified (set one and re-run to check the other direction)',
);

// No dead links anywhere — an empty or placeholder href is the "broken link" the DoD
// rules out.
for (const page of ['/', '/terms', '/privacy', '/refund', '/choose-role']) {
  const html = await fetchPage(page);
  const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  check(!hrefs.includes(''), `${page} has an empty href`);
  check(!hrefs.includes('#'), `${page} has a placeholder href="#"`);
  check(
    !hrefs.some((h) => h.startsWith('mailto:') && h === 'mailto:'),
    `${page} has an empty mailto:`,
  );
  check(
    !hrefs.some((h) => h.startsWith('tel:') && h === 'tel:'),
    `${page} has an empty tel:`,
  );
}

// §7g — the legal pages, and the draft warning the spec insists on.
for (const page of ['/terms', '/privacy', '/refund']) {
  const html = await fetchPage(page);
  const text = textOf(html);
  check((html.match(/<h1[\s>]/g) ?? []).length === 1, `${page} must have exactly one h1`);
  check(
    text.includes('not yet reviewed by a lawyer'),
    `${page} is missing the draft banner — the spec requires these be clearly marked`,
  );
  check(text.includes('Effective'), `${page} does not show an effective date`);
}

const privacy = await fetchPage('/privacy');
const privacyText = textOf(privacy);
// The honesty requirement from §10: the policy must describe actual access, not
// repeat v1's "your data lives in your own cluster" claim.
check(
  privacyText.includes('Data Fiduciary'),
  'the privacy policy does not name the operator as Data Fiduciary under the DPDP Act',
);
check(
  privacyText.includes('We can technically read your records'),
  'the privacy policy does not state the operator’s actual access honestly',
);
check(
  !/your own (database|cluster)/i.test(privacyText),
  'the privacy policy repeats the superseded bring-your-own-database claim',
);

// --- Motion and the animated tagline -------------------------------------
//
// The animations are decoration. Everything below checks that they cannot break
// reading the page, which is the part that matters.

// Whitespace-collapsed, because that is what a browser renders and therefore what the
// accessible name has to match. A configured tagline with a stray double space would
// otherwise fail this check for the wrong reason.
const tagline = (process.env.NEXT_PUBLIC_APP_TAGLINE ?? '').replace(/\s+/g, ' ').trim();
check(
  landing.includes(`aria-label="${tagline}"`),
  'the animated tagline has no aria-label, so a screen reader would read it letter by letter',
);
check(
  (landing.match(/class="char"/g) ?? []).length >= 10,
  'the tagline does not appear to be split into animated characters',
);

/**
 * THE VISIBLE TEXT MUST STILL READ AS WORDS.
 *
 * The per-word spans are inline-blocks, and a browser TRIMS whitespace at the end of
 * an inline-block box. A space placed as the last child of a word span is therefore
 * deleted outright, and the headline renders as
 * "Liveattendance,honestlyrecorded." — every glyph correct, every space gone.
 *
 * aria-label cannot catch this: it is a separate attribute and stays correct while
 * the visible text is wrong. So this reads the rendered text of the h1 itself.
 */
const headingText = (/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(landing)?.[1] ?? '')
  .replace(/<[^>]*>/g, '')
  .replace(/\s+/g, ' ')
  .trim();
check(
  headingText === tagline,
  `the rendered h1 reads "${headingText}" but should read "${tagline}" — ` +
    `word spacing is lost when the space sits inside an inline-block word span`,
);
check(
  /class="char-word"[^>]*aria-hidden="true"/.test(landing),
  'the per-character spans are not aria-hidden',
);
// The characters must be in the markup, not injected later — otherwise the tagline
// is invisible until JavaScript runs, or forever if it fails.
const taglineLetters = tagline.replace(/[^A-Za-z]/g, '');
const renderedLetters = [...landing.matchAll(/class="char"[^>]*>([^<])</g)]
  .map((m) => m[1])
  .join('')
  .replace(/[^A-Za-z]/g, '');
check(
  renderedLetters.startsWith(taglineLetters.slice(0, 12)),
  'the tagline characters are not server-rendered',
);

// Each glyph must start from its OWN point in space. Identical vectors would mean the
// whole sentence slides in as one block, which is not the effect. Framer serialises
// the initial variant into an inline transform, so the offsets are read from there.
const scatterVectors = [...landing.matchAll(/translateX\((-?[\d.]+)em\)/g)].map((m) => m[1]);
check(scatterVectors.length >= 10, 'the tagline glyphs carry no scatter offsets');
check(
  new Set(scatterVectors).size > scatterVectors.length * 0.7,
  'the tagline glyphs share too many start positions to read as assembling',
);
check(
  /translateZ\(-?[\d.]+px\)/.test(landing),
  'the tagline scatter has no depth component, so it is 2-D',
);
check(
  /rotateY\(-?[\d.]+deg\)/.test(landing),
  'the tagline glyphs do not rotate in 3-D',
);

/**
 * THE NO-JAVASCRIPT RESET.
 *
 * Framer server-renders `opacity: 0` into every animated element. Without this reset
 * the page ships blank to anything that does not run the bundle — reader modes,
 * text-only browsers, a failed chunk load. This is the single most important check on
 * the page, because the failure is total and completely silent to anyone testing in a
 * normal browser.
 */
check(
  /<noscript>[\s\S]*?opacity: 1 !important[\s\S]*?<\/noscript>/.test(landing),
  'no <noscript> reset — with JavaScript off the page renders blank, because Framer ' +
    'server-renders opacity:0 on every animated element',
);
check(
  /<noscript>[\s\S]*?\[data-motion\][\s\S]*?<\/noscript>/.test(landing),
  'the no-JS reset does not cover the [data-motion] wrappers',
);
check(
  /<noscript>[\s\S]*?\.char[\s\S]*?<\/noscript>/.test(landing),
  'the no-JS reset does not cover the tagline glyphs',
);

// Motion wrappers must actually be present, or nothing is animated at all.
check(
  (landing.match(/data-motion="/g) ?? []).length >= 5,
  'the page has almost no motion wrappers',
);

/**
 * REGRESSION GUARD.
 *
 * The tagline was once `bg-clip-text text-transparent` on the container, with every
 * glyph individually transformed. Each transform promotes the character to its own
 * compositing layer, and a parent's clipped background cannot paint into a child
 * layer — so the headline rendered as transparent text over nothing, mostly invisible.
 *
 * Each glyph must therefore carry its own colour, and the container must not be
 * transparent.
 */
const glyphColours = [...landing.matchAll(/class="char"[^>]*color:(rgb\([^)]*\))/g)].map(
  (m) => m[1],
);
check(
  glyphColours.length >= 10,
  'the tagline glyphs carry no explicit colour — a clipped gradient cannot reach them',
);
check(
  new Set(glyphColours).size > 1,
  'every tagline glyph is the same colour, so the gradient ramp is not being sampled',
);
check(
  !/char-stage[^"]*text-transparent/.test(landing),
  'the tagline container is transparent again; the glyphs will not render',
);

// A back control on every page EXCEPT the landing root, where there is nothing behind
// to go back to.
const BACK_ICON = 'M15 18l-6-6 6-6';
check(!landing.includes(BACK_ICON), 'the landing root should not offer a back button');
for (const page of [
  '/terms',
  '/privacy',
  '/refund',
  '/choose-role',
  '/owner/login',
  '/employee/login',
  '/owner/signup',
  '/employee/signup',
]) {
  const html = await fetchPage(page);
  check(html.includes(BACK_ICON), `${page} has no back button`);
  // It must be a real anchor with a destination, so it still works without
  // JavaScript and can be middle-clicked.
  check(
    /<a[^>]+href="\/[^"]*"[^>]*>(?:(?!<\/a>)[\s\S])*M15 18l-6-6 6-6/.test(html),
    `${page}'s back control is not an anchor with a real href`,
  );
}

const css = await (async () => {
  const match = /href="(\/_next\/static\/css\/[^"]+)"/.exec(landing);
  return match ? fetchPage(match[1]) : '';
})();

check(css.length > 0, 'could not locate the stylesheet to check the motion policy');
check(
  css.includes('prefers-reduced-motion'),
  'no prefers-reduced-motion guard — scroll-linked 3-D and per-character motion are ' +
    'exactly what that setting exists to switch off',
);
check(
  css.includes('animation-timeline'),
  'the scroll-driven 3-D animation is missing from the stylesheet',
);
check(
  css.includes('backdrop-filter'),
  'the glass header effect is missing from the stylesheet',
);

// Responsiveness proxies. A real 360 px check needs a browser; these catch the
// failures that actually cause horizontal scroll.
const viewport = /<meta name="viewport"[^>]*width=device-width/.test(landing);
check(viewport, 'the viewport meta tag is missing or does not use width=device-width');

const fixedWide = [...landing.matchAll(/class="([^"]*)"/g)]
  .flatMap((m) => m[1].split(/\s+/))
  .filter((cls) => /^w-\[(\d+)px\]$/.test(cls) && Number(/\d+/.exec(cls)?.[0]) > 360);
check(fixedWide.length === 0, `fixed widths wider than 360 px: ${fixedWide.join(', ')}`);

// Performance proxies: nothing external to fetch before first paint.
check(
  !/<link[^>]+href="https?:\/\//.test(landing),
  'the landing page loads an external stylesheet or font, which blocks first paint',
);
check(
  !/<script[^>]+src="https?:\/\//.test(landing),
  'the landing page loads an external script',
);
/**
 * IMAGES: same-origin, and sized.
 *
 * This banned <img> outright, on the reasoning that inline SVG costs no request. That
 * held while the logo WAS an inline SVG — a placeholder clock, because the configured
 * NEXT_PUBLIC_APP_LOGO_URL pointed at a file that had never existed. With a real raster
 * brand mark there is nothing to inline: base64 in the HTML would be larger than the
 * file and would defeat caching on every page load rather than paying for it once.
 *
 * So the rule is narrowed to the two things it was actually protecting, both of which
 * still bite:
 *
 *   - NO EXTERNAL IMAGES. A third-party host is a render-blocking round trip to someone
 *     else's infrastructure and leaks every visitor's IP to them. Same as the font and
 *     script rules either side of this.
 *   - EVERY IMAGE IS SIZED. Width and height reserve the box before the bytes arrive.
 *     Without them the sticky header reflows on load, which is the layout-shift half of
 *     the Lighthouse score this file exists to defend.
 */
const images = [...landing.matchAll(/<img\s[^>]*>/g)].map((m) => m[0]);
check(
  !images.some((tag) => /src="https?:\/\//.test(tag)),
  'the landing page loads an image from an external host',
);
for (const tag of images) {
  check(
    /\swidth="\d+"/.test(tag) && /\sheight="\d+"/.test(tag),
    `an image has no intrinsic width/height, so it will shift the layout on load: ${tag.slice(0, 80)}`,
  );
}
notes.push(`images: ${images.length} same-origin, all sized`);

// ---------------------------------------------------------------------------

for (const note of notes) console.log(`  note: ${note}`);

if (failures.length > 0) {
  console.error(`\nPhase 7 verification FAILED (${failures.length}):\n`);
  for (const failure of failures) console.error(`  * ${failure}`);
  process.exit(1);
}

console.log('\nPhase 7 verification passed.');
console.log(
  'NOT verified here: an actual Lighthouse run, and rendering at 360 px in a real\n' +
    'browser. Both need a headless browser — Playwright arrives in Phase 11.',
);

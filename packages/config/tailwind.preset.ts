import type { PresetsConfig } from 'tailwindcss/types/config';

/**
 * DESIGN_PROMPT.md §1.2 — the token system.
 *
 * Every value resolves through a CSS custom property holding SPACE-SEPARATED RGB
 * CHANNELS, not a hex string. Two reasons, both load-bearing:
 *
 *   1. Alpha modifiers. §4.3 needs a status chip at "18% alpha", §4.1 needs
 *      `border-line/60`, §6.2 needs a radius circle at 12% fill. Tailwind can only
 *      produce those from `rgb(var(--x) / <alpha-value>)`.
 *   2. §1.3's dark mode says "swap the pair, don't recolour" — on a dark surface the
 *      -soft value becomes the text-safe one. A variable swap does that in one place;
 *      a `dark:` variant on every usage would have to be remembered every time.
 *
 * The channel values live in apps/web/app/globals.css, which is the only file allowed
 * to contain a literal colour.
 */

const channel = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

export const preset = {
  /**
   * The theme is a CHOICE now, not a system reading — `data-theme="dark"` on <html>,
   * set before first paint by the script in the root layout. `media` meant a person on
   * a phone permanently in dark mode had no way to disagree with it.
   *
   * Nothing in the app writes `dark:` utilities (the palette swaps its own tokens
   * instead), so this exists for the day something needs one and to keep the strategy
   * declared in one place rather than implied.
   */
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    extend: {
      colors: {
        // ── Neutrals: cool grey-blue, sampled from the reel ──
        canvas: channel('canvas'),
        surface: channel('surface'),
        raised: channel('raised'),
        line: channel('line'),
        ink: channel('ink'),
        ink2: channel('ink2'),
        ink3: channel('ink3'),

        // ── Brand ──
        brand: channel('brand'),
        'brand-ink': channel('brand-ink'),
        'brand-sub': channel('brand-sub'),
        'brand-wash': channel('brand-wash'),
        /**
         * Large brand FIELDS — the phone header band, and anything else that fills a
         * whole edge of the screen rather than a control.
         *
         * Separate from `brand` because area changes what a colour does. #3D6FA5 is
         * right for a 44px button on either theme; across a 120px band on the dark
         * canvas the same value glows, and the header stopped reading as chrome and
         * started reading as content. Splitting the token means the band can darken on
         * dark without dragging every primary button down with it.
         */
        'brand-band': channel('brand-band'),
        /**
         * The primary button's two steps and the label every lit fill carries, exposed
         * so a component can borrow the button's own hover and press without a `.btn`.
         * The full set lives in globals.css as `--fill-*`.
         */
        'brand-hover': channel('fill-brand-hover'),
        'brand-active': channel('fill-brand-active'),
        'on-fill': channel('on-fill'),
        // The dark label a gold fill carries (gold is too light for cream text).
        'on-brand': channel('on-brand'),

        /**
         * ── Attendance status: fill + ink PAIRS ──
         *
         * §1.1: never render text or a 1px icon stroke in a `-soft` value. Measured on
         * the card surface, every -soft fails WCAG AA as text — blue 4.37, green 2.86,
         * gold 2.09, the two reds 4.12 and 4.11, yellow 1.44. The unsuffixed sibling is
         * the text-safe one.
         *
         * There is an ESLint rule enforcing this; see packages/config/eslint.config.mjs.
         */
        'present-soft': channel('present-soft'),
        present: channel('present'),
        'absent-soft': channel('absent-soft'),
        absent: channel('absent'),
        /**
         * The warning gold — what `absent` was before an absence became red.
         *
         * A STATUS AND A SEVERITY ARE DIFFERENT THINGS, which is the whole reason this
         * exists. `absent` names a day; `warn` names how much attention something needs.
         * Every surface that meant the second and wrote the first — pending sync, a late
         * arrival, an unpaid holiday, a form notice — is on this now.
         */
        'warn-soft': channel('warn-soft'),
        warn: channel('warn'),

        /**
         * ── VISION: the phone's own palette ──
         *
         * A SECOND SET, not a replacement. The handoff specifies this screen and this
         * chrome to the hex, and two of its values — the navy and the steel accent —
         * are brand requirements marked "do not substitute". They are separate tokens
         * rather than a retune of `brand` because the desktop console is not being
         * restyled: one token serving two design languages would mean neither could be
         * corrected without breaking the other.
         */
        nav: channel('nav'),
        'nav-muted': channel('nav-muted'),
        'nav-idle': channel('nav-idle'),
        /** The signed-in site's header, rail and tab bar (the app's `bar*` colours); `nav` is the landing page's bronze. */
        bar: channel('bar'),
        'bar-wave': channel('bar-wave'),
        'bar-line': channel('bar-line'),
        'bar-ink': channel('bar-ink'),
        'bar-idle': channel('bar-idle'),
        'bar-button': channel('bar-button'),
        'bar-disc': channel('bar-disc'),
        'bar-disc-edge': channel('bar-disc-edge'),
        'bar-mark': channel('bar-mark'),
        'bar-tile': channel('bar-tile'),
        'bar-tile-ink': channel('bar-tile-ink'),
        accent: channel('accent'),
        'accent-600': channel('accent-600'),
        'accent-700': channel('accent-700'),
        'accent-100': channel('accent-100'),
        hairline: channel('hairline'),
        badge: channel('badge'),
        ground: channel('ground'),
        'leave-soft': channel('leave-soft'),
        leave: channel('leave'),
        'half-soft': channel('half-soft'),
        half: channel('half'),
        weekoff: channel('weekoff'),
        holiday: channel('holiday'),
        /**
         * The gold a festival's name is written in — see globals.css for why it is not
         * `absent` or `half`, which are the same hue and mean something else entirely.
         * `holiday` above remains the violet FILL behind a calendar cell.
         */
        gold: channel('gold'),
        /* Second and third place. See globals.css for why they are not more gold. */
        silver: channel('silver'),
        bronze: channel('bronze'),

        // ── Punch actions ──
        checkin: channel('checkin'),
        checkout: channel('checkout'),
      },

      borderRadius: { card: '14px', ctl: '10px', pill: '999px' },

      boxShadow: {
        card: '0 1px 2px rgba(16,25,32,.06), 0 4px 12px rgba(16,25,32,.05)',
        lift: '0 2px 6px rgba(16,25,32,.08), 0 12px 28px rgba(16,25,32,.10)',
        inset: 'inset 0 1px 0 rgba(255,255,255,.55)',
      },

      // §2 — the type scale, as named sizes so a component never picks an arbitrary px.
      fontSize: {
        display: ['30px', { lineHeight: '36px', fontWeight: '600', letterSpacing: '-0.02em' }],
        h1: ['22px', { lineHeight: '28px', fontWeight: '600' }],
        h2: ['15px', { lineHeight: '20px', fontWeight: '600' }],
        body: ['14px', { lineHeight: '21px' }],
        label: ['12px', { lineHeight: '16px', fontWeight: '500', letterSpacing: '0.01em' }],
        kpi: ['28px', { lineHeight: '32px', fontWeight: '650' }],
        mono: ['13px', { lineHeight: '18px' }],
      },

      fontFamily: {
        /**
         * Barlow, self-hosted by next/font in the root layout — the VISION body face.
         *
         * The system stack behind it is not decoration: it is what renders for the few
         * hundred milliseconds before the file lands (`display: swap`) and permanently
         * for anyone who blocks webfonts. Barlow is narrow for a grotesque, so the
         * fallback runs slightly wider — which is a reflow, not a broken layout,
         * because nothing in this app is sized to a glyph.
         */
        sans: [
          'var(--font-body)',
          'Inter',
          '-apple-system',
          'BlinkMacSystemFont',
          'Segoe UI',
          'Roboto',
          'sans-serif',
        ],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
        /**
         * The condensed headline face of the "technical drawing" form language —
         * uppercase display titles, section headings and card titles. Resolved through
         * a variable set by next/font in the root layout, so the font is self-hosted
         * and never a render-blocking third-party request.
         */
        display: ['var(--font-display)', 'Barlow Condensed', 'Arial Narrow', 'sans-serif'],
      },

      // §3.2 — 8px base. The scale is explicit so nothing invents a 15px gap.
      spacing: {
        1: '4px',
        2: '8px',
        3: '12px',
        4: '16px',
        5: '20px',
        6: '24px',
        8: '32px',
        12: '48px',
        sidebar: '232px',
        rail: '68px',
        header: '56px',
      },

      maxWidth: { content: '1280px' },

      /**
       * The alpha steps DESIGN_PROMPT names by number.
       *
       * Tailwind's default opacity scale jumps 10 → 20, so `bg-present-soft/18` — the
       * §4.3 status chip — matched no utility and emitted NOTHING. The chip rendered
       * with a transparent background and nobody would have seen an error, only a
       * slightly wrong-looking pill. Same for §6.2's 12% geofence fill and §4.5's 14%
       * hatch.
       */
      opacity: { 12: '0.12', 14: '0.14', 18: '0.18', 45: '0.45', 55: '0.55' },

      // §5 — durations and easings, named so a component cannot invent 350ms.
      transitionDuration: {
        micro: '120ms',
        base: '200ms',
        panel: '280ms',
        page: '320ms',
      },
      transitionTimingFunction: {
        out: 'cubic-bezier(0.16, 1, 0.3, 1)',
        'in-out': 'cubic-bezier(0.65, 0, 0.35, 1)',
      },
    },
  },
} satisfies PresetsConfig;

export default preset;

/**
 * The landing hero gradient (§7), sampled per character by AnimatedTagline.
 *
 * Explicit values rather than a `bg-clip-text` utility: the glyphs are individually
 * transformed, and a parent's clipped background cannot paint into a child's
 * compositing layer — the headline renders transparent over nothing.
 */
// Ink to gold ink: the hero is cream (#F8EFD9) on both themes, where every
// stop is at least 4.5:1.
export const TAGLINE_GRADIENT = ['#22190A', '#4F3A0E', '#7D5B0C'] as const;

/**
 * §4.3 — colour is never the only signal.
 *
 * Roughly one man in twelve cannot separate the green from the red, and the calendar
 * leans on exactly that pair. Every status renders its letter alongside its colour.
 */
export const DAY_STATUS_LETTER = {
  present: 'P',
  half_day: 'H',
  absent: 'A',
  leave: 'L',
  weekend: 'W',
  holiday: 'F',
} as const;

/** Fill token per status, for chips, bars and calendar strips. Never for text. */
export const DAY_STATUS_FILL = {
  present: 'present-soft',
  half_day: 'half-soft',
  absent: 'absent-soft',
  leave: 'leave-soft',
  weekend: 'weekoff',
  holiday: 'holiday',
} as const;

/** Text-safe token per status, for chip labels, dots and icon strokes. */
export const DAY_STATUS_INK = {
  present: 'present',
  half_day: 'half',
  absent: 'absent',
  leave: 'leave',
  weekend: 'ink2',
  holiday: 'holiday',
} as const;

import { env } from './env';

/**
 * Brand and legal values derived from env, in one place.
 *
 * The rule that drives most of this file: a blank env value means the thing is NOT
 * RENDERED — not rendered empty, not rendered as a dead link, not leaving a gap.
 * §7's Definition of Done tests exactly that for the social links.
 */

export interface SocialLink {
  label: string;
  url: string;
  /** Inline SVG path. No external requests: they cost a round trip and a Lighthouse point. */
  path: string;
  /**
   * The platform's own brand colour.
   *
   * NULL FOR X, and that is not an omission. Its mark is pure black, which disappears
   * against the dark footer this app renders under `prefers-color-scheme: dark`. A null
   * means "inherit the current text colour", so it follows the theme and stays visible
   * in both — the one platform whose brand colour cannot be hard-coded.
   */
  color: string | null;
  /**
   * Instagram is a gradient, not a colour, and a single hex is visibly wrong for it.
   * The footer paints these stops into an SVG linearGradient instead of a flat fill.
   */
  gradient?: readonly { offset: string; color: string }[];
}

/** Official brand colours, from each platform's own brand guidelines. */
const SOCIAL_COLORS = {
  LinkedIn: '#0A66C2',
  X: null,
  Instagram: '#DD2A7B',
  Facebook: '#1877F2',
} as const;

/** Instagram's corner-to-corner ramp, in the order the brand guidelines give. */
const INSTAGRAM_GRADIENT = [
  { offset: '0%', color: '#F9CE34' },
  { offset: '35%', color: '#EE2A7B' },
  { offset: '70%', color: '#B33CC4' },
  { offset: '100%', color: '#6228D7' },
] as const;

const SOCIAL_ICONS = {
  LinkedIn:
    'M4.98 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5ZM3 9h4v12H3V9Zm7 0h3.8v1.7h.05a4.2 4.2 0 0 1 3.75-2c4 0 4.75 2.6 4.75 6V21h-4v-5.5c0-1.3 0-3-1.85-3s-2.15 1.45-2.15 2.9V21h-4V9Z',
  X: 'M17.53 3H20.5l-6.48 7.4L21.5 21h-5.9l-4.6-6-5.3 6H2.7l6.93-7.9L2.5 3h6.05l4.16 5.5L17.53 3Zm-1.04 16.2h1.64L7.6 4.7H5.85l10.64 14.5Z',
  Instagram:
    'M12 2.2c3.2 0 3.6 0 4.85.07 1.17.05 1.8.25 2.23.41.56.22.96.48 1.38.9.42.42.68.82.9 1.38.16.42.36 1.06.41 2.23.06 1.25.07 1.62.07 4.81s0 3.56-.07 4.81c-.05 1.17-.25 1.8-.41 2.23-.22.56-.48.96-.9 1.38-.42.42-.82.68-1.38.9-.42.16-1.06.36-2.23.41-1.25.06-1.62.07-4.85.07s-3.6 0-4.85-.07c-1.17-.05-1.8-.25-2.23-.41a3.9 3.9 0 0 1-1.38-.9 3.9 3.9 0 0 1-.9-1.38c-.16-.42-.36-1.06-.41-2.23C2.2 15.56 2.2 15.2 2.2 12s0-3.56.07-4.81c.05-1.17.25-1.8.41-2.23.22-.56.48-.96.9-1.38.42-.42.82-.68 1.38-.9.42-.16 1.06-.36 2.23-.41C8.44 2.2 8.8 2.2 12 2.2Zm0 1.8c-3.14 0-3.5.01-4.73.07-.9.04-1.39.19-1.71.32-.43.17-.74.37-1.06.69-.32.32-.52.63-.69 1.06-.13.32-.28.81-.32 1.71C3.43 8.9 3.42 9.26 3.42 12s.01 3.1.07 4.15c.04.9.19 1.39.32 1.71.17.43.37.74.69 1.06.32.32.63.52 1.06.69.32.13.81.28 1.71.32 1.23.06 1.59.07 4.73.07s3.5-.01 4.73-.07c.9-.04 1.39-.19 1.71-.32.43-.17.74-.37 1.06-.69.32-.32.52-.63.69-1.06.13-.32.28-.81.32-1.71.06-1.05.07-1.41.07-4.15s-.01-3.1-.07-4.15c-.04-.9-.19-1.39-.32-1.71a2.9 2.9 0 0 0-.69-1.06 2.9 2.9 0 0 0-1.06-.69c-.32-.13-.81-.28-1.71-.32C15.5 4.01 15.14 4 12 4Zm0 3.03a4.97 4.97 0 1 1 0 9.94 4.97 4.97 0 0 1 0-9.94Zm0 8.2a3.23 3.23 0 1 0 0-6.46 3.23 3.23 0 0 0 0 6.46Zm6.34-8.4a1.16 1.16 0 1 1-2.32 0 1.16 1.16 0 0 1 2.32 0Z',
  Facebook:
    'M22 12.06C22 6.5 17.52 2 12 2S2 6.5 2 12.06C2 17.08 5.66 21.24 10.44 22v-7.03H7.9v-2.91h2.54V9.85c0-2.52 1.5-3.91 3.77-3.91 1.09 0 2.24.2 2.24.2v2.46h-1.26c-1.24 0-1.63.78-1.63 1.57v1.89h2.78l-.45 2.91h-2.33V22C18.34 21.24 22 17.08 22 12.06Z',
} as const;

/**
 * Only non-empty links. Blanking NEXT_PUBLIC_SOCIAL_TWITTER must remove the icon
 * cleanly — no gap, no broken link — which is why this filters rather than rendering
 * a disabled state.
 */
export const socials: SocialLink[] = (
  [
    ['LinkedIn', env.NEXT_PUBLIC_SOCIAL_LINKEDIN],
    ['X', env.NEXT_PUBLIC_SOCIAL_TWITTER],
    ['Instagram', env.NEXT_PUBLIC_SOCIAL_INSTAGRAM],
    ['Facebook', env.NEXT_PUBLIC_SOCIAL_FACEBOOK],
  ] as const
)
  .filter(([, url]) => url.trim().length > 0)
  .map(([label, url]) => ({
    label,
    url: url.trim(),
    path: SOCIAL_ICONS[label],
    color: SOCIAL_COLORS[label],
    ...(label === 'Instagram' ? { gradient: INSTAGRAM_GRADIENT } : {}),
  }));

/** Address lines, blanks dropped, so a half-filled address still reads properly. */
export const addressLines: string[] = [
  env.NEXT_PUBLIC_ADDRESS_LINE1,
  env.NEXT_PUBLIC_ADDRESS_LINE2,
  [env.NEXT_PUBLIC_ADDRESS_CITY, env.NEXT_PUBLIC_ADDRESS_STATE].filter(Boolean).join(', '),
  env.NEXT_PUBLIC_ADDRESS_PINCODE,
  env.NEXT_PUBLIC_ADDRESS_COUNTRY,
]
  .map((line) => line.trim())
  .filter((line) => line.length > 0);

export const hasAddress = addressLines.length > 0;

/** The company that makes the product, credited above the founder on every byline. */
export const MAKER = 'JB Crownstone PVT LTD';

/**
 * The legal entity, falling back to the app name.
 *
 * NEXT_PUBLIC_LEGAL_ENTITY ships blank, and a Terms page that reads "…between you and
 * ." is worse than one naming the product. The banner on those pages says the entity
 * still has to be filled in.
 */
export const legalEntity = env.NEXT_PUBLIC_LEGAL_ENTITY.trim() || env.NEXT_PUBLIC_APP_NAME;

export const hasLegalEntity = env.NEXT_PUBLIC_LEGAL_ENTITY.trim().length > 0;

export const contact = {
  email: env.NEXT_PUBLIC_CONTACT_EMAIL,
  phone: env.NEXT_PUBLIC_CONTACT_PHONE.trim(),
  /** tel: needs the digits and a leading +, without the spaces a human reads. */
  phoneHref: env.NEXT_PUBLIC_CONTACT_PHONE.replace(/[^\d+]/g, ''),
};

export const hasPhone = contact.phone.length > 0;

import { z } from 'zod';

/**
 * Browser-visible configuration only. Every key here ends up in the client bundle,
 * which is exactly why nothing secret may be added to this schema — invariant 8.
 *
 * Next.js inlines NEXT_PUBLIC_* at build time by literal text match, so each key has
 * to be written out in full rather than read from a loop over process.env.
 */
const PublicEnvSchema = z.object({
  NEXT_PUBLIC_APP_NAME: z.string().min(1),
  NEXT_PUBLIC_APP_LOGO_URL: z.string().min(1),
  NEXT_PUBLIC_APP_TAGLINE: z.string().min(1),
  NEXT_PUBLIC_FOUNDER_NAME: z.string().min(1),

  // Blank is meaningful: an empty string means the link is not rendered at all.
  NEXT_PUBLIC_SOCIAL_LINKEDIN: z.string().default(''),
  NEXT_PUBLIC_SOCIAL_TWITTER: z.string().default(''),
  NEXT_PUBLIC_SOCIAL_INSTAGRAM: z.string().default(''),
  NEXT_PUBLIC_SOCIAL_FACEBOOK: z.string().default(''),

  NEXT_PUBLIC_CONTACT_EMAIL: z.string().email(),
  NEXT_PUBLIC_CONTACT_PHONE: z.string().default(''),
  NEXT_PUBLIC_ADDRESS_LINE1: z.string().default(''),
  NEXT_PUBLIC_ADDRESS_LINE2: z.string().default(''),
  NEXT_PUBLIC_ADDRESS_CITY: z.string().default(''),
  NEXT_PUBLIC_ADDRESS_STATE: z.string().default(''),
  NEXT_PUBLIC_ADDRESS_PINCODE: z.string().default(''),
  NEXT_PUBLIC_ADDRESS_COUNTRY: z.string().default('India'),

  NEXT_PUBLIC_LEGAL_ENTITY: z.string().default(''),
  NEXT_PUBLIC_LEGAL_JURISDICTION: z.string().min(1),
  NEXT_PUBLIC_LEGAL_GOVERNING_LAW: z.string().min(1),
  NEXT_PUBLIC_TERMS_EFFECTIVE_DATE: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),

  NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: z.string().default(''),
  /**
   * Either a ROOT-RELATIVE path or an absolute URL.
   *
   * '/api' is the normal setting and means "this app's own origin", which is what the
   * rewrite in next.config serves — the browser then inherits the page's scheme and
   * host, so the app works identically on localhost, over a LAN address and through an
   * https tunnel with no reconfiguration.
   *
   * An absolute URL is still accepted for a deployment where the API genuinely lives
   * on another host, and it was the only accepted form before: requiring one meant a
   * tunnelled page tried to call http://localhost:4000 and was blocked as mixed
   * content.
   */
  NEXT_PUBLIC_API_URL: z
    .string()
    .refine(
      (value) => value.startsWith('/') || /^https?:\/\//.test(value),
      'Expected /api, or an absolute http(s) URL.',
    ),
});

const parsed = PublicEnvSchema.safeParse({
  NEXT_PUBLIC_APP_NAME: process.env.NEXT_PUBLIC_APP_NAME,
  NEXT_PUBLIC_APP_LOGO_URL: process.env.NEXT_PUBLIC_APP_LOGO_URL,
  NEXT_PUBLIC_APP_TAGLINE: process.env.NEXT_PUBLIC_APP_TAGLINE,
  NEXT_PUBLIC_FOUNDER_NAME: process.env.NEXT_PUBLIC_FOUNDER_NAME,
  NEXT_PUBLIC_SOCIAL_LINKEDIN: process.env.NEXT_PUBLIC_SOCIAL_LINKEDIN,
  NEXT_PUBLIC_SOCIAL_TWITTER: process.env.NEXT_PUBLIC_SOCIAL_TWITTER,
  NEXT_PUBLIC_SOCIAL_INSTAGRAM: process.env.NEXT_PUBLIC_SOCIAL_INSTAGRAM,
  NEXT_PUBLIC_SOCIAL_FACEBOOK: process.env.NEXT_PUBLIC_SOCIAL_FACEBOOK,
  NEXT_PUBLIC_CONTACT_EMAIL: process.env.NEXT_PUBLIC_CONTACT_EMAIL,
  NEXT_PUBLIC_CONTACT_PHONE: process.env.NEXT_PUBLIC_CONTACT_PHONE,
  NEXT_PUBLIC_ADDRESS_LINE1: process.env.NEXT_PUBLIC_ADDRESS_LINE1,
  NEXT_PUBLIC_ADDRESS_LINE2: process.env.NEXT_PUBLIC_ADDRESS_LINE2,
  NEXT_PUBLIC_ADDRESS_CITY: process.env.NEXT_PUBLIC_ADDRESS_CITY,
  NEXT_PUBLIC_ADDRESS_STATE: process.env.NEXT_PUBLIC_ADDRESS_STATE,
  NEXT_PUBLIC_ADDRESS_PINCODE: process.env.NEXT_PUBLIC_ADDRESS_PINCODE,
  NEXT_PUBLIC_ADDRESS_COUNTRY: process.env.NEXT_PUBLIC_ADDRESS_COUNTRY,
  NEXT_PUBLIC_LEGAL_ENTITY: process.env.NEXT_PUBLIC_LEGAL_ENTITY,
  NEXT_PUBLIC_LEGAL_JURISDICTION: process.env.NEXT_PUBLIC_LEGAL_JURISDICTION,
  NEXT_PUBLIC_LEGAL_GOVERNING_LAW: process.env.NEXT_PUBLIC_LEGAL_GOVERNING_LAW,
  NEXT_PUBLIC_TERMS_EFFECTIVE_DATE: process.env.NEXT_PUBLIC_TERMS_EFFECTIVE_DATE,
  NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY,
  NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
});

if (!parsed.success) {
  const lines = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
  throw new Error(
    `\nEnvironment validation failed (${lines.length} problem${lines.length === 1 ? '' : 's'}):\n` +
      `${lines.join('\n')}\n\nSee .env.example for the full key list.\n`,
  );
}

export const env = parsed.data;

/** Social links are rendered only when non-empty — blanking a key removes the icon. */
export const socialLinks = (
  [
    ['LinkedIn', env.NEXT_PUBLIC_SOCIAL_LINKEDIN],
    ['X', env.NEXT_PUBLIC_SOCIAL_TWITTER],
    ['Instagram', env.NEXT_PUBLIC_SOCIAL_INSTAGRAM],
    ['Facebook', env.NEXT_PUBLIC_SOCIAL_FACEBOOK],
  ] as const
)
  .filter(([, url]) => url.trim().length > 0)
  .map(([label, url]) => ({ label, url }));

import { z } from 'zod';

/**
 * Web Push subscriptions — the shape the BROWSER hands us, validated rather than trusted.
 *
 * This is the one request body in the product that neither the user nor our own UI
 * composes: it comes out of `PushSubscription.toJSON()` and is passed through. That makes
 * it the easiest place to be sloppy and the least obvious place for it to hurt, because a
 * malformed row does not fail here — it fails months later, inside a send, as an
 * unexplained rejection from a push service.
 *
 * THE ENDPOINT CHECK IS A SECURITY CONTROL, not a format check. The value becomes a URL
 * the server makes an authenticated outbound request to, on a schedule the client chose,
 * so accepting an arbitrary string turns this route into a server-side request forgery
 * primitive: point it at an internal address and our own API will POST to it, signed, on
 * every leave request. Requiring https:// does not stop somebody naming an internal
 * HTTPS host, so the table also holds the value under RLS and the sender reaches it only
 * with an encrypted payload it cannot read — but the scheme floor is the cheap half of
 * that and belongs on the boundary.
 */
export const PushSubscribeRequest = z.object({
  endpoint: z
    .string()
    .trim()
    .url()
    .max(2000)
    .refine((value) => value.startsWith('https://'), 'A push endpoint must be an https:// URL.'),
  keys: z.object({
    /** The subscription's public key — base64url, 65 bytes uncompressed P-256 point. */
    p256dh: z.string().trim().min(1).max(200),
    /** The 16-byte auth secret, base64url. */
    auth: z.string().trim().min(1).max(200),
  }),
  /**
   * Only so somebody can recognise their own devices in a list. Truncated rather than
   * rejected: a user agent nobody parses is not worth refusing a subscription over.
   */
  userAgent: z.string().trim().max(300).optional(),
});

/** Removing one device. The endpoint is the natural key — see 0021 for why. */
export const PushUnsubscribeRequest = z.object({
  endpoint: z.string().trim().url().max(2000),
});

export type PushSubscribeRequest = z.infer<typeof PushSubscribeRequest>;
export type PushUnsubscribeRequest = z.infer<typeof PushUnsubscribeRequest>;

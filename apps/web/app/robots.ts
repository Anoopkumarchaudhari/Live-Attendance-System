import type { MetadataRoute } from "next";

/**
 * robots.txt.
 *
 * WHAT IS DISALLOWED IS THE FAMILY, NOT THE SECRET — `/ctrl/` and never
 * `/ctrl/{DEV_CONSOLE_PATH}`. Naming the real path here would publish it to the world at
 * a well-known URL, which is the precise opposite of what a hidden path is for. This is
 * the classic way a "secret" admin URL leaks, and it leaks to everybody at once.
 *
 * Disallowing the prefix admits that a `/ctrl` route family exists. That is an acceptable
 * trade: obscurity was never the control — the password, the second factor, the optional
 * allow-list and the read-only database role are — and the value of the hidden segment is
 * keeping the console out of opportunistic scans, which this preserves.
 *
 * THREE LAYERS, because each fails differently. This file is a request a crawler may
 * ignore; the page's own `robots` metadata only helps once the page has been fetched and
 * parsed; the API sets `X-Robots-Tag` on responses that have no HTML to carry a meta tag
 * at all.
 *
 * /preview is here for a duller reason: it is the component gallery, full of fabricated
 * names and numbers, and indexing it would put invented attendance records under this
 * product's domain.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/ctrl/", "/preview", "/api/"],
    },
  };
}

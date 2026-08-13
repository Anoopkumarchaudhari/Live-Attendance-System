import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { ConsoleClient } from "./ConsoleClient";

/**
 * The developer console — CLAUDE.md Phase 10.
 *
 * A SERVER COMPONENT WRAPPING A CLIENT ONE, and the split is the whole point of this
 * file. `DEV_CONSOLE_PATH` must never reach the browser bundle: it is not a credential,
 * but publishing it in every visitor's JavaScript would defeat the one thing it does —
 * keeping this route out of opportunistic crawls and scanner logs. A server component
 * can read it from process.env and never ship it; a `NEXT_PUBLIC_` variable would be
 * inlined into the client bundle by design.
 *
 * So the comparison happens here, and what crosses to the client is the segment the
 * VISITOR already typed. They cannot learn anything from being handed back their own
 * URL, and the client needs it to address the API.
 *
 * WRONG SEGMENT -> notFound(), which renders the app's 404 — the same page a typo on any
 * other URL gets. Not a "wrong secret" message and not a redirect: either would confirm
 * that this route family exists, which is the thing worth not confirming. The API answers
 * the same way for the same reason (see devConsole.routes.ts).
 */

/**
 * `noindex, nofollow, nocache` on the page itself, alongside the API's `X-Robots-Tag`
 * and the Disallow in robots.ts.
 *
 * Three of them because they fail differently: robots.txt is a request a crawler may
 * ignore, the meta tag only helps if the page is fetched and parsed, and the header
 * covers the API responses that have no HTML at all. The one that matters most is
 * whichever is honoured by the crawler that finds a link somebody pasted in a ticket.
 */
export const metadata: Metadata = {
  title: "Console",
  robots: { index: false, follow: false, nocache: true },
};

/**
 * Never prerendered or cached.
 *
 * Without this, Next would be free to build a static copy at deploy time — and a static
 * copy of a page whose whole existence is conditional on a secret is one that can be
 * served after the secret changes.
 */
export const dynamic = "force-dynamic";

export default async function DeveloperConsolePage({
  params,
}: {
  params: Promise<{ secret: string }>;
}) {
  const { secret } = await params;
  const expected = process.env.DEV_CONSOLE_PATH ?? "";

  /*
   * An UNSET path 404s everything rather than matching an empty segment. A deployment
   * that has not configured the console should not have one, and `secret === ""` is not
   * reachable through this route anyway — but relying on that is how a future refactor
   * turns a missing variable into an open door.
   */
  if (expected.length === 0 || secret !== expected) notFound();

  return <ConsoleClient secret={secret} />;
}

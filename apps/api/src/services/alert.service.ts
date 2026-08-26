import type { FastifyBaseLogger } from 'fastify';

/**
 * Telling a person that the server broke.
 *
 * WHY THIS EXISTS. Every unhandled error already reaches the log, and the log already
 * redacts secrets — so nothing is missing from the RECORD. What is missing is anybody
 * reading it. On a single VPS the logs are in journald, journald is on the box, and the
 * box is not something anybody opens at two in the morning. The first person who learns
 * the payroll screen is throwing 500s is the owner who cannot run payroll.
 *
 * A WEBHOOK, NOT AN SDK, and the choice is deliberate. Sentry and its peers are better
 * at this — grouping, release tracking, breadcrumbs — and every one of them is a vendor
 * account, a dependency in the bundle, and a decision this product has not made. An
 * incoming webhook is two minutes of setup in Slack, Discord, Teams or a self-hosted
 * ntfy, costs nothing when unset, and answers the only question that matters at this
 * size: is it broken right now.
 *
 * When there IS an account, this is the seam to replace — one `post` call, one env var.
 *
 * WHAT IT DELIBERATELY DOES NOT SEND. No stack trace, no query, no request body, no
 * headers. A webhook URL is a bearer credential sitting in an environment file and
 * posting to a third party, so what crosses it is the same thing an error response
 * carries: what broke, where, and when. The detail stays in the log on the box, which is
 * where somebody with access can read it and nobody else can.
 */

export interface Alerter {
  /** Fire-and-forget. Never throws, never blocks the response that triggered it. */
  fire(event: { title: string; detail: string }): void;
}

/** No webhook configured: alerting is off, and that is a supported way to run. */
export const silentAlerter: Alerter = { fire() {} };

/**
 * How many alerts one process will send in an hour.
 *
 * A 500 is rarely alone. A database that has gone away turns every request into one, and
 * a webhook called on each of them is a self-inflicted denial of service against the
 * channel meant to carry the news — the alert arrives ten thousand times and is muted by
 * lunchtime, which is worse than never having sent it.
 *
 * Twelve is enough to notice a fault and see it recur, and few enough to survive a
 * outage without flooding. The count resets hourly; the log keeps everything regardless.
 */
const MAX_PER_HOUR = 12;
const WINDOW_MS = 60 * 60 * 1000;

/**
 * Identical faults collapse for the same reason, on a shorter clock: one bad endpoint
 * hit by a poller is one problem, not one per minute.
 */
const REPEAT_MS = 5 * 60 * 1000;

export function createWebhookAlerter(
  url: string,
  environment: string,
  log: FastifyBaseLogger,
): Alerter {
  let windowStarted = Date.now();
  let sent = 0;
  let suppressed = 0;
  const lastSeen = new Map<string, number>();

  return {
    fire(event) {
      const now = Date.now();

      if (now - windowStarted > WINDOW_MS) {
        // A window that ends having swallowed alerts says so once, in the log, so a
        // quiet channel is never mistaken for a quiet server.
        if (suppressed > 0) {
          log.warn({ suppressed }, 'alert rate limit swallowed alerts in the last hour');
        }
        windowStarted = now;
        sent = 0;
        suppressed = 0;
        lastSeen.clear();
      }

      const previous = lastSeen.get(event.title);
      if (previous !== undefined && now - previous < REPEAT_MS) {
        suppressed += 1;
        return;
      }

      if (sent >= MAX_PER_HOUR) {
        suppressed += 1;
        return;
      }

      lastSeen.set(event.title, now);
      sent += 1;

      /*
       * `text` is what Slack, Discord and ntfy all read, so one shape serves every sink
       * anybody is likely to point this at.
       *
       * Not awaited: an alert is never allowed to delay the response that produced it,
       * and a webhook that is itself down must not turn one failing request into two.
       * The catch is the whole error handling — there is nowhere left to escalate to.
       */
      void fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: `[${environment}] ${event.title}\n${event.detail}`,
        }),
        signal: AbortSignal.timeout(5_000),
      }).catch((err: unknown) => {
        log.warn({ err }, 'could not deliver an alert to the webhook');
      });
    },
  };
}

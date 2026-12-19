import type { PoolClient } from 'pg';
import type { PushMessage } from './push.service.js';

/**
 * Telling the owner that something the company pays for is about to run out.
 *
 * ONE ROW PER SUBSCRIPTION PER EXPIRY DATE, rewritten as the date gets closer rather
 * than joined by a second and a third. "Domain expires" at thirty days, seven, one and
 * none is one thing to deal with, so it is one line on the Notifications screen that
 * comes back unread at each step — the rule `dedupe_key` was made for in 0032.
 */

export const SUBSCRIPTION_ALERT_KIND = 'subscription_expiry';

/** How long after its date an expiry is still news. Older ones stay on the dashboard. */
export const ANNOUNCE_EXPIRED_FOR_DAYS = 7;

/** Where in its run-up a subscription is. The owner hears once at each. */
export type ExpiryStage = 'month' | 'week' | 'tomorrow' | 'today' | 'expired';

/**
 * AT OR INSIDE A THRESHOLD, never "exactly seven days". A job that looked for the exact
 * number would say nothing at all if the server was down that one morning; this way the
 * next run finds the stage it missed.
 */
export function expiryStage(daysLeft: number): ExpiryStage {
  if (daysLeft < 0) return 'expired';
  if (daysLeft === 0) return 'today';
  if (daysLeft === 1) return 'tomorrow';
  if (daysLeft <= 7) return 'week';
  return 'month';
}

/** '2027-01-05' → '05-01-2027', the way every screen writes a date. */
function shownDate(iso: string): string {
  return iso.split('-').reverse().join('-');
}

export interface ExpiringSubscription {
  id: string;
  name: string;
  expiryDate: string;
  daysLeft: number;
  autoRenew: boolean;
}

/**
 * The words. THE DATE, NOT A COUNTDOWN: the row is read whenever it is read, and "in 7
 * days" written on Monday is wrong by Tuesday.
 */
export function expiryAlertText(sub: ExpiringSubscription): { title: string; body: string } {
  const date = shownDate(sub.expiryDate);
  if (sub.daysLeft < 0) {
    return {
      title: `${sub.name} expired on ${date}`,
      body: 'Renew it, or record the new date if it is already paid. Open Subscriptions.',
    };
  }
  return {
    title: `${sub.name} expires on ${date}`,
    body: sub.autoRenew
      ? 'It is set to renew by itself. Check that the card on file still works.'
      : 'It does not renew by itself. Renew it before that date to keep it working.',
  };
}

/** One push however many are running out: a lock screen is not a list. */
export function subscriptionExpiryPush(subs: readonly ExpiringSubscription[]): PushMessage {
  const [first] = subs;
  const only = subs.length === 1 && first ? expiryAlertText(first) : null;
  return {
    title: only ? only.title : `${subs.length} subscriptions need attention`,
    body: only ? only.body : 'Some are expiring or have expired. Open to see which.',
    url: '/owner/subscriptions',
    tag: 'owner-subscriptions',
    topic: 'notices',
  };
}

/**
 * Removes alerts about dates that are no longer true: renewed, edited or deleted since.
 *
 * Called by the nightly job, and by the routes that change a subscription — so paying for
 * something takes its warning off the bell there and then, not the next morning. RLS
 * narrows an owner to their own rows; a delegate's change leaves it for the job.
 */
export async function clearStaleSubscriptionAlerts(client: PoolClient): Promise<void> {
  await client.query(
    `DELETE FROM notifications n
      WHERE n.kind = $1
        AND NOT EXISTS (
          SELECT 1 FROM subscriptions s
           WHERE n.dedupe_key = $1 || ':' || s.id::text || ':' || s.expiry_date::text)`,
    [SUBSCRIPTION_ALERT_KIND],
  );
}

/**
 * Writes or refreshes the alert for each, and returns the ones that SAID SOMETHING NEW —
 * the first time, or a stage closer than last time. Those are the ones worth a push.
 *
 * The WHERE on the conflict is what makes a second run the same day silent: an unchanged
 * stage updates nothing, so the row stays read if it was read.
 */
export async function raiseSubscriptionAlerts(
  client: PoolClient,
  subs: readonly ExpiringSubscription[],
): Promise<ExpiringSubscription[]> {
  const raised: ExpiringSubscription[] = [];
  for (const sub of subs) {
    const { title, body } = expiryAlertText(sub);
    const { rowCount } = await client.query(
      `INSERT INTO notifications (company_id, user_id, kind, dedupe_key, title, body, url, data)
       SELECT current_setting('app.company_id')::uuid, o.id, $1, $2, $3, $4, $5, $6::jsonb
         FROM users o
        WHERE o.role = 'owner'
       ON CONFLICT (company_id, user_id, dedupe_key) DO UPDATE
         SET title = EXCLUDED.title,
             body = EXCLUDED.body,
             data = EXCLUDED.data,
             read_at = NULL,
             updated_at = now()
       WHERE notifications.data->>'stage' IS DISTINCT FROM EXCLUDED.data->>'stage'`,
      [
        SUBSCRIPTION_ALERT_KIND,
        `${SUBSCRIPTION_ALERT_KIND}:${sub.id}:${sub.expiryDate}`,
        title,
        body,
        '/owner/subscriptions',
        JSON.stringify({ stage: expiryStage(sub.daysLeft), expiryDate: sub.expiryDate }),
      ],
    );
    if ((rowCount ?? 0) > 0) raised.push(sub);
  }
  return raised;
}

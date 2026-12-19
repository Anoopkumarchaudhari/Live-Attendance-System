import type { Pool } from 'pg';
import { SUBSCRIPTION_DUE_SOON_DAYS } from '@liveattendance/shared';
import type { Push } from '../services/push.service.js';
import {
  ANNOUNCE_EXPIRED_FOR_DAYS,
  clearStaleSubscriptionAlerts,
  raiseSubscriptionAlerts,
  subscriptionExpiryPush,
} from '../services/subscriptionAlerts.service.js';

/**
 * The morning look at what is about to run out.
 *
 * The Subscriptions screen always knew, and only told somebody who opened it — which is
 * not what happens in the month a domain lapses. This writes the alert the bell counts
 * and pushes it once per stage (see `expiryStage`): a month out, a week, the day before,
 * the day, and once when it has gone.
 *
 * Safe to run twice: an alert already raised for its stage is left exactly as it is.
 */

export interface SubscriptionRemindersResult {
  companyId: string;
  /** Alerts that said something new on this run. */
  raised: number;
}

export async function runSubscriptionReminders(
  pool: Pool,
  now: Date,
  log: (message: string, meta?: Record<string, unknown>) => void = () => {},
  push?: Push,
): Promise<SubscriptionRemindersResult[]> {
  const { rows: companies } = await pool.query<{ id: string; timezone: string }>(
    `SELECT id, timezone FROM companies WHERE status = 'active'`,
  );

  const results: SubscriptionRemindersResult[] = [];

  for (const company of companies) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.role', 'system', true)`,
        [company.id],
      );

      /*
       * THEN AS THE OWNER, not as the system. `subscriptions` is readable by the owner and
       * a granted delegate and by nobody else (0038), the system context included — under
       * it this job would see an empty table, find every alert stale, and delete them all.
       * The owner is who the rows are for and who may read what they are about, so the
       * rest of the transaction is theirs. `true` keeps both settings inside it.
       */
      const { rows: owners } = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE role = 'owner' AND status = 'approved'`,
      );
      const owner = owners[0];
      if (!owner) {
        await client.query('ROLLBACK');
        continue;
      }
      await client.query(
        `SELECT set_config('app.user_id', $1, true), set_config('app.role', 'owner', true)`,
        [owner.id],
      );

      await clearStaleSubscriptionAlerts(client);

      // The company's own date for `now`: at 03:30 UTC it is already tomorrow in Tokyo.
      const { rows } = await client.query<{
        id: string;
        name: string;
        expiry_date: string;
        days_left: number;
        auto_renew: boolean;
      }>(
        `SELECT s.id, s.name, s.expiry_date::text AS expiry_date,
                (s.expiry_date - t.today) AS days_left, s.auto_renew
           FROM subscriptions s,
                (SELECT ($1::timestamptz AT TIME ZONE $2)::date AS today) t
          WHERE s.expiry_date BETWEEN t.today - $3::int AND t.today + $4::int
          ORDER BY s.expiry_date, s.name`,
        [
          now.toISOString(),
          company.timezone,
          ANNOUNCE_EXPIRED_FOR_DAYS,
          SUBSCRIPTION_DUE_SOON_DAYS,
        ],
      );

      const raised = await raiseSubscriptionAlerts(
        client,
        rows.map((row) => ({
          id: row.id,
          name: row.name,
          expiryDate: row.expiry_date,
          daysLeft: Number(row.days_left),
          autoRenew: row.auto_renew,
        })),
      );

      await client.query('COMMIT');

      // After the commit: a push about a row that rolled back is a message about nothing.
      if (push && raised.length > 0) {
        await push.notifyOwner(company.id, subscriptionExpiryPush(raised));
      }
      results.push({ companyId: company.id, raised: raised.length });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      log('subscriptionReminders failed for company', {
        companyId: company.id,
        error: String((err as Error).message),
      });
    } finally {
      client.release();
    }
  }

  return results;
}

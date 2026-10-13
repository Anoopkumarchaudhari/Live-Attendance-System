import type { PoolClient } from 'pg';
import type {
  Subscription,
  SubscriptionCycle,
  SubscriptionRenewal,
  SubscriptionRenewRequest,
  SubscriptionUpsertRequest,
} from '@liveattendance/shared';

/**
 * Subscriptions and their renewals (0036).
 *
 * Nothing here names a company in a WHERE clause: every caller is inside `withTenant`, and
 * the policies on both tables supply it. The INSERTs carry `company_id` because WITH CHECK
 * needs a value to compare, not because the predicate is being written by hand.
 *
 * `password_enc` is selected by exactly one function, `fetchSubscriptionSecret`. Every
 * other query lists its columns and leaves it out, so the ciphertext cannot reach a list
 * response, a log line or a cache by being selected along with everything else.
 */

/** What changing the saved password means for one edit — see SubscriptionUpsertRequest. */
export type PasswordChange =
  { kind: 'keep' } | { kind: 'clear' } | { kind: 'set'; encrypted: Buffer };

/*
 * `today` is the company's local date, passed in rather than read from now(): the
 * database runs in UTC, and at 02:00 in Kolkata its current_date is still yesterday.
 */
const SUMMARY_COLUMNS = `
  s.id, s.name, s.provider, s.login_url, s.username,
  s.password_enc IS NOT NULL AS has_password,
  s.price, s.currency, s.billing_cycle, s.billing_interval, s.purchase_date, s.expiry_date,
  (s.expiry_date - $1::date) AS days_left,
  s.auto_renew, s.notes, s.created_at, s.updated_at,
  r.last_renewed_on, COALESCE(r.renewal_count, 0) AS renewal_count`;

/*
 * The renewal summary, per subscription. LATERAL so it is one index probe per row on
 * (company_id, subscription_id, renewed_on DESC) rather than an aggregate over every
 * renewal the company has ever recorded.
 */
const RENEWAL_SUMMARY = `
  LEFT JOIN LATERAL (
    SELECT max(renewed_on) AS last_renewed_on, count(*)::int AS renewal_count
      FROM subscription_renewals sr
     WHERE sr.subscription_id = s.id
  ) r ON true`;

function toSubscription(row: Record<string, unknown>): Subscription {
  return {
    id: row.id as string,
    name: row.name as string,
    provider: (row.provider as string | null) ?? null,
    loginUrl: (row.login_url as string | null) ?? null,
    username: (row.username as string | null) ?? null,
    hasPassword: Boolean(row.has_password),
    price: (row.price as string | null) ?? null,
    currency: row.currency as string,
    billingCycle: row.billing_cycle as SubscriptionCycle,
    billingInterval: Number(row.billing_interval),
    purchaseDate: (row.purchase_date as string | null) ?? null,
    expiryDate: (row.expiry_date as string | null) ?? null,
    daysLeft: row.days_left === null ? null : Number(row.days_left),
    autoRenew: Boolean(row.auto_renew),
    notes: (row.notes as string | null) ?? null,
    lastRenewedOn: (row.last_renewed_on as string | null) ?? null,
    renewalCount: Number(row.renewal_count ?? 0),
    createdAt: new Date(row.created_at as string).toISOString(),
    updatedAt: row.updated_at ? new Date(row.updated_at as string).toISOString() : null,
  };
}

/**
 * The company's subscriptions, the soonest to run out first, and the ones that never
 * run out at the end.
 *
 * Unpaged, like the saved-letter list: this is the services one company pays for, which
 * is tens of rows, not a roster. The index on (company_id, expiry_date, name) returns
 * them in this order without a sort.
 */
export async function fetchSubscriptions(
  client: PoolClient,
  today: string,
): Promise<Subscription[]> {
  const { rows } = await client.query(
    `SELECT ${SUMMARY_COLUMNS}
       FROM subscriptions s
       ${RENEWAL_SUMMARY}
      ORDER BY s.expiry_date NULLS LAST, s.name, s.id`,
    [today],
  );
  return rows.map((row) => toSubscription(row as Record<string, unknown>));
}

/** One subscription, or null when it is not this company's. */
export async function fetchSubscription(
  client: PoolClient,
  id: string,
  today: string,
): Promise<Subscription | null> {
  const { rows } = await client.query(
    `SELECT ${SUMMARY_COLUMNS}
       FROM subscriptions s
       ${RENEWAL_SUMMARY}
      WHERE s.id = $2`,
    [today, id],
  );
  const row = rows[0] as Record<string, unknown> | undefined;
  return row ? toSubscription(row) : null;
}

export async function insertSubscription(
  client: PoolClient,
  input: {
    companyId: string;
    userId: string;
    body: SubscriptionUpsertRequest;
    encryptedPassword: Buffer | null;
  },
): Promise<string> {
  const { body } = input;
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO subscriptions
       (company_id, name, provider, login_url, username, password_enc, price, currency,
        billing_cycle, purchase_date, expiry_date, auto_renew, notes, created_by,
        billing_interval)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING id`,
    [
      input.companyId,
      body.name,
      body.provider,
      body.loginUrl,
      body.username,
      input.encryptedPassword,
      body.price,
      body.currency,
      body.billingCycle,
      body.purchaseDate,
      body.expiryDate,
      body.autoRenew,
      body.notes,
      input.userId,
      body.billingInterval,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('INSERT INTO subscriptions … RETURNING returned no row.');
  return row.id;
}

/**
 * Replaces everything about a subscription except, unless asked, its password.
 *
 * Returns false when there is no such subscription in this company, so the route can
 * answer 404 rather than 200 for an edit that changed nothing.
 */
export async function updateSubscription(
  client: PoolClient,
  input: {
    id: string;
    userId: string;
    body: SubscriptionUpsertRequest;
    password: PasswordChange;
  },
): Promise<boolean> {
  const { body, password } = input;
  const { rowCount } = await client.query(
    `UPDATE subscriptions
        SET name = $2, provider = $3, login_url = $4, username = $5,
            -- $6 says whether to touch the column at all; $7 is the new value (or NULL).
            password_enc = CASE WHEN $6::boolean THEN $7::bytea ELSE password_enc END,
            price = $8, currency = $9, billing_cycle = $10,
            purchase_date = $11, expiry_date = $12, auto_renew = $13, notes = $14,
            updated_by = $15, updated_at = now(), billing_interval = $16
      WHERE id = $1`,
    [
      input.id,
      body.name,
      body.provider,
      body.loginUrl,
      body.username,
      password.kind !== 'keep',
      password.kind === 'set' ? password.encrypted : null,
      body.price,
      body.currency,
      body.billingCycle,
      body.purchaseDate,
      body.expiryDate,
      body.autoRenew,
      body.notes,
      input.userId,
      body.billingInterval,
    ],
  );
  return (rowCount ?? 0) > 0;
}

/** Removes one, with its renewals, returning its name — the audit entry needs one. */
export async function deleteSubscription(
  client: PoolClient,
  id: string,
): Promise<{ id: string; name: string } | null> {
  const { rows } = await client.query<{ id: string; name: string }>(
    `DELETE FROM subscriptions WHERE id = $1 RETURNING id, name`,
    [id],
  );
  return rows[0] ?? null;
}

/** The one read of the ciphertext. Null when there is no such subscription here. */
export async function fetchSubscriptionSecret(
  client: PoolClient,
  id: string,
): Promise<{ name: string; encryptedPassword: Buffer | null } | null> {
  const { rows } = await client.query<{ name: string; password_enc: Buffer | null }>(
    `SELECT name, password_enc FROM subscriptions WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  return row ? { name: row.name, encryptedPassword: row.password_enc } : null;
}

/**
 * Records a renewal and moves the subscription's expiry forward, as one step.
 *
 * THE ROW IS LOCKED FIRST. Two Renew presses for the same subscription — a double click,
 * or two tabs — queue here, and the second one sees the expiry the first has just set.
 * Its new date is then no longer AFTER the current one, and it is refused rather than
 * recorded as a second payment.
 *
 * Returns null for a subscription that is not this company's; the lookup runs under RLS,
 * which is also what stops the renewal's foreign key from naming another company's row.
 */
export async function renewSubscription(
  client: PoolClient,
  input: { companyId: string; userId: string; id: string; body: SubscriptionRenewRequest },
): Promise<
  | { ok: true; name: string; previousExpiry: string | null; currency: string }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'not_forward'; currentExpiry: string }
  | { ok: false; reason: 'before_purchase'; purchaseDate: string }
> {
  const { body } = input;
  const { rows } = await client.query<{
    name: string;
    expiry_date: string | null;
    purchase_date: string | null;
    currency: string;
  }>(
    `SELECT name, expiry_date, purchase_date, currency
       FROM subscriptions WHERE id = $1 FOR UPDATE`,
    [input.id],
  );
  const current = rows[0];
  if (!current) return { ok: false, reason: 'not_found' };

  if (current.expiry_date !== null && body.newExpiry <= current.expiry_date) {
    return { ok: false, reason: 'not_forward', currentExpiry: current.expiry_date };
  }
  // Only reachable with no expiry on record. Checked here so it reads as a sentence
  // rather than as the table's CHECK constraint.
  if (current.purchase_date !== null && body.newExpiry < current.purchase_date) {
    return { ok: false, reason: 'before_purchase', purchaseDate: current.purchase_date };
  }

  await client.query(
    `INSERT INTO subscription_renewals
       (company_id, subscription_id, renewed_on, previous_expiry, new_expiry,
        price, currency, notes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      input.companyId,
      input.id,
      body.renewedOn,
      current.expiry_date,
      body.newExpiry,
      body.price,
      current.currency,
      body.notes,
      input.userId,
    ],
  );

  // The price only moves when one was given: a renewal recorded without an amount says
  // nothing about what the next one will cost.
  await client.query(
    `UPDATE subscriptions
        SET expiry_date = $2,
            price = COALESCE($3, price),
            updated_by = $4, updated_at = now()
      WHERE id = $1`,
    [input.id, body.newExpiry, body.price, input.userId],
  );

  return {
    ok: true,
    name: current.name,
    previousExpiry: current.expiry_date,
    currency: current.currency,
  };
}

/** One subscription's renewals, newest first, with who recorded each. */
export async function fetchRenewals(
  client: PoolClient,
  subscriptionId: string,
): Promise<SubscriptionRenewal[]> {
  const { rows } = await client.query(
    `SELECT r.id, r.renewed_on, r.previous_expiry, r.new_expiry, r.price, r.currency,
            r.notes, r.created_at, u.name AS renewed_by
       FROM subscription_renewals r
       LEFT JOIN users u ON u.id = r.created_by
      WHERE r.subscription_id = $1
      ORDER BY r.renewed_on DESC, r.created_at DESC`,
    [subscriptionId],
  );
  return rows.map((row) => ({
    id: row.id as string,
    renewedOn: row.renewed_on as string,
    previousExpiry: (row.previous_expiry as string | null) ?? null,
    newExpiry: row.new_expiry as string,
    price: (row.price as string | null) ?? null,
    currency: row.currency as string,
    notes: (row.notes as string | null) ?? null,
    renewedBy: (row.renewed_by as string | null) ?? null,
    createdAt: new Date(row.created_at as string).toISOString(),
  }));
}

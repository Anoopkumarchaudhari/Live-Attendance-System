-- 0037_subscription_billing.sql — "every N months", "every N years", and pay-per-use
--
-- WHAT CHANGED SINCE 0036
--
-- 0036 offered five fixed cycles: monthly, quarterly, half-yearly, yearly and one-time.
-- Real plans fit none of them often enough to matter — billed every two months, a domain
-- paid three years at a time, a cloud account billed by what was used and with no term at
-- all. A list long enough to cover them would be a list of every number.
--
-- So a cycle is now a UNIT AND A COUNT, plus the two that have no term:
--
--   monthly      + billing_interval    every N months (1 = monthly, 3 = quarterly, …)
--   yearly       + billing_interval    every N years
--   one_time                           bought outright
--   pay_per_use                        billed by usage — nothing to renew on a date
--
-- The two retired values are rewritten as what they always meant: quarterly is every 3
-- months, half-yearly every 6. Renewal history is untouched; it never stored a cycle.
--
-- FORCE ROW LEVEL SECURITY applies to the table OWNER, which is the role running this
-- migration — without lifting it, the rewrite below matches no rows and silently leaves
-- them on a value the new CHECK refuses, failing the migration (see 0035). It is restored
-- before COMMIT.

BEGIN;

ALTER TABLE subscriptions NO FORCE ROW LEVEL SECURITY;

/*
 * 1 for everything that is not recurring, so the column never says "every 5" about a
 * one-time purchase. 99 is a bound, not a policy — a plan billed every hundred months is
 * a typing mistake.
 */
ALTER TABLE subscriptions
  ADD COLUMN billing_interval smallint NOT NULL DEFAULT 1;

ALTER TABLE subscriptions DROP CONSTRAINT subscriptions_billing_cycle_check;

UPDATE subscriptions SET billing_cycle = 'monthly', billing_interval = 3
 WHERE billing_cycle = 'quarterly';
UPDATE subscriptions SET billing_cycle = 'monthly', billing_interval = 6
 WHERE billing_cycle = 'half_yearly';

ALTER TABLE subscriptions
  /* Mirrors SUBSCRIPTION_CYCLES. */
  ADD CONSTRAINT subscriptions_billing_cycle_check
    CHECK (billing_cycle IN ('monthly', 'yearly', 'one_time', 'pay_per_use')),
  ADD CONSTRAINT subscriptions_billing_interval_check
    CHECK (billing_interval BETWEEN 1 AND 99),
  ADD CONSTRAINT subscriptions_interval_only_when_recurring
    CHECK (billing_cycle IN ('monthly', 'yearly') OR billing_interval = 1);

ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;

COMMIT;

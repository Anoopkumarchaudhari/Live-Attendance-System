-- 0036_subscriptions.sql — what the company pays for, how to sign in to it, and when it runs out
--
-- WHAT THIS IS
--
-- Not attendance. The services a company pays for to keep running — the accounting
-- package, the domain its email lives on, the hosting, the CCTV cloud plan, the antivirus
-- licence — each with the login that manages it and the day it lapses. Today those live
-- in a notebook, a spreadsheet or one person's memory, and the failure is always the same
-- one: a domain nobody renewed, and the company's email stops on a Monday morning.
--
-- TWO TABLES
--
--   subscriptions          One row per service: what it is, who provides it, where and as
--                          whom to sign in, what it costs, and until when it is paid.
--
--   subscription_renewals  One row per renewal, APPENDED AND NEVER EDITED. "When did we last
--                          pay for this, and how much?" is a question about the past, and
--                          its answer must not move when somebody later edits the price or
--                          the expiry on the subscription itself.
--
-- THE PASSWORD IS ENCRYPTED, NOT HASHED
--
-- It is the password for somebody ELSE'S website, stored so that the owner can read it
-- back — a hash would be useless for that. It is AES-256-GCM under FIELD_ENCRYPTION_KEY
-- (crypto.service), the same as the Aadhaar column: a database dump or a backup on its own
-- does not contain it. It is never part of the list; it is read one subscription at a
-- time, and every read is written to the audit log with who asked.

BEGIN;

CREATE TABLE subscriptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,

  name            text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 120),
  provider        text CHECK (length(provider) <= 120),

  /*
   * Where to sign in, or to renew. http(s) ONLY — the console renders it as a link, and a
   * `javascript:` URL in an href is script that runs on the owner's click. The shared
   * schema refuses one first; this is what refuses it if anything ever writes around it.
   */
  login_url       text CHECK (login_url ~* '^https?://' AND length(login_url) <= 2000),
  username        text CHECK (length(username) <= 200),
  /* [12-byte IV][16-byte auth tag][ciphertext] — see crypto.service. NULL = none saved. */
  password_enc    bytea,

  /* NULL is "not entered", which is not the same as free. */
  price           numeric(12,2) CHECK (price >= 0),
  currency        text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  /* Mirrors SUBSCRIPTION_CYCLES. */
  billing_cycle   text NOT NULL DEFAULT 'yearly'
                  CHECK (billing_cycle IN ('monthly', 'quarterly', 'half_yearly', 'yearly', 'one_time')),

  purchase_date   date,
  /* NULL for something bought outright — a lifetime licence never runs out. */
  expiry_date     date,
  auto_renew      boolean NOT NULL DEFAULT false,
  notes           text CHECK (length(notes) <= 2000),

  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  /* NULL until somebody edits it, as on saved_letters (0031). */
  updated_by      uuid REFERENCES users(id),
  updated_at      timestamptz,

  CONSTRAINT subscriptions_expiry_after_purchase
    CHECK (expiry_date IS NULL OR purchase_date IS NULL OR expiry_date >= purchase_date)
);

-- The list is one company's subscriptions, the soonest to run out first.
CREATE INDEX subscriptions_by_expiry
  ON subscriptions (company_id, expiry_date NULLS LAST, name);

CREATE TABLE subscription_renewals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,

  /*
   * FK checks run without RLS, so this alone would accept another company's subscription.
   * The renew route finds the subscription under RLS — and locks it — before it inserts,
   * and that lookup is what keeps a renewal inside its own company.
   */
  subscription_id  uuid NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,

  /* The day it was paid for, and the paid-up-until it moved from and to. */
  renewed_on       date NOT NULL,
  previous_expiry  date,
  new_expiry       date NOT NULL CHECK (new_expiry > renewed_on),

  /* What THIS renewal cost — copied, so a later price change does not rewrite it. */
  price            numeric(12,2) CHECK (price >= 0),
  currency         text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  notes            text CHECK (length(notes) <= 500),

  created_by       uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),

  /*
   * A renewal moves the date FORWARD. This is also what stops a double-clicked Renew from
   * recording the same payment twice: the second request locks the row after the first
   * has moved its expiry, and the same new date is no longer after it.
   */
  CONSTRAINT subscription_renewals_moves_forward
    CHECK (previous_expiry IS NULL OR new_expiry > previous_expiry)
);

-- One subscription's history, newest first.
CREATE INDEX subscription_renewals_by_subscription
  ON subscription_renewals (company_id, subscription_id, renewed_on DESC, created_at DESC);

-- ---------------------------------------------------------------------------
-- Grants and RLS
-- ---------------------------------------------------------------------------
-- Stated, not the control — see 0017. The policies below are.
GRANT SELECT, INSERT, UPDATE, DELETE ON subscriptions TO liveattendance_app;
-- No UPDATE or DELETE: a renewal is history. The rows go with their subscription, through
-- the cascade, which runs as the table owner and needs no grant here.
GRANT SELECT, INSERT ON subscription_renewals TO liveattendance_app;

ALTER TABLE subscriptions         ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions         FORCE  ROW LEVEL SECURITY;
ALTER TABLE subscription_renewals ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscription_renewals FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON subscriptions
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

CREATE POLICY tenant_isolation ON subscription_renewals
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

/**
 * THE OWNER, AND NOBODY ELSE — not staff, and not a delegate.
 *
 * These rows hold working logins to the company's accounts. A read-only delegate who can
 * read one has not been given a view of the console; they have been given the company's
 * domain, its accounts package and its bank-linked billing. 'subscriptions' is absent from
 * DELEGATE_AREAS for the same reason, so the route guard refuses a delegate before this
 * policy is ever asked.
 */
CREATE POLICY owner_only ON subscriptions
  AS RESTRICTIVE FOR ALL
  USING      (public.app_is_owner())
  WITH CHECK (public.app_is_owner());

CREATE POLICY owner_only ON subscription_renewals
  AS RESTRICTIVE FOR ALL
  USING      (public.app_is_owner())
  WITH CHECK (public.app_is_owner());

COMMIT;

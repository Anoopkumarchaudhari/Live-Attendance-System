-- 0038_delegate_change_access.sql — a delegate may be allowed to CHANGE a screen, not only view it
--
-- WHAT CHANGES
--
-- 0019 made a delegate ("Designate Owner") an account that could look and never touch.
-- Owners asked for the next step: a manager who approves leave while they are away, a
-- clerk who keeps the holiday calendar, somebody who sends the offer letters. Today the
-- only way to give that is the owner's password, which is exactly what delegates exist to
-- replace. So each granted screen now has a level:
--
--   permissions        screens the account may open and read (unchanged)
--   write_permissions  screens on which it may also change things — always a subset
--
-- HOW A CHANGE IS MADE, AND WHAT STILL HOLDS
--
-- A delegate's reads are exactly as before: role 'viewer', a READ ONLY transaction, no
-- owner-gated policy satisfied. A request that CHANGES something is admitted only when the
-- route guard maps that route to a screen on the account's write list (route by route —
-- see delegateAccess.service.ts — never by guessing from the URL). It then runs with the
-- owner's authority: app.role = 'owner' and app.user_id = the company owner, because every
-- `decided_by`, `created_by` and `written_by` in the schema references `users`, where a
-- delegate deliberately has no row (0019). What makes that honest rather than a disguise
-- is the audit trail — see audit_log.delegate_id below.
--
-- Within a company, which screen a write belongs to is the route guard's call, not a
-- policy's: RLS here separates companies and roles, not screens. That is the same line the
-- rest of the schema draws.
--
-- LETTERS AND SUBSCRIPTIONS BECOME GRANTABLE, and their tables were the one place a viewer
-- was refused at the database even for reading (0029, 0030, 0036: `owner_only` FOR ALL).
-- Their reasons were good ones — a signature and stamp, a named person's pay, working
-- logins to the company's accounts — and they are now the owner's call to make, screen by
-- screen, rather than nobody's. The console says what each of those screens exposes
-- before it is ticked. Reads open to a viewer; every write stays owner-only at the policy,
-- which a delegate satisfies only through a change the guard has admitted.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. The change list.
-- ---------------------------------------------------------------------------

ALTER TABLE delegates
  ADD COLUMN write_permissions text[] NOT NULL DEFAULT '{}';

/*
 * A screen they may change is a screen they may see. The route that saves the grid
 * already folds the change list into the view list; this is what makes an account that
 * may change a screen it cannot open unrepresentable rather than merely unlikely.
 * `<@` is "is contained by", and every existing row ('{}') satisfies it.
 */
ALTER TABLE delegates
  ADD CONSTRAINT delegate_changes_are_viewable
  CHECK (write_permissions <@ permissions);

-- ---------------------------------------------------------------------------
-- 2. Whose hand made the change.
-- ---------------------------------------------------------------------------

/*
 * Set by withTenant, transaction-local like every other app.* setting, and only when a
 * delegate's change has been admitted. Empty otherwise.
 */
CREATE FUNCTION public.app_delegate_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.delegate_id', true), '')::uuid $$;

/*
 * STAMPED BY A DEFAULT, NOT BY THE ROUTES.
 *
 * Forty-odd routes write audit rows, and a column each had to remember to fill would be
 * filled by thirty-nine of them. A default is read from the transaction the row is written
 * in — the same one the change happens in — so a change made on a delegate's behalf cannot
 * be recorded without naming them, whichever route made it.
 *
 * NO FOREIGN KEY, deliberately. A deleted delegate takes their account with them, and the
 * history of what they did must stay. `actor_id` still names the owner whose authority the
 * change ran under; this names the person who actually pressed the button.
 *
 * Existing rows get NULL: the default is evaluated once for them, here, where the setting
 * is unset — and none of them was made by a delegate, since none could be.
 */
ALTER TABLE audit_log
  ADD COLUMN delegate_id uuid DEFAULT public.app_delegate_id();

-- ---------------------------------------------------------------------------
-- 3. Letters and subscriptions: a viewer may read; only the owner's authority writes.
--
-- Each `owner_only FOR ALL` is split by command. RESTRICTIVE throughout, so these narrow
-- what tenant_isolation admits and never widen it. 'system' stays out, as before: no job
-- reads or writes these tables.
-- ---------------------------------------------------------------------------

DROP POLICY owner_only ON letter_templates;
DROP POLICY owner_only ON letter_signing;
DROP POLICY owner_only ON saved_letters;
DROP POLICY owner_only ON subscriptions;
DROP POLICY owner_only ON subscription_renewals;

-- letter_templates
CREATE POLICY owner_or_viewer_reads ON letter_templates
  AS RESTRICTIVE FOR SELECT
  USING (public.app_is_owner() OR public.app_role() = 'viewer');
CREATE POLICY owner_inserts ON letter_templates
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_is_owner());
CREATE POLICY owner_updates ON letter_templates
  AS RESTRICTIVE FOR UPDATE
  USING (public.app_is_owner()) WITH CHECK (public.app_is_owner());
CREATE POLICY owner_deletes ON letter_templates
  AS RESTRICTIVE FOR DELETE
  USING (public.app_is_owner());

-- letter_signing
CREATE POLICY owner_or_viewer_reads ON letter_signing
  AS RESTRICTIVE FOR SELECT
  USING (public.app_is_owner() OR public.app_role() = 'viewer');
CREATE POLICY owner_inserts ON letter_signing
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_is_owner());
CREATE POLICY owner_updates ON letter_signing
  AS RESTRICTIVE FOR UPDATE
  USING (public.app_is_owner()) WITH CHECK (public.app_is_owner());
CREATE POLICY owner_deletes ON letter_signing
  AS RESTRICTIVE FOR DELETE
  USING (public.app_is_owner());

-- saved_letters
CREATE POLICY owner_or_viewer_reads ON saved_letters
  AS RESTRICTIVE FOR SELECT
  USING (public.app_is_owner() OR public.app_role() = 'viewer');
CREATE POLICY owner_inserts ON saved_letters
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_is_owner());
CREATE POLICY owner_updates ON saved_letters
  AS RESTRICTIVE FOR UPDATE
  USING (public.app_is_owner()) WITH CHECK (public.app_is_owner());
CREATE POLICY owner_deletes ON saved_letters
  AS RESTRICTIVE FOR DELETE
  USING (public.app_is_owner());

-- subscriptions
CREATE POLICY owner_or_viewer_reads ON subscriptions
  AS RESTRICTIVE FOR SELECT
  USING (public.app_is_owner() OR public.app_role() = 'viewer');
CREATE POLICY owner_inserts ON subscriptions
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_is_owner());
CREATE POLICY owner_updates ON subscriptions
  AS RESTRICTIVE FOR UPDATE
  USING (public.app_is_owner()) WITH CHECK (public.app_is_owner());
CREATE POLICY owner_deletes ON subscriptions
  AS RESTRICTIVE FOR DELETE
  USING (public.app_is_owner());

-- subscription_renewals — append-only by grant (0036), so only reads and inserts matter.
CREATE POLICY owner_or_viewer_reads ON subscription_renewals
  AS RESTRICTIVE FOR SELECT
  USING (public.app_is_owner() OR public.app_role() = 'viewer');
CREATE POLICY owner_inserts ON subscription_renewals
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_is_owner());

COMMIT;

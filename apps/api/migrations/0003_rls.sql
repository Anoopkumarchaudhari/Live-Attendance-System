-- 0003_rls.sql — Row-Level Security
--
-- CORRECTION vs CLAUDE.md §2.3 and Technical Documentation §7.
--
-- Both documents create the second-layer policies (`self_or_owner`, `edit_today_only`)
-- as PERMISSIVE, which is the CREATE POLICY default. PostgreSQL combines permissive
-- policies for the same command with OR. Because `tenant_isolation` is PERMISSIVE and
-- FOR ALL, it already permits every row in the company on every command — so adding a
-- narrower permissive policy beside it widens access and restricts nothing.
--
-- Concretely, as specified:
--   * an employee SELECTing attendance gets the whole company's rows
--     (Phase 9 Definition of Done would fail)
--   * an owner UPDATEing yesterday's check-in succeeds
--     (Phase 8 Definition of Done would fail)
--
-- The fix is `AS RESTRICTIVE`, which ANDs. Restrictive policies only ever subtract, and
-- they are inert unless at least one permissive policy already granted the row — which
-- is why `tenant_isolation` stays permissive and everything else becomes restrictive.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Context accessors
-- ---------------------------------------------------------------------------
-- current_setting(x, true) returns NULL for an unset GUC, so `company_id = NULL`
-- yields NULL, which is not true, which filters the row. That is what makes
-- "no context set -> zero rows" work.
--
-- It does NOT survive an empty string: set_config('app.company_id', '', true)
-- makes ''::uuid raise 22P02 and takes down the request instead of denying it.
-- nullif() collapses both cases to the same safe NULL.
--
-- These are plain SECURITY INVOKER functions owned by liveattendance_owner. Policy
-- expressions store function references by OID, so an app-role function of the same
-- name in an earlier search_path schema cannot shadow them; schema-qualifying below
-- is defence in depth, not the primary control.

CREATE FUNCTION public.app_company_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.company_id', true), '')::uuid $$;

CREATE FUNCTION public.app_user_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION public.app_role() RETURNS text
  LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.role', true), '') $$;

CREATE FUNCTION public.app_today() RETURNS date
  LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT nullif(current_setting('app.today', true), '')::date $$;

-- app_is_owner() is deliberately strict: an unset app.role returns NULL, and
-- `NULL = 'owner'` is NULL, so an owner-gated policy denies rather than allows when
-- context is missing. Background jobs that legitimately act company-wide
-- (markAbsent, payrollSnapshot) MUST set app.role = 'owner' in their transaction,
-- or their `NOT EXISTS (SELECT 1 FROM attendance ...)` subquery silently sees zero
-- rows and re-inserts absences for everyone.
CREATE FUNCTION public.app_is_owner() RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT public.app_role() = 'owner' $$;

REVOKE CREATE ON SCHEMA public FROM liveattendance_app;

-- ---------------------------------------------------------------------------
-- 2. Tenant isolation — the one PERMISSIVE policy per table
-- ---------------------------------------------------------------------------
-- USING filters read/update/delete; WITH CHECK filters what may be written.
-- Without WITH CHECK an INSERT could place a row into another company.
--
-- `companies` and `otp_challenges` are intentionally absent:
--   companies       — the row the predicate resolves against; guarded at the route layer
--   otp_challenges  — pre-auth, no tenant exists yet

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users', 'compensation', 'attendance', 'punches', 'leave_requests',
    'attendance_rules', 'holidays', 'payroll_snapshots', 'audit_log',
    'refresh_sessions'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE  ROW LEVEL SECURITY', t);
    EXECUTE format($f$
      CREATE POLICY tenant_isolation ON %I
        AS PERMISSIVE FOR ALL
        USING      (company_id = public.app_company_id())
        WITH CHECK (company_id = public.app_company_id())
    $f$, t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Second layer — an employee sees only themselves
-- ---------------------------------------------------------------------------
-- RESTRICTIVE, so this ANDs with tenant_isolation instead of ORing with it.
-- FOR SELECT only: a write never consults it, which is what keeps the sync worker's
-- per-company batching valid (§4.3 — it replays with app.company_id alone).

CREATE POLICY self_or_owner ON attendance
  AS RESTRICTIVE FOR SELECT
  USING (public.app_is_owner() OR user_id = public.app_user_id());

CREATE POLICY self_or_owner ON punches
  AS RESTRICTIVE FOR SELECT
  USING (public.app_is_owner() OR user_id = public.app_user_id());

CREATE POLICY self_or_owner ON compensation
  AS RESTRICTIVE FOR SELECT
  USING (public.app_is_owner() OR user_id = public.app_user_id());

CREATE POLICY self_or_owner ON payroll_snapshots
  AS RESTRICTIVE FOR SELECT
  USING (public.app_is_owner() OR user_id = public.app_user_id());

-- An employee may read their own leave requests and file new ones; only the owner
-- decides them. The UPDATE guard is what stops an employee approving their own leave
-- with a crafted request — the exclusion constraint would happily accept it otherwise.
CREATE POLICY self_or_owner ON leave_requests
  AS RESTRICTIVE FOR SELECT
  USING (public.app_is_owner() OR user_id = public.app_user_id());

CREATE POLICY owner_decides ON leave_requests
  AS RESTRICTIVE FOR UPDATE
  USING      (public.app_is_owner())
  WITH CHECK (public.app_is_owner());

-- Sessions are personal, and unlike `users` this does not break login: the token is
-- verified before any row here is read, so app.user_id always exists by then. The
-- owner is excluded deliberately — "revoke all sessions" is a self-service control
-- in §8.2, not a way to read whose devices a colleague uses.
CREATE POLICY self_only ON refresh_sessions
  AS RESTRICTIVE FOR ALL
  USING      (user_id = public.app_user_id())
  WITH CHECK (user_id = public.app_user_id());

-- ---------------------------------------------------------------------------
-- 4. Attendance is editable by the owner, today only
-- ---------------------------------------------------------------------------
-- USING tests the row as it currently stands; WITH CHECK tests the row after the
-- update. Both are needed — with USING alone, an owner could rewrite yesterday by
-- first moving work_date, and with WITH CHECK alone they could move today's row
-- into the past.
--
-- app_today() carries the company's LOCAL date from companies.timezone. No policy
-- may hardcode a zone; a company outside IST must not be judged on an Indian day.

CREATE POLICY edit_today_only ON attendance
  AS RESTRICTIVE FOR UPDATE
  USING      (public.app_is_owner() AND work_date = public.app_today())
  WITH CHECK (public.app_is_owner() AND work_date = public.app_today());

-- Without this, DELETE is the way around edit_today_only: tenant_isolation is
-- FOR ALL, so an owner could delete an inconvenient historic row and let markAbsent
-- rebuild it. Attendance history is meant to be correctable, not disposable.
CREATE POLICY delete_today_only ON attendance
  AS RESTRICTIVE FOR DELETE
  USING (public.app_is_owner() AND work_date = public.app_today());

-- Punches are the evidence behind the derived attendance row. Nothing deletes them
-- through the app; the retention job nulls photo_key, it does not drop rows.
CREATE POLICY no_delete ON punches
  AS RESTRICTIVE FOR DELETE
  USING (false);

-- ---------------------------------------------------------------------------
-- 5. Owner-only writes
-- ---------------------------------------------------------------------------

CREATE POLICY owner_writes ON compensation
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_is_owner());

CREATE POLICY owner_writes ON attendance_rules
  AS RESTRICTIVE FOR UPDATE
  USING      (public.app_is_owner())
  WITH CHECK (public.app_is_owner());

CREATE POLICY owner_writes ON holidays
  AS RESTRICTIVE FOR ALL
  USING      (public.app_is_owner())
  WITH CHECK (public.app_is_owner());

-- Invariant 5 says compensation is append-only, but nothing in 0002_roles.sql
-- enforced it — the blanket GRANT covered UPDATE and DELETE. A REVOKE makes the
-- invariant true rather than merely intended, exactly as audit_log's does.
-- A salary change INSERTs a row with a later effective_from; §5.4's segment
-- splitting depends on the old row still being there.
REVOKE UPDATE, DELETE ON compensation FROM liveattendance_app;

-- ---------------------------------------------------------------------------
-- 6. Two restrictions deliberately NOT applied — read before adding them
-- ---------------------------------------------------------------------------
--
-- (a) Self-scoping `users`.
--     Tempting: password_hash, aadhaar_cipher and colleagues' addresses are readable
--     by any authenticated employee in the company today. But employee login resolves
--     a user by email + company code BEFORE app.user_id exists. A restrictive
--     self-policy on users returns zero rows for that lookup and login breaks for
--     everyone. Fix the exposure by column selection in db/queries/ and by never
--     returning those columns from a list endpoint, or move the login lookup to a
--     narrowly-scoped SECURITY DEFINER function — not with a policy here.
--
-- (b) Restricting `punches` INSERT to user_id = app_user_id().
--     This would stop a route that trusts a body-supplied user_id. It also breaks
--     §4.3: the sync worker batches by company and sets ONLY app.company_id, so a
--     policy needing app.user_id fails every replayed punch. Per-company batching is
--     what makes 2,000 queued punches 20 transactions instead of 2,000. Enforce
--     user_id from the JWT at the route layer instead, and keep the batching.
--
-- Both are route-layer obligations that RLS is not covering. Track them as such.

COMMIT;

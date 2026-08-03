-- 0006_sync_context.sql — a context for work with no authenticated user behind it
--
-- THE PROBLEM
--
-- §4.3 states: "Only app.company_id is needed for the replay. The WITH CHECK
-- predicate depends on company_id alone and self_or_owner is FOR SELECT only, so a
-- write never consults it."
--
-- That was true of the spec's PERMISSIVE policies, where tenant_isolation FOR ALL
-- already permitted everything and the narrower policies ORed in without subtracting.
-- Once they are RESTRICTIVE (0003, and see the note there for why they must be), the
-- claim stops holding in two places:
--
--   1. §4.4 requires the drain to "re-derive the attendance row from all punches for
--      that user+date". That is a SELECT on punches, and self_or_owner IS consulted
--      on SELECT. With no app.user_id and no app.role, the drain reads zero punches
--      and derives an empty day.
--
--   2. That re-derivation then UPDATEs attendance, and edit_today_only is FOR UPDATE.
--      With app.role unset, app_is_owner() is NULL, so the update matches no rows and
--      the punch lands without ever reaching the attendance row.
--
-- Both fail silently — zero rows affected, no error — which is the worst possible
-- shape for a bug on the durability path.
--
-- THE APPROACH
--
-- A third value for app.role: 'system'. It marks work the server performs on a
-- company's behalf with no authenticated user in the picture — the sync replay, the
-- employee join flow, and later the markAbsent and payroll jobs.
--
-- Why this is not a hole:
--
--   * 'system' is UNFORGEABLE FROM A TOKEN. The user_role enum is ('owner',
--     'employee'), and AccessTokenClaims validates the role claim against exactly
--     those two. No JWT can carry it, whatever an attacker signs.
--   * It is set only by withCompany(), which a route must choose deliberately.
--     withTenant() — the path every authenticated request takes — always sets the
--     role from a verified claim and can never produce it.
--   * It does not widen tenancy. tenant_isolation is untouched, so a system
--     transaction still sees exactly one company: the one it set.
--
-- What it grants is the ability to act across users WITHIN one company, which is
-- precisely what a sync drain and a nightly job need and what a request-scoped
-- context must never have.

BEGIN;

CREATE FUNCTION public.app_is_system() RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT public.app_role() = 'system' $$;

-- Owner or system: the two contexts allowed to see a whole company's rows.
CREATE FUNCTION public.app_sees_all_users() RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT public.app_role() IN ('owner', 'system') $$;

-- Policies are replaced rather than edited — CREATE OR REPLACE POLICY does not exist.
DROP POLICY self_or_owner ON attendance;
DROP POLICY self_or_owner ON punches;
DROP POLICY self_or_owner ON compensation;
DROP POLICY self_or_owner ON payroll_snapshots;
DROP POLICY self_or_owner ON leave_requests;

CREATE POLICY self_or_owner ON attendance
  AS RESTRICTIVE FOR SELECT
  USING (public.app_sees_all_users() OR user_id = public.app_user_id());

CREATE POLICY self_or_owner ON punches
  AS RESTRICTIVE FOR SELECT
  USING (public.app_sees_all_users() OR user_id = public.app_user_id());

CREATE POLICY self_or_owner ON compensation
  AS RESTRICTIVE FOR SELECT
  USING (public.app_sees_all_users() OR user_id = public.app_user_id());

CREATE POLICY self_or_owner ON payroll_snapshots
  AS RESTRICTIVE FOR SELECT
  USING (public.app_sees_all_users() OR user_id = public.app_user_id());

CREATE POLICY self_or_owner ON leave_requests
  AS RESTRICTIVE FOR SELECT
  USING (public.app_sees_all_users() OR user_id = public.app_user_id());

-- The owner's edit window is unchanged: still today only, still owner only. The
-- system branch is what lets a queued punch update the row it belongs to.
--
-- Note that the two branches are NOT equivalent. A system update re-derives first_in,
-- last_out, worked_minutes and live_status from the punch set; it never writes the
-- edit_* columns, which is §4.4's rule that an owner's correction is never
-- overwritten by a sync. That rule lives in intents.ts, where the UPDATE is written,
-- because a policy cannot express "these columns but not those".
DROP POLICY edit_today_only ON attendance;

CREATE POLICY edit_today_only ON attendance
  AS RESTRICTIVE FOR UPDATE
  USING (
    public.app_is_system()
    OR (public.app_is_owner() AND work_date = public.app_today())
  )
  WITH CHECK (
    public.app_is_system()
    OR (public.app_is_owner() AND work_date = public.app_today())
  );

-- Deletion is deliberately NOT extended to system. Nothing in the sync path deletes
-- attendance, and a drain that could would be able to erase history on a bad replay.
-- delete_today_only stays owner-and-today.

COMMIT;

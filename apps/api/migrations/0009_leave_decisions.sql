-- 0009_leave_decisions.sql — approving leave has to write two tables at once
--
-- THE PROBLEM
--
-- §9's Definition of Done: "Leave request -> owner approval -> the day flips to
-- `leave` on both calendars." Approving therefore has to do two things atomically:
--
--   1. UPDATE leave_requests   — gated by `owner_decides` (owner only)
--   2. write attendance rows for every day in the range — gated by `edit_today_only`
--      (owner AND work_date = today)
--
-- No single context satisfies both. Leave is normally requested for FUTURE dates, and
-- may be approved retroactively over a day already marked absent, so the attendance
-- write is almost never for today:
--
--   * as 'owner'  -> the leave_requests update succeeds, the attendance update
--                    silently matches zero rows, and the calendar never flips
--   * as 'system' -> attendance succeeds, but owner_decides rejects the decision
--
-- Splitting it across two transactions would leave the pair able to disagree: an
-- approved request with no leave days, or leave days with no approval.
--
-- THE FIX
--
-- Let 'system' decide leave, the same way 0006 let it re-derive attendance and 0008
-- let it read holidays. The whole operation then runs in one transaction under one
-- context.
--
-- This does NOT let an employee approve their own leave. `app.role = 'system'` is
-- unforgeable from a token — the user_role enum and AccessTokenClaims admit only
-- 'owner' and 'employee' — and it is set exclusively by withCompany(), which a route
-- has to choose deliberately. The authorisation lives at the route: the decision
-- endpoint is behind requireOwner. What changes here is only which database context
-- may carry out an action the route has already authorised.
--
-- The alternative considered and rejected: switching app.role mid-transaction, owner
-- for one statement and system for the next. It works, and it makes the security
-- model depend on statement ORDER inside a function body — much easier to break
-- accidentally than a policy that says what it means.

BEGIN;

DROP POLICY owner_decides ON leave_requests;

CREATE POLICY owner_decides ON leave_requests
  AS RESTRICTIVE FOR UPDATE
  USING      (public.app_sees_all_users())
  WITH CHECK (public.app_sees_all_users());

-- An employee may still FILE a request — that is tenant_isolation plus the
-- self_or_owner SELECT policy, both unchanged. What they cannot do is decide one:
-- INSERT is restricted to their own user_id below, and UPDATE is now owner-or-system.
CREATE POLICY self_files ON leave_requests
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (
    public.app_sees_all_users()
    OR user_id = public.app_user_id()
  );

-- Nobody deletes a leave request. A withdrawn one is rejected, which keeps the record
-- of what was asked for and what was decided.
CREATE POLICY no_delete ON leave_requests
  AS RESTRICTIVE FOR DELETE
  USING (false);

COMMIT;

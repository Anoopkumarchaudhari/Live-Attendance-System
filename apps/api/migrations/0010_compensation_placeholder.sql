-- Let the placeholder compensation row be filled in, and only the placeholder.
--
-- THE BUG. Approving an employee inserts a compensation row dated their joining day
-- with monthly_salary NULL — "not configured", which is what makes the roster show a
-- Set button rather than a misleading zero. compensation is UNIQUE (user_id,
-- effective_from), and 0003 revoked UPDATE and DELETE from the app role because §5.4's
-- mid-month segment splitting depends on old rows still being there.
--
-- Together those mean the owner CANNOT set a salary on the day they approve somebody:
-- the placeholder already occupies that date, the insert hits 23505, and the screen
-- says "a change is already recorded from that date" about a row that records nothing.
-- Hiring and paying are one action, and the first day is exactly when it happens.
--
-- THE FIX, and its limit. A row whose monthly_salary IS NULL has no payroll meaning —
-- it contributes nothing to any segment and no payslip can have been issued from it —
-- so replacing it destroys no history. A row that HAS a salary stays immutable, which
-- is the invariant 0003 was protecting. That distinction is enforced here by a
-- RESTRICTIVE policy rather than left to the query, so a future caller cannot opt out
-- of it by writing a different UPDATE.

GRANT UPDATE ON compensation TO liveattendance_app;

-- RESTRICTIVE, so it ANDs with tenant_isolation instead of widening it: an update must
-- satisfy both this and the company predicate.
--
-- USING decides which rows may be targeted — only unconfigured ones. WITH CHECK is
-- deliberately permissive: the whole point is to write a salary INTO the row, so the
-- post-image necessarily has one and a matching WITH CHECK would reject every update
-- this policy exists to allow.
CREATE POLICY fill_placeholder_only ON compensation
  AS RESTRICTIVE FOR UPDATE
  USING (monthly_salary IS NULL)
  WITH CHECK (true);

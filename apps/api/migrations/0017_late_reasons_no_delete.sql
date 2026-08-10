-- 0017_late_reasons_no_delete.sql — closing a hole 0016 believed it had already closed
--
-- WHAT 0016 CLAIMED
--
-- "NO DELETE, deliberately and as the control rather than as an oversight… Removing the
-- privilege is stronger than a policy." It granted SELECT, INSERT and UPDATE and left
-- DELETE out, and took that omission to be the enforcement.
--
-- WHY IT WAS NOT
--
-- 0002 attached DEFAULT PRIVILEGES to liveattendance_owner:
--
--   ALTER DEFAULT PRIVILEGES FOR ROLE liveattendance_owner IN SCHEMA public
--     GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO liveattendance_app;
--
-- Migrations run as liveattendance_owner in production, so every table they create is
-- granted all four the moment it exists. Naming three of them in a GRANT adds nothing
-- and removes nothing — DELETE was already there.
--
-- WHY NO TEST CAUGHT IT, which is the more useful half of this note. The test harness
-- applies migrations as its own superuser and reassigns ownership afterwards, so those
-- default privileges never fire there: the app role genuinely lacked DELETE, the
-- isolation test's `expectRejected(… DELETE FROM late_reasons)` saw its 42501, and the
-- suite agreed with a claim that was false everywhere else. An assertion can only see
-- the database it is run against, and that database was built a different way from the
-- real one. 0012 and 0015 both hit the same seam from the other side and left notes
-- about it; this is what it costs when the difference runs the other way.
--
-- THE FIX IS BOTH LAYERS, because they fail in different directions:
--
--   * The REVOKE is what actually removes the ability, and it survives anything the
--     policies are later edited into.
--   * The POLICY is what survives the GRANT coming back — a future migration that runs
--     `GRANT ALL`, or another ALTER DEFAULT PRIVILEGES, silently re-opens a revoke and
--     cannot re-open this.
--
-- Same pair the rest of the schema already uses: audit_log is REVOKEd in 0002, punches
-- carry `no_delete USING (false)` in 0003.
--
-- WHAT IT PROTECTS. A late check-in must not be able to end up with no explanation once
-- it has one — that is the state the punch route refuses to create in the first place.
-- Wording can be corrected on the day (self_edits); the fact that something was said
-- cannot be withdrawn, by the employee who said it or by the employer it was said to.

BEGIN;

REVOKE DELETE ON late_reasons FROM liveattendance_app;

-- USING (false) matches no row for anybody, in any context — including 'system'. The
-- drain writes reasons and re-derives days; it has never had a reason to delete one.
CREATE POLICY no_delete ON late_reasons
  AS RESTRICTIVE FOR DELETE
  USING (false);

COMMIT;

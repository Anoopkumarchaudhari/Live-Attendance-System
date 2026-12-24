-- 0047_late_reason_rule.sql — whether a late arrival MUST be explained.
--
-- A late check-in is now always recorded, with or without a reason: refusing it until one
-- was typed lost the check-ins nobody was looking at (automatic ones, and ones sent later
-- from a phone with no signal). What is left to choose is how hard the person is asked:
--
--   true   the app asks right after the check-in, and reminds twice until it is written.
--   false  nothing is asked; the Live page offers to write one.
--
-- Company-wide, not per group. On, because a reason has been demanded until now.

BEGIN;

ALTER TABLE attendance_rules
  ADD COLUMN late_reason_required boolean NOT NULL DEFAULT true;

COMMIT;

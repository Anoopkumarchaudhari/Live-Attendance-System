-- 0023_user_status_deleted.sql — a fourth resting state for a staff record
--
-- WHY THIS FILE CONTAINS ONE STATEMENT.
--
-- `ALTER TYPE ... ADD VALUE` may run inside a transaction on PostgreSQL 12+, but the
-- new label cannot be USED in the same transaction that added it — a policy, index or
-- backfill referencing 'deleted' here would fail with "unsafe use of new value". The
-- runner wraps nothing itself; each migration wraps itself, so the only way to get a
-- committed enum value before 0024 needs one is a migration of its own.
--
-- WHAT IT MEANS.
--
--   pending   — asked to join, not yet decided
--   approved  — on the roster, can sign in and punch
--   rejected  — the join request was refused; never was staff
--   inactive  — WAS staff, is not now. Reversible: an owner can put them back.
--   deleted   — removed from the roster by an owner. The row stays, with every
--               punch, attendance day, payslip and audit entry it is referenced by,
--               because deleting the row would take those with it (ON DELETE CASCADE)
--               and a payroll register that silently loses a leaver is not a record.
--
-- 'deleted' is deliberately NOT 'rejected'. Rejected means "was never one of us";
-- deleted means "was, and their history is still owed to the company".

BEGIN;

ALTER TYPE user_status ADD VALUE IF NOT EXISTS 'deleted';

COMMIT;

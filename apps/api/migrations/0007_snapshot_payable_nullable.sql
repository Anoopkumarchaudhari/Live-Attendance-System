-- 0007_snapshot_payable_nullable.sql
--
-- §5.5 is unambiguous: "No salary set -> monthly_salary IS NULL -> return null,
-- render em dash. NEVER 0."
--
-- But payroll_snapshots.payable is NOT NULL in the §6.4 DDL, so freezing a month for
-- an employee whose salary was never configured has nowhere to put "not configured".
-- Every available option is bad:
--
--   * store 0        — the exact confusion §5.5 forbids. A report then tells someone
--                      they earned nothing, which is a different claim from "nobody
--                      has set your salary yet", and the second is the true one.
--   * skip the row   — the month silently has no snapshot, so the employee vanishes
--                      from the payroll report rather than appearing with a gap.
--   * store 0 + flag — better, but every reader must remember to check warning_flags,
--                      and the one that forgets shows a confident zero.
--
-- Making the column nullable puts the distinction in the type system, where the
-- database enforces it instead of a convention that has to be remembered.
--
-- gross_earned and pf_amount stay NOT NULL: those are genuinely 0 when no salary is
-- configured, because no salary was earned. It is `payable` — the figure a person is
-- paid — that has no honest value.

BEGIN;

ALTER TABLE payroll_snapshots ALTER COLUMN payable DROP NOT NULL;

COMMENT ON COLUMN payroll_snapshots.payable IS
  'NULL means the salary was not configured for this period — rendered as an em dash. '
  'Never conflate with 0, which is a legitimate computed figure.';

COMMIT;

-- 0008_holiday_reads.sql — holidays must be readable by everyone in the company
--
-- THE BUG
--
-- 0003 added, with good intent:
--
--   CREATE POLICY owner_writes ON holidays
--     AS RESTRICTIVE FOR ALL
--     USING (app_is_owner()) WITH CHECK (app_is_owner());
--
-- FOR ALL includes SELECT. A restrictive SELECT policy that only an owner satisfies
-- means holidays are invisible to everybody else, and the damage is not cosmetic:
--
--   1. markAbsent (§6.5) runs under the 'system' role and checks for a holiday before
--      inserting absences. Reading zero rows, it concludes the day is an ordinary
--      working day and MARKS THE ENTIRE COMPANY ABSENT ON EVERY PUBLIC HOLIDAY. Those
--      rows then feed the payroll counts and dock everyone a day's pay.
--   2. deriveDayStatus checks holidays first, so any employee-scoped read would
--      likewise re-derive a festival as absent.
--   3. The employee calendar (§9) is specified to show "holidays violet with the
--      festival name" — impossible if an employee cannot read the table.
--
-- Nothing raises. It is the §12.5 shape again: a silent wrong-attendance bug that
-- surfaces as wrong salaries a month later.
--
-- THE FIX
--
-- Restrict the WRITES, which is all "owner_writes" ever meant. Reads fall back to
-- tenant_isolation, which already scopes them to the company — and holidays carry no
-- personal data, so there is nothing to hide from a colleague.

BEGIN;

DROP POLICY owner_writes ON holidays;

-- Split per command. INSERT takes only WITH CHECK; UPDATE and DELETE take USING.
-- 'system' is included so the seeding in the provisioning transaction and any future
-- import job can write them without pretending to be an owner.
CREATE POLICY owner_writes_insert ON holidays
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_sees_all_users());

CREATE POLICY owner_writes_update ON holidays
  AS RESTRICTIVE FOR UPDATE
  USING (public.app_sees_all_users())
  WITH CHECK (public.app_sees_all_users());

CREATE POLICY owner_writes_delete ON holidays
  AS RESTRICTIVE FOR DELETE
  USING (public.app_sees_all_users());

-- attendance_rules has the same shape, and the same reasoning applies to it: its
-- owner_writes policy is FOR UPDATE only, so reads were never blocked. Left alone.

COMMIT;

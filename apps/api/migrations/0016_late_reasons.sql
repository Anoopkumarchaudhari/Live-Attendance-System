-- 0016_late_reasons.sql — the employee's own account of a late arrival
--
-- WHAT THIS IS FOR
--
-- A late check-in becomes a half day, and a half day becomes a deduction. Until now the
-- only person who could say why was the owner, weeks later, from memory (0015). The
-- person who actually knows is the one standing at the door at 09:40, and the moment
-- they know it is the moment they press CHECK IN — so that is where this is asked for.
--
-- The punch route refuses a late check-in that carries no reason. The rule is worth
-- stating plainly: it is not a fraud control (these are the employee's own words about
-- their own day, and nobody needs to lie to write one), it is a completeness control.
-- A half day with no explanation is the row that costs somebody money and answers
-- nothing at payday.
--
-- WHY NOT A COLUMN ON attendance, AND WHY NOT attendance_notes
--
--   * A column on `attendance` is unreachable. edit_today_only (0003) is RESTRICTIVE
--     FOR UPDATE and sees rows rather than columns, so the drain would be writing it
--     through the system branch and an employee could never touch it again. 0015 walked
--     this ground already and reached the same table.
--   * attendance_notes is the OWNER'S note, and its owner_writes/owner_edits pair is
--     load-bearing: without it an employee could insert "approved by management" against
--     their own absence and the payroll register would print it as though the company
--     had said it. Letting employees write there to save a table would delete exactly
--     the guarantee that table was created for.
--
-- So: a second table, and the split is the feature rather than a duplication of it. Two
-- rows, two authors, and a screen that can print "the employee said X; the owner said Y"
-- without either sentence being able to impersonate the other.
--
-- WHAT AN EMPLOYEE MAY DO TO IT: write one on today's day, and change today's wording.
-- Nothing else. A reason for last Tuesday cannot be added or revised now — one typed a
-- week later is a reconstruction, and the whole value of this record is that it was
-- given at the door, before anybody knew what it would cost.

BEGIN;

CREATE TABLE late_reasons (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  -- ONE REASON PER DAY, which is what UNIQUE says. A day does not have competing
  -- accounts of itself; it has the current one, and editing replaces it.
  attendance_id uuid NOT NULL UNIQUE REFERENCES attendance(id) ON DELETE CASCADE,
  -- Denormalised from attendance, both of them, so the policies below can be written
  -- without a subquery — a policy predicate that reads another table is evaluated once
  -- per row on every read, and this one is read on every attendance table in the app.
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_date     date NOT NULL,

  reason        text NOT NULL CHECK (btrim(reason) <> ''),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
-- EXPLICIT, not inherited — see 0012 and 0015. The test harness migrates as its own
-- superuser, so ALTER DEFAULT PRIVILEGES does not cover this table and without the
-- GRANT it exists with RLS armed and every statement fails "permission denied".
--
-- NO DELETE, deliberately and as the control rather than as an oversight. A late
-- check-in must not be able to end up with no explanation once it has one — that is the
-- state the punch route refuses to create in the first place. Wording can be corrected
-- (UPDATE, today only); the fact that something was said cannot be withdrawn. Removing
-- the privilege is stronger than a policy, the same way 0003 REVOKEs UPDATE and DELETE
-- on compensation to make its append-only invariant true rather than intended.
--
-- Cascading deletes still work: PostgreSQL performs referential actions as the owner of
-- the referencing table with row security bypassed, so deleting today's attendance row
-- takes its reason with it.
GRANT SELECT, INSERT, UPDATE ON late_reasons TO liveattendance_app;

-- ---------------------------------------------------------------------------
-- RLS — the same layers every tenant table carries
-- ---------------------------------------------------------------------------

ALTER TABLE late_reasons ENABLE ROW LEVEL SECURITY;
ALTER TABLE late_reasons FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON late_reasons
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

-- The employee reads their own; the owner reads the company's. Point 2 of the feature
-- is that the owner sees these at all — a reason given at the door that never reaches
-- the person deciding the deduction has been collected for nothing.
CREATE POLICY self_or_owner ON late_reasons
  AS RESTRICTIVE FOR SELECT
  USING (public.app_sees_all_users() OR user_id = public.app_user_id());

-- THE WRITE PAIR, and each branch exists for a different path.
--
--   system — the punch drain. A check-in is durable in the SQLite outbox before its
--            response returns and reaches PostgreSQL whenever the drain runs, so the
--            reason travels ON the punch and lands with it (invariant 3: a punch made
--            in a basement still records, and so does its explanation). The drain has
--            no authenticated user and no app.today; a queued Tuesday punch may drain
--            on Thursday, so it cannot be held to today's date.
--
--   self   — the person editing what they wrote, on the day they wrote it. `user_id =
--            app_user_id()` is what stops one employee explaining another's lateness;
--            `work_date = app_today()` is the editable-today-only rule, enforced here
--            rather than by the route, so it holds however the statement is written.
CREATE POLICY self_writes ON late_reasons
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (
    public.app_is_system()
    OR (user_id = public.app_user_id() AND work_date = public.app_today())
  );

-- USING tests the row as it stands, WITH CHECK the row after the update. Both, for the
-- same reason edit_today_only needs both: with USING alone somebody could rewrite an
-- old reason by first moving work_date, and with WITH CHECK alone they could move
-- today's row into the past.
--
-- The owner is absent from this on purpose. They have attendance_notes for their own
-- account of the day; being able to edit the employee's sentence would make the two
-- indistinguishable, and the point of two tables is that they never are.
CREATE POLICY self_edits ON late_reasons
  AS RESTRICTIVE FOR UPDATE
  USING (
    public.app_is_system()
    OR (user_id = public.app_user_id() AND work_date = public.app_today())
  )
  WITH CHECK (
    public.app_is_system()
    OR (user_id = public.app_user_id() AND work_date = public.app_today())
  );

COMMIT;

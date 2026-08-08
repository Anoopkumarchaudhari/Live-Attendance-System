-- 0015_attendance_notes.sql — why a day looks the way it does
--
-- WHAT THIS IS FOR
--
-- An attendance row says WHAT happened: half day, absent, on leave. It has never been
-- able to say WHY. That gap is felt hardest at payday, where a payroll register lists
-- somebody's four half days and three absences as deductions with no account of any of
-- them, and the owner is left explaining each one from memory.
--
-- Leave already carries its reason on leave_requests. This is the same thing for every
-- other day the owner needs to account for.
--
-- WHY A SEPARATE TABLE RATHER THAN COLUMNS ON attendance
--
-- Because of edit_today_only (0003), and deliberately so rather than in spite of it.
--
-- That policy is RESTRICTIVE FOR UPDATE and blocks EVERY update to a row that is not
-- today's — it cannot distinguish "moved the check-in time" from "wrote a note", since
-- RLS predicates see rows, not columns. A reason is worth nothing if it can only be
-- written on the day itself: half of the point is explaining last month's absence while
-- preparing last month's payroll.
--
-- There were three ways out and only one of them is safe:
--
--   * Weaken edit_today_only. It is the Phase 8 Definition of Done — "editing
--     yesterday's check-in is rejected BY THE DATABASE" — and there are tests standing
--     on it. Not for a notes feature.
--   * Write the note as app.role = 'system', the way 0009 approves leave. It works, and
--     it makes the guarantee "the UPDATE statement in that one handler happens to list
--     only the reason column". A later edit to that statement silently reopens every
--     historic row to retiming.
--   * A table of its own. An UPDATE here CANNOT express a change to a punch time,
--     because there is no such column on it. The guarantee is structural, and it stays
--     true no matter what anybody writes in a handler later.
--
-- The last one also gets the attribution and the history right for free: who wrote it,
-- when they wrote it, and when they last changed it.

BEGIN;

CREATE TABLE attendance_notes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  -- ON DELETE CASCADE, because a note about a day that no longer exists is a note
  -- about nothing. delete_today_only means only today's row can go, and only an owner
  -- can do it — the same person who would have written the note.
  attendance_id uuid NOT NULL UNIQUE REFERENCES attendance(id) ON DELETE CASCADE,
  -- Denormalised from attendance so `self_or_owner` can be written the same way it is
  -- on every other table here. The alternative is a subquery into attendance inside a
  -- policy predicate, which is evaluated per row on every read of the table.
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  -- ONE NOTE PER DAY, which is what UNIQUE(attendance_id) says. A day does not have
  -- competing explanations; it has the current one. Editing replaces it, and updated_at
  -- records that it was replaced.
  reason        text NOT NULL CHECK (btrim(reason) <> ''),
  -- `written_by`, not `created_by`: an edit replaces the text, so the person who
  -- created the row is not necessarily the person whose words are in it. This column
  -- always names whoever wrote what is there NOW, which is the only attribution the
  -- screen can honestly print beside it.
  written_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- The payroll register reads every note for a company over a date range, joined back
-- through attendance. This is the index that read wants.
CREATE INDEX attendance_notes_by_user ON attendance_notes (company_id, user_id);

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
-- EXPLICIT, not inherited — see 0012. ALTER DEFAULT PRIVILEGES covers tables created
-- by liveattendance_owner; the test harness migrates as its own superuser, and without
-- this the table exists with RLS armed and every statement fails "permission denied".
GRANT SELECT, INSERT, UPDATE, DELETE ON attendance_notes TO liveattendance_app;

-- ---------------------------------------------------------------------------
-- RLS — the same layers every tenant table carries
-- ---------------------------------------------------------------------------

ALTER TABLE attendance_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_notes FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON attendance_notes
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

-- An employee reads the note written about their own day, and nobody else's.
--
-- Readable by them at all because a reason recorded against somebody's pay is a thing
-- they are entitled to see. A deduction explained only to the person making it is not
-- an explanation — and an owner who knows the employee will read it writes a better
-- note than one who believes they never will.
CREATE POLICY self_or_owner ON attendance_notes
  AS RESTRICTIVE FOR SELECT
  USING (public.app_sees_all_users() OR user_id = public.app_user_id());

-- THE LOAD-BEARING PAIR. Only an owner writes one. Without these an employee could
-- insert "approved by management" against their own absence, and the register would
-- print it as though the company had said it.
--
-- No date restriction, which is the entire reason this table exists. What is NOT
-- reachable through it is anything that changes pay: there is no time, no status and no
-- amount on this table, so the worst an errant write can do is be wrong in prose.
CREATE POLICY owner_writes ON attendance_notes
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_is_owner());

CREATE POLICY owner_edits ON attendance_notes
  AS RESTRICTIVE FOR UPDATE
  USING      (public.app_is_owner())
  WITH CHECK (public.app_is_owner());

-- Deletable, unlike leave decisions and photo requests — and the difference is real.
-- Those record an ANSWER somebody gave and must survive being regretted. This records
-- an explanation, and one typed against the wrong row is noise that belongs gone rather
-- than struck through. Every write and every removal is written to audit_log by the
-- route, so the trail survives the row.
CREATE POLICY owner_clears ON attendance_notes
  AS RESTRICTIVE FOR DELETE
  USING (public.app_is_owner());

COMMIT;

-- 0020_awards.sql — who was recognised, and for which month
--
-- The leaderboard is derived: it is recomputed from attendance every time it is asked
-- for, and it changes as corrections land. An AWARD is the opposite — a decision
-- somebody made on a day, and it has to survive the numbers moving underneath it.
--
-- That is the whole reason this table exists rather than the console simply printing
-- "top of the leaderboard for July". Attendance for July can still change in August:
-- a correction, a holiday added late, an approved leave backdated. If the award were
-- derived, last year's "employee of the month" could quietly become somebody else, and
-- the certificate on the wall would stop matching the app.
--
-- SO WHAT IS STORED IS THE DECISION, not the ranking that prompted it: who, which month,
-- what it was for, and who gave it. The score at the time is kept alongside — not to
-- recompute anything from, but so a reader a year later can see what the figures looked
-- like when the call was made.

BEGIN;

CREATE TABLE awards (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,

  /*
   * The first of the month, enforced rather than trusted. A `date` column would happily
   * take the 14th, and then "July's award" and "the award dated 2026-07-14" are two
   * different keys for one thing — which is how a month ends up with two winners.
   */
  month       date NOT NULL CHECK (date_trunc('month', month)::date = month),

  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  /*
   * A title, so a company can run more than one — "Employee of the month" and "Best
   * attendance" are different awards and both are reasonable. UNIQUE below is on
   * (month, title), so each award has one winner per month and nobody has to remember a
   * convention.
   */
  title       text NOT NULL DEFAULT 'Employee of the month'
                CHECK (btrim(title) <> ''),
  note        text,

  /**
   * The score as it stood when the award was given.
   *
   * NOT A FOREIGN KEY TO ANYTHING and never recomputed — that is the point. The
   * leaderboard is derived from attendance and will drift as corrections land; this is
   * the number the owner was looking at when they decided, kept so the decision can be
   * read in its own context rather than judged against figures that moved afterwards.
   */
  score       numeric(4, 1),

  awarded_by  uuid NOT NULL REFERENCES users(id),
  awarded_at  timestamptz NOT NULL DEFAULT now(),

  UNIQUE (company_id, month, title)
);

-- The screen reads one company's awards newest first, and the employee's own profile
-- reads theirs; the unique constraint covers the first, this covers the second.
CREATE INDEX awards_by_user ON awards (company_id, user_id);

-- ---------------------------------------------------------------------------
-- Grants and RLS
-- ---------------------------------------------------------------------------
-- Stated, not the control — see 0017. The policies below are.
GRANT SELECT, INSERT, UPDATE, DELETE ON awards TO liveattendance_app;

ALTER TABLE awards ENABLE ROW LEVEL SECURITY;
ALTER TABLE awards FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON awards
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

/**
 * EVERYBODY IN THE COMPANY READS THEM, which is unusual here and deliberate.
 *
 * Most tables scope an employee to their own rows. An award is the opposite kind of
 * fact: its entire purpose is to be seen by colleagues, and a recognition scheme nobody
 * can see the results of is a private note in a database. It also carries no personal
 * data beyond a name that everyone on the roster already knows.
 *
 * `app_sees_all_users()` is not used, because this is wider than that: it includes a
 * plain employee. A delegate reads them too, which follows — they can see the roster.
 */
CREATE POLICY everyone_reads ON awards
  AS RESTRICTIVE FOR SELECT
  USING (true);

/*
 * Only the owner gives or withdraws one. `app_writes_all_users()` rather than
 * `app_sees_all_users()` — see 0019 for why those became two different questions, and
 * why a read-only delegate must satisfy neither of the write ones.
 */
CREATE POLICY owner_awards_insert ON awards
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_writes_all_users());

CREATE POLICY owner_awards_update ON awards
  AS RESTRICTIVE FOR UPDATE
  USING      (public.app_writes_all_users())
  WITH CHECK (public.app_writes_all_users());

CREATE POLICY owner_awards_delete ON awards
  AS RESTRICTIVE FOR DELETE
  USING (public.app_writes_all_users());

COMMIT;

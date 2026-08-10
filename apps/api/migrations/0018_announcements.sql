-- 0018_announcements.sql — the noticeboard, and proof somebody read it
--
-- WHAT THIS IS FOR
--
-- Every company running this app already announces things — the office is shut on
-- Friday, the shift moves to 09:30 from Monday, salaries went out this morning — and
-- does it on WhatsApp, where it scrolls away under photographs and nobody can say
-- afterwards who saw it. This puts those notices beside the attendance they are usually
-- about, and records who has read each one.
--
-- THREE TABLES, AND THE SPLIT IS THE FEATURE
--
--   announcements             what was said, by whom, and for how long
--   announcement_recipients   who it was for, when it was not for everybody
--   announcement_reads        who has actually seen it
--
-- They are separate because they have different WRITERS, and that is the whole security
-- story here. The owner writes the first two. Only the reader writes the third — see
-- `self_marks` below, which is the policy that makes a receipt worth reading at all.
--
-- WHY A READ RECEIPT IS PART OF v1 RATHER THAN A LATER ADDITION. The first question
-- anybody asks after posting a notice is "did they see it?", and a board that cannot
-- answer gets used twice and abandoned. It is also what makes the notice defensible
-- later: "everyone was told about the shift change" is a claim, and this is the evidence
-- for it.

BEGIN;

/**
 * Who a notice is for.
 *
 * 'everyone' carries NO recipient rows — the common case stays one row and one insert,
 * and adding a colleague next Tuesday does not mean editing last week's notices to
 * include them. 'chosen' means the recipients table decides, and an empty recipient set
 * is a notice nobody can read, which is a mistake the route refuses rather than the
 * schema.
 */
CREATE TYPE announcement_audience AS ENUM ('everyone', 'chosen');

CREATE TABLE announcements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,

  title       text NOT NULL CHECK (btrim(title) <> ''),
  body        text NOT NULL CHECK (btrim(body) <> ''),
  audience    announcement_audience NOT NULL DEFAULT 'everyone',

  /*
   * URGENT IS A SCARCE THING, and the schema cannot enforce that — but it is what
   * decides whether a notice takes the strip across the top of every console screen.
   * The ordinary ones wait on the noticeboard, which is the difference between a banner
   * people read and a banner people learn to scroll past.
   */
  urgent      boolean NOT NULL DEFAULT false,

  /*
   * A WINDOW, NOT A TIMESTAMP, and `ends_on` is NOT NULL on purpose. A notice with no
   * end is one that stays on the board until somebody remembers to remove it, and the
   * top of the list becomes archaeology — which is the state every office pinboard is
   * already in. The route defaults it to a week out.
   *
   * Dates rather than instants: a notice runs for calendar days in the company's own
   * zone, and comparing a `date` to `app_today()` is the same arithmetic every other
   * table here does (§6.4).
   */
  starts_on   date NOT NULL,
  ends_on     date NOT NULL,
  CONSTRAINT announcement_window CHECK (ends_on >= starts_on),

  -- `written_by`, not `created_by` — an edit replaces the words, so this names whoever
  -- wrote what is there NOW. Same reasoning as attendance_notes (0015).
  written_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- The read every console does on every page: what is live for this company today.
CREATE INDEX announcements_live ON announcements (company_id, ends_on, starts_on);

CREATE TABLE announcement_recipients (
  -- Denormalised from the parent so tenant_isolation reads the same on all three
  -- tables. A policy predicate that has to join is evaluated per row, on every read.
  company_id      uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  announcement_id uuid NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (announcement_id, user_id)
);

-- "Which notices am I a recipient of" — the employee's own read, and the direction the
-- primary key does not serve.
CREATE INDEX announcement_recipients_by_user ON announcement_recipients (user_id);

CREATE TABLE announcement_reads (
  company_id      uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  announcement_id uuid NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at         timestamptz NOT NULL DEFAULT now(),
  -- ONE RECEIPT PER PERSON PER NOTICE. Marking it read twice is the same fact stated
  -- twice, and the route relies on this to be idempotent (ON CONFLICT DO NOTHING).
  PRIMARY KEY (announcement_id, user_id)
);

CREATE INDEX announcement_reads_by_user ON announcement_reads (user_id);

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
-- STATED, BUT NOT THE CONTROL — and 0017 is why that distinction is written down here.
-- Migrations run as liveattendance_owner in production, and 0002 attached DEFAULT
-- PRIVILEGES to that role granting SELECT, INSERT, UPDATE and DELETE on every table it
-- creates. So naming a subset in a GRANT withholds nothing: 0016 tried exactly that,
-- believed DELETE was absent, and shipped a table an employee could delete rows from.
--
-- Everything that must be impossible below is impossible because a POLICY says so.
GRANT SELECT, INSERT, UPDATE, DELETE ON announcements TO liveattendance_app;
GRANT SELECT, INSERT, DELETE ON announcement_recipients TO liveattendance_app;
GRANT SELECT, INSERT, DELETE ON announcement_reads TO liveattendance_app;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------

ALTER TABLE announcements            ENABLE ROW LEVEL SECURITY;
ALTER TABLE announcements            FORCE  ROW LEVEL SECURITY;
ALTER TABLE announcement_recipients  ENABLE ROW LEVEL SECURITY;
ALTER TABLE announcement_recipients  FORCE  ROW LEVEL SECURITY;
ALTER TABLE announcement_reads       ENABLE ROW LEVEL SECURITY;
ALTER TABLE announcement_reads       FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON announcements
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

CREATE POLICY tenant_isolation ON announcement_recipients
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

CREATE POLICY tenant_isolation ON announcement_reads
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

/**
 * WHO CAN READ A NOTICE — the one policy with a subquery in it.
 *
 * An owner sees everything they posted. Everybody else sees the notices addressed to
 * the whole company, plus the ones they were named on. The EXISTS is what "chosen"
 * costs, and it is paid on every read of this table: a policy predicate is evaluated
 * per candidate row, so this is a lookup per notice rather than per employee. That is
 * affordable here — a company has tens of live notices, not thousands — and it is why
 * `announcement_recipients` carries a primary key the lookup can use.
 *
 * The subquery is itself under RLS: an employee can see their own recipient rows and no
 * one else's (below), which is exactly what this predicate needs and nothing more.
 */
CREATE POLICY visible_to_me ON announcements
  AS RESTRICTIVE FOR SELECT
  USING (
    public.app_sees_all_users()
    OR audience = 'everyone'
    OR EXISTS (
      SELECT 1
        FROM announcement_recipients r
       WHERE r.announcement_id = announcements.id
         AND r.user_id = public.app_user_id()
    )
  );

-- Split per command: INSERT takes only WITH CHECK, UPDATE and DELETE take USING. Same
-- shape 0008 settled on for holidays, and for the same reason — a FOR ALL policy would
-- take SELECT with it and make the board invisible to the people it is for.
CREATE POLICY owner_writes_insert ON announcements
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_is_owner());

CREATE POLICY owner_writes_update ON announcements
  AS RESTRICTIVE FOR UPDATE
  USING      (public.app_is_owner())
  WITH CHECK (public.app_is_owner());

CREATE POLICY owner_writes_delete ON announcements
  AS RESTRICTIVE FOR DELETE
  USING (public.app_is_owner());

-- An employee learns THAT a notice was addressed to them, never who else was on it. A
-- notice naming three people is often about those three people.
CREATE POLICY self_or_owner ON announcement_recipients
  AS RESTRICTIVE FOR SELECT
  USING (public.app_sees_all_users() OR user_id = public.app_user_id());

CREATE POLICY owner_writes_insert ON announcement_recipients
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_is_owner());

CREATE POLICY owner_writes_delete ON announcement_recipients
  AS RESTRICTIVE FOR DELETE
  USING (public.app_is_owner());

-- The owner reads the receipts — that is the point of them — and an employee sees only
-- their own, so the board cannot become a way to watch who is reading what.
CREATE POLICY self_or_owner ON announcement_reads
  AS RESTRICTIVE FOR SELECT
  USING (public.app_sees_all_users() OR user_id = public.app_user_id());

/**
 * THE LOAD-BEARING POLICY IN THIS MIGRATION.
 *
 * Only the reader marks their own notice read. Nothing else in the file matters as much,
 * because the entire value of a receipt is that the person who benefits from it cannot
 * write it: an owner able to insert here could produce "seen by 12 of 12" for a notice
 * nobody opened, and then use it in the argument the receipts exist to settle.
 *
 * `app_is_owner()` is deliberately absent, and the owner's own receipt still works —
 * they are a user of their own company, so `user_id = app_user_id()` covers them when
 * they read a notice themselves.
 */
CREATE POLICY self_marks ON announcement_reads
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (user_id = public.app_user_id());

/**
 * EDITING A NOTICE RESETS ITS RECEIPTS, and this is the policy that lets it.
 *
 * A receipt records "this person saw THESE WORDS". If "office shut Friday" quietly
 * becomes "office shut Monday" with twelve receipts still attached, the board is stating
 * something false about twelve people. So the route clears them when the wording
 * changes, and the notice goes back to unread for everyone.
 *
 * Owner-only, and an employee cannot delete their own: un-reading a notice is not a
 * thing that happens, and a receipt that its subject can withdraw is not evidence.
 */
CREATE POLICY owner_resets ON announcement_reads
  AS RESTRICTIVE FOR DELETE
  USING (public.app_is_owner());

COMMIT;

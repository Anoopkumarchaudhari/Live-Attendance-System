-- 0030_saved_letters.sql — the letters a company has actually issued
--
-- WHAT CHANGED SINCE 0029
--
-- 0029 stored the WORDING of a letter and deliberately not the letters made from it: a
-- letter was printed by the browser and existed afterwards only as the PDF. That held
-- until the first owner used it for real. A letter given to somebody is a thing the
-- company has to be able to produce again — "what exactly did we offer Rohit in April?" —
-- and the answer cannot be "whatever the template says today, filled with whatever his
-- record says today", because both have moved since.
--
-- So a letter can now be SAVED: one row per letter, for one employee.
--
-- WHAT A ROW IS: THE LETTER AS IT WAS, NOT A POINTER TO HOW TO REBUILD IT
--
-- The pages are stored already filled in — every blank replaced with the value it had,
-- the designation typed for that person, the salary quoted to them — along with the
-- letterhead and the number of the design it was drawn in. Nothing in a saved letter is
-- looked up again when it is opened. Rewording the template, renaming the company or
-- giving the employee a raise changes the NEXT letter and none of the saved ones, which
-- is the entire point of saving one.
--
-- The employee's name and ID are copied on to the row for the same reason: the list of
-- saved letters must go on saying who each was written for after that person has been
-- renamed, or removed from the roster.
--
-- WHAT IS NOT IN THE ROW: THE IMAGES
--
-- The logo, the owner's signature and the company stamp are drawn from wherever they are
-- now. Storing their keys would point at objects that are deleted the moment they are
-- replaced (see the logo route), and copying the objects per letter is storage this does
-- not justify. An employee's signature attached while making a letter is not kept at all,
-- as before: it is used for the printout in hand and stored nowhere.

BEGIN;

CREATE TABLE saved_letters (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,

  /* Mirrors LETTER_KINDS, like letter_templates.kind. */
  kind             text NOT NULL CHECK (kind IN ('offer', 'leaving')),

  /*
   * Who it was written for. Users are never hard-deleted (0023 marks them 'deleted'), so
   * this cascade only fires with the company itself.
   */
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,

  /* As they were on the day — see the note above on why these are copies. */
  employee_name    text NOT NULL CHECK (btrim(employee_name) <> ''),
  employee_code    text,

  /* Which of the ten designs it was drawn in. Mirrors LETTER_DESIGN_COUNT. */
  design           smallint NOT NULL CHECK (design BETWEEN 1 AND 10),

  /* The letterhead and the FILLED pages. Shape is held by the shared Zod schema. */
  letterhead       jsonb NOT NULL CHECK (jsonb_typeof(letterhead) = 'object'),
  pages            jsonb NOT NULL CHECK (jsonb_typeof(pages) = 'array'),

  /* The name and designation printed under the owner's signature on this letter. */
  signatory_name   text,
  signatory_title  text,

  created_by       uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- The list is one company's letters of one kind, newest first.
CREATE INDEX saved_letters_by_kind ON saved_letters (company_id, kind, created_at DESC);

-- ---------------------------------------------------------------------------
-- Grants and RLS
-- ---------------------------------------------------------------------------
-- Stated, not the control — see 0017. The policies below are.
GRANT SELECT, INSERT, UPDATE, DELETE ON saved_letters TO liveattendance_app;

ALTER TABLE saved_letters ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_letters FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON saved_letters
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

/**
 * THE OWNER, AND NOBODY ELSE — the same rule as the two tables in 0029, and with more
 * reason. A saved letter is one named person's pay, address and terms of employment. A
 * read-only delegate granted "attendance" has no business reading it, and a member of
 * staff must not be able to read a colleague's offer.
 *
 * NOT EVEN THE EMPLOYEE IT IS FOR, today. Showing somebody their own letter in the staff
 * console is a reasonable thing to build, and when it is built it gets a policy of its
 * own — `user_id = app_user_id()` on SELECT — rather than this one being loosened.
 */
CREATE POLICY owner_only ON saved_letters
  AS RESTRICTIVE FOR ALL
  USING      (public.app_is_owner())
  WITH CHECK (public.app_is_owner());

COMMIT;

-- 0029_letters.sql — offer letters and leaving letters
--
-- WHAT THE OWNER ASKED FOR
--
-- A company writes the same two letters over and over: one when somebody joins, one when
-- they leave. Until now that meant a word processor, last year's file with the name
-- swapped, and a logo pasted in at whatever size it landed. The console already holds
-- everything such a letter is made of — the company's name, address and logo, and the
-- employee's record — so it can produce the letter itself.
--
-- WHAT IS STORED, AND WHAT IS NOT
--
--   letter_templates  THE WORDING, one row per company per kind of letter: the letterhead
--                     details, the pages, and which of the ten designs the company chose.
--   letter_signing    THE OWNER'S SIGNATURE AND THE COMPANY STAMP, one row per company,
--                     shared by both kinds of letter.
--
-- A FINISHED LETTER IS NOT STORED. It is printed by the browser from the template and one
-- employee's record, the way a payslip is. That keeps a letter from disagreeing with the
-- record it was made from, and it means there is no table of signed documents to retain,
-- export and eventually be asked to delete.
--
-- THE DESIGN IS A NUMBER. The ten layouts live in the web app and cannot be edited by a
-- company, so all a row needs to say is which one — and a CHECK keeps a row from naming an
-- eleventh that nothing can draw.

BEGIN;

CREATE TABLE letter_templates (
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,

  /* Mirrors LETTER_KINDS in packages/shared. A CHECK rather than an enum, so a third kind
     of letter is one line here and one there, not an ALTER TYPE outside a transaction. */
  kind        text NOT NULL CHECK (kind IN ('offer', 'leaving')),

  /* Which of the ten fixed designs. Mirrors LETTER_DESIGN_COUNT. */
  design      smallint NOT NULL DEFAULT 1 CHECK (design BETWEEN 1 AND 10),

  /*
   * JSONB FOR BOTH, deliberately. A letter is a document, not relational data: its pages
   * are always read whole, always written whole, never joined against and never queried
   * by content. Normalising them would be three tables to rebuild one object on every
   * read. The SHAPE is held by the shared Zod schema on the way in; the CHECKs below only
   * keep a row from being something other than an object and a list.
   */
  letterhead  jsonb NOT NULL CHECK (jsonb_typeof(letterhead) = 'object'),
  pages       jsonb NOT NULL CHECK (jsonb_typeof(pages) = 'array'),

  updated_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),

  -- One template per kind. The key IS the lookup, so no further index is needed.
  PRIMARY KEY (company_id, kind)
);

CREATE TABLE letter_signing (
  company_id       uuid PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,

  /*
   * Storage KEYS, never URLs and never the images. The bytes go straight to storage under
   * a presigned URL (invariant 9); a route signs a short-lived link at the moment a page
   * needs to draw one.
   */
  signature_key    text,
  stamp_key        text,

  /* The name and designation printed under the signature — "Ravi Sharma", "Director". */
  signatory_name   text,
  signatory_title  text,

  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Grants and RLS
-- ---------------------------------------------------------------------------
-- Stated, not the control — see 0017. The policies below are.
GRANT SELECT, INSERT, UPDATE, DELETE ON letter_templates TO liveattendance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON letter_signing   TO liveattendance_app;

ALTER TABLE letter_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE letter_templates FORCE  ROW LEVEL SECURITY;
ALTER TABLE letter_signing   ENABLE ROW LEVEL SECURITY;
ALTER TABLE letter_signing   FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON letter_templates
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

CREATE POLICY tenant_isolation ON letter_signing
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

/**
 * THE OWNER, AND NOBODY ELSE — not staff, and not a delegate.
 *
 * `app_is_owner()` rather than `app_sees_all_users()`, for the reason 0019 gives on the
 * delegates table: this is narrower than a viewer's access to the rest of the company, and
 * it is meant to be. The signing row points at an image of the owner's signature and the
 * company's stamp. A read-only account able to fetch those has the two things needed to
 * produce a letter the company never wrote.
 *
 * 'system' is not included either. No job reads or writes these tables.
 */
CREATE POLICY owner_only ON letter_templates
  AS RESTRICTIVE FOR ALL
  USING      (public.app_is_owner())
  WITH CHECK (public.app_is_owner());

CREATE POLICY owner_only ON letter_signing
  AS RESTRICTIVE FOR ALL
  USING      (public.app_is_owner())
  WITH CHECK (public.app_is_owner());

COMMIT;

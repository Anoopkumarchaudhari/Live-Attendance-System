-- 0039_rule_overrides_and_overtime_pay.sql — rules for SOME of the staff, and a price on overtime
--
-- WHAT THIS IS FOR
--
-- attendance_rules has always been ONE ROW PER COMPANY: one working week, one set of
-- cutoffs, one full-day length, one overtime policy, for everybody. That is right for a
-- shop with six people on one shift and wrong the moment there are two shifts, a
-- Saturday crew, a security guard on nights, or a head office that keeps Monday–Friday
-- while the floor works Monday–Saturday. Owners asked for exactly those, in exactly those
-- words: "this group starts at ten", "these three have Sunday and Monday off".
--
-- THE SHAPE: A VARIANT OF ONE CARD, FOR A NAMED SET OF PEOPLE
--
-- The Rules screen is nine cards. An override is a copy of ONE card — its whole set of
-- values, not a single field — assigned to a list of employees. Somebody can be in one
-- variant of the Working-week card and, independently, one variant of the Day-cutoffs
-- card; within a card they are in at most one variant, or in none and on the company
-- default. The company row stays the default for everybody not named anywhere, which
-- is what keeps a new hire judged by the rules the owner thinks of as "the rules".
--
-- WHY A CARD AND NOT A FIELD. A variant that could set `half_day_after` and leave
-- `absent_after` to inherit produces a cutoff pair that nothing ever validated together,
-- and an owner reading two cards to work out what one person is judged by. Replacing the
-- card whole means the CHECKs below can say the same things the company row's do, and
-- the employee's Rules screen can show one card per section with no footnotes.
--
-- WHY A SEPARATE TABLE AND NOT COLUMNS ON users. Twelve nullable columns on the roster
-- would make every variant a per-person copy: twenty people on the night shift are twenty
-- rows to edit when the shift's cut-off moves. A variant with members is one row to edit.
--
-- RESOLUTION HAPPENS IN THE API, NOT HERE. rules.service.ts loads the company row, every
-- variant and every membership in one cached entry and resolves per person in memory, so
-- the punch path — which must keep working while PostgreSQL is unreachable (invariant 3)
-- — gains no query. Nothing in SQL joins these at read time.
--
-- HISTORY IS UNTOUCHED. Every attendance row carries the rules it was judged by
-- (rules_snapshot, invariant 4), and from now on that snapshot is the PERSON'S resolved
-- rules rather than the company's. Moving somebody between variants changes tomorrow.
--
-- OVERTIME BECOMES MONEY. 0025 recorded overtime minutes and said plainly that paying them
-- "needs an hourly rate, which this product does not have". It has one now: a per-hour
-- price on the compensation row, or — the default — a rate derived from the salary the
-- same way the daily rate is (monthly ÷ days in month ÷ hours in a full day). See
-- payroll.service for the formula and the version bump that records the change.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. rule_overrides — one variant of one Rules card
-- ---------------------------------------------------------------------------
CREATE TABLE rule_overrides (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,

  -- WHICH CARD. Text with a CHECK rather than an enum, as review_reason is: the list
  -- is a screen's table of contents and will grow, and an enum value can never be
  -- removed from PostgreSQL once added.
  --
  --   week      Working week          (week_off_days)
  --   cutoffs   Day cutoffs           (workday_start, half_day_after, absent_after)
  --   hours     Working hours         (min_full_day_minutes, min_half_day_minutes)
  --   check     Attendance check      (require_face_punch)
  --   area      Office area           (geofence_*)
  --   leave     Paid leave            (paid_leave_per_month)
  --   overtime  Night shifts/overtime (night_cutoff, overtime_*, checkout_reminder_minutes)
  --
  -- Employee IDs and Pay defaults have no variants, and should not: the ID scheme
  -- numbers one roster, and the pay defaults are applied at approval — before anybody
  -- has been put in a group — to seed a compensation row that is then edited per person.
  section     text NOT NULL
                CHECK (section IN ('week','cutoffs','hours','check','area','leave','overtime')),

  -- What the owner calls this group — "Night shift", "Saturday crew". Optional: the
  -- screen falls back to naming the members.
  label       text CHECK (label IS NULL OR char_length(label) <= 60),
  -- Display order within a section, so the screen draws variants where the owner left
  -- them rather than re-sorting on every save.
  position    integer NOT NULL DEFAULT 0,

  -- The values, one group of columns per section. Every column is nullable because a
  -- row fills in ONE group; the CHECK at the bottom is what makes "the group for this
  -- section is complete" a database fact rather than a convention. The bounds mirror
  -- attendance_rules' own, so a variant can never hold a value the default could not.
  week_off_days             smallint[]
                              -- At least one working day, exactly as the API refuses a
                              -- seven-day week-off on the company row.
                              CHECK (week_off_days IS NULL OR cardinality(week_off_days) <= 6),
  workday_start             time,
  half_day_after            time,
  absent_after              time,
  min_full_day_minutes      integer CHECK (min_full_day_minutes BETWEEN 0 AND 1440),
  min_half_day_minutes      integer CHECK (min_half_day_minutes BETWEEN 0 AND 1440),
  require_face_punch        boolean,
  geofence_label            text,
  geofence_lat              numeric(9,6),
  geofence_lng              numeric(9,6),
  geofence_radius_m         integer CHECK (geofence_radius_m BETWEEN 10 AND 5000),
  geofence_strict           boolean,
  paid_leave_per_month      numeric(4,1) CHECK (paid_leave_per_month BETWEEN 0 AND 31),
  night_cutoff              time,
  overtime_after_minutes    integer CHECK (overtime_after_minutes BETWEEN 0 AND 1440),
  overtime_cap_minutes      integer CHECK (overtime_cap_minutes BETWEEN 0 AND 1440),
  overtime_needs_approval   boolean,
  checkout_reminder_minutes integer CHECK (checkout_reminder_minutes BETWEEN 0 AND 720),

  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),

  -- The target of the composite foreign key from the members table, which is how a
  -- membership row's denormalised `section` is kept honest.
  UNIQUE (id, section),

  -- The two cross-field rules the API applies to the company row, applied here too, so
  -- a variant cannot be a pair of cutoffs nobody could be judged by.
  CONSTRAINT override_half_before_absent CHECK (
    half_day_after IS NULL OR absent_after IS NULL OR half_day_after < absent_after
  ),
  CONSTRAINT override_half_within_full CHECK (
    min_half_day_minutes IS NULL OR min_full_day_minutes IS NULL
    OR min_half_day_minutes <= min_full_day_minutes
  ),

  -- A VARIANT IS A WHOLE CARD. Each section names the columns it must carry; a row that
  -- names a section and leaves one of them empty is refused, because the resolver would
  -- otherwise have to guess whether "no absent cutoff" meant "inherit" or "none".
  CONSTRAINT override_section_is_complete CHECK (
    CASE section
      WHEN 'week'     THEN week_off_days IS NOT NULL
      WHEN 'cutoffs'  THEN workday_start IS NOT NULL
                       AND half_day_after IS NOT NULL
                       AND absent_after IS NOT NULL
      WHEN 'hours'    THEN min_full_day_minutes IS NOT NULL
                       AND min_half_day_minutes IS NOT NULL
      WHEN 'check'    THEN require_face_punch IS NOT NULL
      WHEN 'area'     THEN geofence_radius_m IS NOT NULL
                       AND geofence_strict IS NOT NULL
      WHEN 'leave'    THEN paid_leave_per_month IS NOT NULL
      WHEN 'overtime' THEN night_cutoff IS NOT NULL
                       AND overtime_after_minutes IS NOT NULL
                       AND overtime_cap_minutes IS NOT NULL
                       AND overtime_needs_approval IS NOT NULL
                       AND checkout_reminder_minutes IS NOT NULL
      ELSE false
    END
  )
);

-- Loading a company's variants is the common read, and it is by company then section.
CREATE INDEX rule_overrides_company_section_idx ON rule_overrides (company_id, section, position);

-- ---------------------------------------------------------------------------
-- 2. rule_override_members — who a variant applies to
-- ---------------------------------------------------------------------------
CREATE TABLE rule_override_members (
  override_id uuid NOT NULL,
  -- DENORMALISED FROM rule_overrides, and the composite foreign key below is what stops
  -- it drifting. It is here so the one-variant-per-section-per-person rule can be a
  -- UNIQUE constraint the database enforces, rather than a loop the route remembers to
  -- run — see 0016 and 0025 for the same move made for the same reason.
  section     text NOT NULL,
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (override_id, user_id),
  FOREIGN KEY (override_id, section) REFERENCES rule_overrides (id, section) ON DELETE CASCADE,

  -- ONE VARIANT PER CARD PER PERSON. Two cutoff sets for the same employee is a question
  -- with no right answer, so it is made unrepresentable rather than resolved by
  -- whichever row happens to load first.
  UNIQUE (company_id, section, user_id)
);

-- The resolver's own lookup: everything about one person, across sections.
CREATE INDEX rule_override_members_user_idx ON rule_override_members (user_id);

-- ---------------------------------------------------------------------------
-- 3. Grants and RLS — the same layers every tenant table carries
-- ---------------------------------------------------------------------------
-- EXPLICIT, not inherited: the test harness migrates as its own superuser, so ALTER
-- DEFAULT PRIVILEGES does not reach these tables (0012, 0015, 0016, 0025).
--
-- DELETE IS GRANTED, unlike most tables here. A variant is configuration, not a record:
-- removing "the Saturday crew" when there is no Saturday crew leaves no history worth
-- keeping, because every day it ever judged carries its own snapshot of what it said.
-- The audit_log entry the route writes is the account of the change.
GRANT SELECT, INSERT, UPDATE, DELETE ON rule_overrides        TO liveattendance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON rule_override_members TO liveattendance_app;

ALTER TABLE rule_overrides        ENABLE ROW LEVEL SECURITY;
ALTER TABLE rule_overrides        FORCE  ROW LEVEL SECURITY;
ALTER TABLE rule_override_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE rule_override_members FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON rule_overrides
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

CREATE POLICY tenant_isolation ON rule_override_members
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

/*
 * READS ARE COMPANY-WIDE, DELIBERATELY — including the membership rows, which is the
 * one choice here worth a paragraph.
 *
 * The rules cache is keyed by company and filled by whichever request first misses: an
 * employee's punch as often as an owner's page. If an employee's context could see only
 * their own membership, the entry that punch built would carry one person's groups and
 * be served to every colleague for the next five minutes — judging the whole floor by a
 * partial list, silently, which is the §6.7 failure mode in a new coat. So every tenant
 * context reads the whole set, and the entry is the same whoever built it.
 *
 * What an employee can then LEARN is which rule variants exist and who shares theirs,
 * which is the company's attendance policy: already shown to each of them on their own
 * Rules screen, and not a secret in any workplace that has a shift roster on the wall.
 * Nothing about pay is here. Within a tenant, what a screen shows is the route's
 * decision, as everywhere else in this schema.
 */

-- WRITES ARE THE OWNER'S. RESTRICTIVE, so these narrow tenant_isolation and never widen
-- it; a delegate's admitted change runs with the owner's role (0038) and passes.
CREATE POLICY owner_inserts ON rule_overrides
  AS RESTRICTIVE FOR INSERT WITH CHECK (public.app_is_owner());
CREATE POLICY owner_updates ON rule_overrides
  AS RESTRICTIVE FOR UPDATE USING (public.app_is_owner()) WITH CHECK (public.app_is_owner());
CREATE POLICY owner_deletes ON rule_overrides
  AS RESTRICTIVE FOR DELETE USING (public.app_is_owner());

CREATE POLICY owner_inserts ON rule_override_members
  AS RESTRICTIVE FOR INSERT WITH CHECK (public.app_is_owner());
CREATE POLICY owner_updates ON rule_override_members
  AS RESTRICTIVE FOR UPDATE USING (public.app_is_owner()) WITH CHECK (public.app_is_owner());
CREATE POLICY owner_deletes ON rule_override_members
  AS RESTRICTIVE FOR DELETE USING (public.app_is_owner());

-- ---------------------------------------------------------------------------
-- 4. A price on overtime
-- ---------------------------------------------------------------------------
-- ON THE COMPENSATION ROW, so it is effective-dated and append-only like the salary it
-- sits beside (invariant 5): a rate raised in March does not re-price January's hours,
-- because January is computed from the row that was in force in January.
--
-- NULL IS THE DEFAULT AND MEANS "BY SALARY": the hourly figure is derived from the
-- monthly salary — monthly ÷ days in that month ÷ hours in a full day — on each day the
-- overtime was worked, using that day's own full-day length from its rules_snapshot. A
-- number here REPLACES that with a flat price per hour. Zero is a legitimate price
-- ("overtime is time off in lieu, not money") and is distinct from unset, which is why
-- the column is nullable rather than defaulted to 0.
ALTER TABLE compensation
  ADD COLUMN overtime_rate numeric(10,2)
    CHECK (overtime_rate IS NULL OR overtime_rate >= 0);

-- The frozen month records what it paid for overtime as its own figures, not only inside
-- `breakdown`: a register that sums a column should not have to parse JSON to do it.
-- Existing snapshots get zeros, which is what they paid.
ALTER TABLE payroll_snapshots
  ADD COLUMN overtime_minutes integer       NOT NULL DEFAULT 0 CHECK (overtime_minutes >= 0),
  ADD COLUMN overtime_pay     numeric(12,2) NOT NULL DEFAULT 0 CHECK (overtime_pay >= 0);

COMMIT;

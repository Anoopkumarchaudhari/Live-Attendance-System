-- ---------------------------------------------------------------------------
-- 0040 — attendance by card scan, and the three-way attendance check
-- ---------------------------------------------------------------------------
--
-- The Attendance check card used to be one boolean: `require_face_punch`, read as
-- "Face + location" or "Location only". The fence was always applied when one was
-- drawn, and every punch was the signed-in person's own.
--
-- It is now three tick boxes — Face, Location, Card scan — with two rules the database
-- enforces rather than the screen remembers:
--
--   1. Face and Card scan never together. They are two different ways of answering
--      "is this the person": the first on the employee's own phone, the second by the
--      ID card held up to the console's camera at the gate. Requiring both would mean
--      a phone scan AND a gate scan for one punch, which nobody asked for.
--   2. At least one of the three. A company with nothing ticked would record a punch
--      on nothing but a password, and that is not a setting anybody chooses on purpose.
--
-- `require_location_punch` defaults TRUE because that is what every company has had:
-- the fence applied whenever it was drawn. `require_qr_punch` defaults FALSE, so no
-- company changes behaviour on migration.
--
-- A scanned punch is a row in `punches` like any other, with `source = 'scan'` and no
-- face columns — "no face was involved" stays distinguishable from "checked and
-- matched", exactly as location-only punches already are. Who held the scanner is in
-- audit_log (action 'attendance.scan'), under the delegate's name when it was one.

ALTER TABLE attendance_rules
  ADD COLUMN require_location_punch boolean NOT NULL DEFAULT true,
  ADD COLUMN require_qr_punch       boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT rules_check_method CHECK (
    NOT (require_face_punch AND require_qr_punch)
    AND (require_face_punch OR require_location_punch OR require_qr_punch)
  );

-- The variants carry the same three, so a group can be "card scan at the gate" while
-- the default stays "face on your phone". Existing 'check' variants are filled in with
-- what they meant at the time: the fence on, no card scan.
ALTER TABLE rule_overrides
  ADD COLUMN require_location_punch boolean,
  ADD COLUMN require_qr_punch       boolean;

UPDATE rule_overrides
   SET require_location_punch = true, require_qr_punch = false
 WHERE section = 'check';

ALTER TABLE rule_overrides
  ADD CONSTRAINT override_check_method CHECK (
    section <> 'check'
    OR (
      NOT (require_face_punch AND require_qr_punch)
      AND (require_face_punch OR require_location_punch OR require_qr_punch)
    )
  );

-- The completeness rule from 0039, with the two new columns required for 'check'.
ALTER TABLE rule_overrides DROP CONSTRAINT override_section_is_complete;
ALTER TABLE rule_overrides ADD CONSTRAINT override_section_is_complete CHECK (
  CASE section
    WHEN 'week'     THEN week_off_days IS NOT NULL
    WHEN 'cutoffs'  THEN workday_start IS NOT NULL
                     AND half_day_after IS NOT NULL
                     AND absent_after IS NOT NULL
    WHEN 'hours'    THEN min_full_day_minutes IS NOT NULL
                     AND min_half_day_minutes IS NOT NULL
    WHEN 'check'    THEN require_face_punch IS NOT NULL
                     AND require_location_punch IS NOT NULL
                     AND require_qr_punch IS NOT NULL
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
);

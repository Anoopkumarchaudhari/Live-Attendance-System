-- 0028_location_only_by_default.sql — a new company starts in 'location' mode
--
-- WHAT THIS CHANGES
--
-- `require_face_punch` has defaulted to TRUE since 0013, so every company came up in
-- 'face' mode: a punch needed an enrolled photo and a live face that matched it. From
-- here a company that has never opened the Rules page is in 'location' mode instead —
-- a punch is one tap plus the geofence — and 'face' is something an owner switches on.
--
-- WHY, GIVEN THAT 0013 ARGUED THE OPPOSITE
--
-- 0013 turned the rule on because, at the time, turning it off meant no check of any
-- kind. That is no longer what 'location' mode is: it is a mode the punch path knows
-- about and records honestly (`face_verified` stays NULL — "no face was involved", never
-- dressed up as "checked and matched"), and the geofence still applies. What it does
-- concede is unchanged and worth restating where the default is set: with no face, the
-- session is the whole of the identity, so a shared password marks somebody present
-- from inside the fence. An owner for whom that matters has one switch to flip.
--
-- The default is the product owner's call about what a first day should feel like. A
-- company whose staff cannot check in until every one of them has enrolled a photo is
-- a company whose first morning is spent on enrolment rather than attendance.
--
-- ONLY THE DEFAULT. NO UPDATE, deliberately, and this is where it differs from 0013.
--
-- 0013 rewrote existing rows because it was closing a hole, and leaving tenants opted
-- out would have left the hole open for exactly the companies with staff in them. This
-- goes the other way — it LOOSENS a control — and silently switching the face check off
-- for a company that is relying on it would be removing a safeguard they chose, or at
-- least have been living under, without telling them. Existing companies keep whatever
-- they have; the Rules page is where an owner changes it, and that change is audited.

BEGIN;

ALTER TABLE attendance_rules
  ALTER COLUMN require_face_punch SET DEFAULT false;

COMMIT;

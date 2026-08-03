-- 0013_face_verified_server_side.sql — the face check becomes a control, not a display
--
-- THE HOLE THIS CLOSES
--
-- Until now a punch could be recorded with no face check at all. Two separate reasons,
-- and both had to go:
--
--   1. `require_face_punch` defaulted to FALSE. A company that never opened the Rules
--      page had no check whatsoever, so anybody holding somebody else's password could
--      mark them present from their own phone. The credentials were the whole of the
--      identity.
--   2. Even with the rule on, the server only asked "does this face belong to SOMEBODY
--      on the roster" and then recorded attendance for whoever won that search. It
--      never asked the question that matters on a personal device: is this the person
--      whose account this is? A face that matched a colleague was accepted, and the
--      punch was silently moved to them.
--
-- From here the server compares the live embedding against the SIGNED-IN USER'S OWN
-- stored template and refuses on a mismatch. Attendance is always recorded for the
-- account that was authenticated — never reassigned.
--
-- WHY A COLUMN RATHER THAN JUST A REFUSAL
--
-- Invariant 3 says a punch must be recordable with PostgreSQL unreachable, and the
-- stored template lives in PostgreSQL. When it cannot be read, the punch still has to
-- be accepted — so there are three states, not two, and an owner has to be able to
-- tell them apart afterwards. A punch taken on trust during an outage must not be
-- indistinguishable from one the server actually checked.

BEGIN;

ALTER TABLE punches
  ADD COLUMN face_verified boolean;

COMMENT ON COLUMN punches.face_verified IS
  'TRUE  = the server compared this embedding against the user''s stored template and it matched. '
  'FALSE = accepted without that comparison because the database was unreachable (invariant 3); evidence only. '
  'NULL  = no face was involved: this user has no template enrolled.';

-- The face_similarity on a verified punch is now the SERVER'S measurement, not the
-- number the client reported. The old comment said "evidence, not proof" because the
-- device was the only thing that had measured anything; that is no longer true when
-- face_verified is TRUE.
COMMENT ON COLUMN punches.face_similarity IS
  'Cosine similarity to the user''s enrolled template. Computed BY THE SERVER when '
  'face_verified is TRUE; client-reported and untrusted otherwise.';

-- An owner reviewing a disputed day wants the unverified ones first, and there will
-- be very few of them — a partial index costs almost nothing and keeps that query
-- from scanning a year of punches.
CREATE INDEX punches_unverified ON punches (company_id, punched_at DESC)
  WHERE face_verified IS FALSE;

-- ---------------------------------------------------------------------------
-- Turn the rule ON, including for companies that already exist
-- ---------------------------------------------------------------------------
-- The default is what protects every company created from now on. The UPDATE is what
-- protects the ones already here, and it is deliberate rather than cautious: leaving
-- existing tenants opted out would mean the fix only applies to companies that do not
-- have any employees yet.
--
-- This does NOT lock anybody out. `require_face_punch` governs whether a person is
-- required to ENROL; it does not by itself refuse punches. The verification that
-- cannot be switched off applies only once somebody has a face on file, and setting
-- that photo is self-service on the profile screen.

ALTER TABLE attendance_rules
  ALTER COLUMN require_face_punch SET DEFAULT true;

UPDATE attendance_rules SET require_face_punch = true WHERE require_face_punch = false;

COMMIT;

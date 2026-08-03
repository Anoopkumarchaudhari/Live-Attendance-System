-- Face authentication for punching (§6.3 extension).
--
-- WHAT IS STORED, AND WHAT IS NOT.
--
-- `face_descriptor` is the 1024-float embedding the recognition CNN produces — a
-- one-way projection of a face into a vector. It is NOT an image and cannot be
-- rendered back into one, which is why it is what gets compared rather than the photo.
-- The photo itself continues to live in object storage behind `photo_key`, on the
-- existing retention clock, so an owner can audit a punch by eye.
--
-- A FACE TEMPLATE IS BIOMETRIC DATA. Under India's DPDP Act that carries obligations
-- the rest of this schema does not: explicit consent, purpose limitation, and deletion
-- on request. `face_consent_at` records the moment the person agreed, so consent is a
-- fact in the row rather than an assumption in the UI — and clearing the three columns
-- together is a complete erasure.
--
-- WHY real[] AND NOT bytea. The comparison is arithmetic (cosine distance), and the
-- array form keeps it inspectable in psql when somebody has to explain to an employee
-- why a match failed. 1024 float4s is ~4KB per person, which is not worth optimising.

ALTER TABLE users
  ADD COLUMN face_descriptor  real[],
  ADD COLUMN face_enrolled_at timestamptz,
  ADD COLUMN face_consent_at  timestamptz;

-- Enrolment is all-or-nothing: a descriptor without the consent that permitted it, or
-- without the moment it was taken, is a record nobody can account for later.
ALTER TABLE users
  ADD CONSTRAINT face_enrolment_complete CHECK (
    (face_descriptor IS NULL AND face_enrolled_at IS NULL AND face_consent_at IS NULL)
    OR
    (face_descriptor IS NOT NULL AND face_enrolled_at IS NOT NULL AND face_consent_at IS NOT NULL)
  );

-- The owner's switch. Default FALSE: turning face checks on for a workforce that has
-- not enrolled yet would lock every one of them out of punching on the same morning.
ALTER TABLE attendance_rules
  ADD COLUMN require_face_punch boolean NOT NULL DEFAULT false;

-- Evidence carried by the punch itself.
--
-- Verification happens ON THE DEVICE — the models run in the browser so that punching
-- still works with the database unreachable (invariant 3). That means these figures are
-- a CLIENT'S CLAIM, and the schema says so by naming them as scores rather than as a
-- verdict. They exist to give an owner something to look at next to the photo when a
-- punch is disputed, not to be trusted as proof on their own.
ALTER TABLE punches
  ADD COLUMN face_similarity  real,
  ADD COLUMN face_liveness    real,
  ADD COLUMN face_antispoof   real;

COMMENT ON COLUMN punches.face_similarity IS
  'Client-reported cosine similarity to the enrolled descriptor, 0..1. Evidence, not proof.';
COMMENT ON COLUMN punches.face_liveness IS
  'Client-reported liveness score, 0..1. Evidence, not proof.';
COMMENT ON COLUMN punches.face_antispoof IS
  'Client-reported anti-spoof score, 0..1. Evidence, not proof.';

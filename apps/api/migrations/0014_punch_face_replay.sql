-- 0014_punch_face_replay.sql — closing the last cheap way to punch as somebody else
--
-- WHAT 0013 LEFT OPEN
--
-- 0013 made the server compare the live embedding against the signed-in user's own
-- template, which killed "punch in a colleague by asserting their name". What it could
-- not stop is a REPLAY: capture one genuine embedding once — from a legitimate scan, a
-- patched client, or the network — and post those same 1024 floats every morning from
-- anywhere. It matches the template perfectly, because it IS the template's owner's
-- face. The comparison cannot tell a live capture from a recording of one.
--
-- A camera never produces the same embedding twice. Lighting, head pose, sensor noise
-- and JPEG quantisation all move it; two consecutive frames of a motionless face differ
-- in the fourth decimal place. So a byte-identical descriptor is not a suspicious
-- coincidence — it is proof that the bytes were stored and re-sent, and there is no
-- honest way to produce one.
--
-- Storing a HASH rather than the descriptor is deliberate. The comparison only ever
-- asks "exactly equal?", which a hash answers; and an embedding is biometric data under
-- the DPDP Act, so a table of them beside every punch would be a far worse thing to
-- hold than the one template per person that already exists. The hash is not reversible
-- into a face.

BEGIN;

ALTER TABLE punches
  ADD COLUMN face_descriptor_hash text;

COMMENT ON COLUMN punches.face_descriptor_hash IS
  'SHA-256 of the face embedding submitted with this punch. Used ONLY to detect an exact '
  'replay of a previously-submitted embedding — a live camera cannot produce the same '
  'bytes twice. Not reversible into a face, and never compared for similarity.';

-- The lookup is "has this exact hash been seen for this user recently", so the index
-- leads with the two equality columns and keeps punched_at for the recency bound.
-- Partial, because the overwhelming majority of rows are NULL here (offline punches,
-- and anyone with no template) and they can never match.
CREATE INDEX punches_face_replay
  ON punches (company_id, user_id, face_descriptor_hash, punched_at DESC)
  WHERE face_descriptor_hash IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Punch photos live as long as the privacy policy says they do
-- ---------------------------------------------------------------------------
-- They were expiring at the end of the local day. That was defensible when the photo
-- only answered "is today's disputed punch real", but it makes the punch photo useless
-- for the thing an owner actually does with it — open a day in the attendance table and
-- look at who checked in. The table defaults to the last five days, so every photo it
-- could show was already deleted.
--
-- 90 days (PHOTO_RETENTION_DAYS) is not a new promise: /privacy has always told
-- employees "Punch photographs are deleted after 90 days by an automatic job". The code
-- was quietly stricter than the published policy, and the two are now the same number.
-- Nothing here changes the purge itself — purgePhotos still deletes the object first
-- and nulls the key second, on whatever expiry the row carries.
--
-- Rows already written keep the expiry they were given. Extending them would resurrect
-- nothing (the objects are gone) and would leave keys pointing at deleted objects.

COMMENT ON COLUMN punches.photo_expires_at IS
  'When the retention job may delete the object and null photo_key. Set at capture from '
  'PHOTO_RETENTION_DAYS, which /privacy states as 90 days.';

COMMIT;

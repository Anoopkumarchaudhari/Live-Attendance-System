-- ---------------------------------------------------------------------------
-- 0041 — find a punch by its photo key, for the orphan-photo sweep
-- ---------------------------------------------------------------------------
--
-- A punch photo is uploaded BEFORE its punch is recorded (the phone PUTs straight to
-- object storage, then sends the key). When the punch is then refused — outside the
-- fence, a face that does not match, a double tap — the object stays in the bucket with
-- no row pointing at it. The nightly retention purge works from rows, so it never saw
-- these, and they were kept forever: a storage bill and a broken retention promise.
--
-- jobs/sweepOrphanPhotos.job.ts lists a day's objects and deletes the ones no punch
-- names. "Does any punch name these keys?" needs this index; without it every lookup
-- walks every punch the company has.
--
-- Partial, so it costs almost nothing: the purge nulls photo_key once a photo's
-- retention ends, so the index only ever holds the photos currently being kept.

CREATE INDEX IF NOT EXISTS punches_photo_key ON punches (photo_key) WHERE photo_key IS NOT NULL;

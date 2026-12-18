-- 0043 — an uploaded profile photo, waiting for the owner.
--
-- Until now a photo change request carried no image: approving it opened a window in
-- which the employee took a new photo LIVE, under the liveness checks. That stays.
--
-- This adds the other route the profile screen now offers — a photo chosen from the
-- gallery. A file proves nothing about who chose it (anybody can upload a colleague's
-- portrait), so an uploaded photo is NEVER applied by the person who sent it. It is
-- stored here, on the request, and becomes the face attendance matches against only
-- when the owner, looking at it beside the current one, approves it. The approval
-- applies it and spends the request in the same transaction ('used').
--
-- The two columns travel together: an image without its template could not be matched
-- against, and a template without its image could not be judged by eye.

BEGIN;

ALTER TABLE photo_change_requests
  ADD COLUMN proposed_photo_key  text,
  ADD COLUMN proposed_descriptor real[];

ALTER TABLE photo_change_requests
  ADD CONSTRAINT proposal_is_whole CHECK (
    (proposed_photo_key IS NULL) = (proposed_descriptor IS NULL)
  );

COMMIT;

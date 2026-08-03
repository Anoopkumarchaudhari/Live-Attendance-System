-- 0012_photo_change_requests.sql — changing your face is a decision somebody else makes
--
-- WHY THIS TABLE EXISTS
--
-- The profile photo stopped being decoration in 0011. It is now the thing a punch is
-- matched against, so whoever controls it controls who can mark that person present.
-- An employee who could silently replace their own template could enrol a colleague's
-- face and hand over their attendance — the exact buddy-punching the face check was
-- added to prevent, carried out through the front door.
--
-- So the FIRST photo is self-service (there is nothing to protect yet, and the person
-- is already authenticated as themselves) and every REPLACEMENT is a request an owner
-- decides. Faces do change — beards, glasses, injury, years — so the answer could not
-- be "never again"; it had to be "not without somebody knowing".
--
-- WHAT IT DELIBERATELY DOES NOT DO
--
-- Approval does not carry a photo. The owner is not approving an image they have seen;
-- they are opening a WINDOW in which the employee may capture a new one, live, on their
-- own device, under the same liveness checks as enrolment. Sending an image along with
-- the request would mean accepting a file the employee chose — and a file is exactly
-- what a live capture exists to avoid.
--
-- Owners have no queue of their own. There is nobody above them to ask, and inventing a
-- self-approval step would be ceremony that records nothing. Their replacements are
-- audit_log entries instead.

BEGIN;

CREATE TYPE photo_request_status AS ENUM ('pending', 'approved', 'rejected', 'used');

CREATE TABLE photo_change_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason        text,
  status        photo_request_status NOT NULL DEFAULT 'pending',
  decided_by    uuid REFERENCES users(id),
  decided_at    timestamptz,
  decision_note text,
  -- Stamped when the employee actually captures under an approved request. An approval
  -- that has been spent is not an approval that stays open: without this, one decision
  -- would license every future replacement.
  used_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),

  -- A decision needs a decider and a time, and neither is meaningful alone. Half a
  -- decision is a row nobody can account for.
  CONSTRAINT decision_is_whole CHECK (
    (status = 'pending' AND decided_by IS NULL AND decided_at IS NULL)
    OR (status <> 'pending' AND decided_by IS NOT NULL AND decided_at IS NOT NULL)
  ),
  CONSTRAINT used_only_after_approval CHECK (used_at IS NULL OR status = 'used')
);

-- ONE OPEN REQUEST PER PERSON, enforced by the database rather than by a check the
-- route performs before inserting. Two tabs, two taps, two pending rows — and then an
-- owner rejects one and approves the other, and the employee's window depends on which
-- one the query happened to read first.
CREATE UNIQUE INDEX photo_change_requests_one_open
  ON photo_change_requests (user_id)
  WHERE status IN ('pending', 'approved');

CREATE INDEX photo_change_requests_queue
  ON photo_change_requests (company_id, status, created_at DESC);

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
-- EXPLICIT, not inherited. 0002 attaches ALTER DEFAULT PRIVILEGES to
-- liveattendance_owner, which covers tables that role creates — production. It does
-- NOT cover a table created by anybody else, and the test harness migrates as its own
-- superuser. Without this the table exists, RLS is armed, and every statement fails
-- with "permission denied", which reads like a missing table rather than a missing
-- grant. 0002's own comment says to do this; it is cheap and it is right either way.
GRANT SELECT, INSERT, UPDATE, DELETE ON photo_change_requests TO liveattendance_app;

-- ---------------------------------------------------------------------------
-- RLS — the same three layers every tenant table carries
-- ---------------------------------------------------------------------------

ALTER TABLE photo_change_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE photo_change_requests FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON photo_change_requests
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

-- An employee sees their own requests and the owner sees everyone's — the same shape
-- as leave_requests, for the same reason: the employee has to be able to read the
-- decision that was made about them.
CREATE POLICY self_or_owner ON photo_change_requests
  AS RESTRICTIVE FOR SELECT
  USING (public.app_sees_all_users() OR user_id = public.app_user_id());

CREATE POLICY self_files ON photo_change_requests
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (
    public.app_sees_all_users()
    OR user_id = public.app_user_id()
  );

-- THE LOAD-BEARING ONE. An employee may file a request; only an owner may decide it.
-- Without this an employee could craft an UPDATE setting their own row to 'approved'
-- and grant themselves the window — which is the entire control this table adds.
--
-- 'system' is included via app_sees_all_users() so that spending an approval (pending
-- -> used) can happen inside the same transaction as the enrolment it authorises. That
-- is not a widening: app.role = 'system' cannot come from a token, only from a route
-- that deliberately asked for it.
CREATE POLICY owner_decides ON photo_change_requests
  AS RESTRICTIVE FOR UPDATE
  USING      (public.app_sees_all_users())
  WITH CHECK (public.app_sees_all_users());

-- Nobody deletes one. A withdrawn request is rejected, which keeps what was asked for
-- and what was answered.
CREATE POLICY no_delete ON photo_change_requests
  AS RESTRICTIVE FOR DELETE
  USING (false);

COMMIT;

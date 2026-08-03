-- 0005_pending_signups.sql — draft state for the two signup wizards
--
-- Both wizards collect details at step 1 and only commit at step 4, so the draft has
-- to live somewhere across the steps.
--
-- NOT in the onboarding token. A JWT is signed, not encrypted: its payload is
-- base64, readable by anyone holding the token. §3.3 step 1 collects a password, and
-- putting that in a token would hand it to anything that logs a request body, a
-- browser extension, or a proxy.
--
-- So: server-side, with the password already argon2-hashed on arrival — there is no
-- point in the flow where a plaintext password is at rest. The onboarding token
-- carries only { email, step } and acts as the key to this row.
--
-- Not tenant-scoped and no RLS, for the same reason otp_challenges is not: for an
-- owner signup no company exists yet, so there is no company_id to set.

BEGIN;

CREATE TABLE pending_signups (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          citext NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('owner', 'employee')),
  -- Everything from the details form EXCEPT the password and the Aadhaar number.
  payload        jsonb NOT NULL,
  password_hash  text NOT NULL,
  -- Aadhaar is encrypted here too, not just at the destination. A draft that sits
  -- for 30 minutes is still personal data under the DPDP Act.
  aadhaar_cipher bytea,
  aadhaar_last4  char(4),
  -- §3.3 step 3: changing the email invalidates verification and sends the wizard
  -- back to step 2. This column is what that resets.
  email_verified boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  -- One live draft per email per kind. A second attempt overwrites the first rather
  -- than leaving two drafts that the token cannot choose between.
  UNIQUE (email, kind)
);

CREATE INDEX pending_signups_expiry ON pending_signups (expires_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON pending_signups TO liveattendance_app;

COMMIT;

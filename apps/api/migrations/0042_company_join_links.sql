-- ---------------------------------------------------------------------------
-- 0042 — joining by QR code
-- ---------------------------------------------------------------------------
--
-- The owner shows a QR code; a new employee scans it with any phone camera or Google
-- Lens, which opens /join/<token> in the browser. The page asks only for name, email
-- and a password, and the request lands in the owner's approval queue like any other.
-- The company-code + owner-email form is unchanged and still works beside it.
--
-- WHY A TOKEN AND NOT THE COMPANY CODE. The code is permanent ("It cannot be changed")
-- and the existing join form pairs it with the owner's email so that knowing one alone
-- is not enough. A QR is printed and pinned to walls; it must be replaceable the day it
-- leaks, without touching the code every existing employee already knows. So it carries
-- a random token of its own, and "Make a new QR code" swaps it — the old one stops
-- working at once.
--
-- WHAT THE TOKEN GRANTS: the right to ASK. Every request still waits for the owner's
-- approval, exactly as one sent with the company code does.
--
-- WHY ITS OWN TABLE rather than a column on `companies`: the developer console's
-- read-only role can SELECT all of `companies` (0002). This keeps the token out of it.
--
-- NO ROW LEVEL SECURITY, for the reason `companies` and `otp_challenges` have none
-- (0003): the one read that matters happens BEFORE anybody is signed in — a phone
-- presenting a token — so there is no tenant to scope to. It is looked up by token
-- (unique, 128 random bits) on the public route and by company id on the owner's,
-- and both are guarded in the route.

CREATE TABLE company_join_links (
  company_id  uuid PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  token       text NOT NULL UNIQUE CHECK (length(token) >= 20),
  created_at  timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON company_join_links TO liveattendance_app;

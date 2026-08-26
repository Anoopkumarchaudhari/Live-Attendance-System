-- 0024_global_user_emails.sql — one email, one account, anywhere in the system
--
-- THE PROBLEM THIS SOLVES
--
-- 0001 made an employee's email unique only WITHIN a company — UNIQUE (company_id,
-- email) — and the employee sign-in form carried a company code to compensate. The
-- code is what resolved the tenant before the password was checked, which is the whole
-- reason employee login never needed the owner's directory lookup.
--
-- Asking a shop-floor worker to keep a twelve-character company code to hand in order
-- to sign in is the largest avoidable failure on that form. Removing it means the email
-- alone has to name exactly one person — so the uniqueness rule and the lookup table
-- have to arrive together, in this file, or the login resolves ambiguously and lands
-- somebody on the wrong company's console.
--
-- WHAT IS ADDED
--
--   1. A refusal to proceed if the existing data already breaks the new rule.
--   2. Columns recording WHEN a person was deactivated or deleted, and what their
--      address was before deletion released it.
--   3. user_directory — email -> (user, company), outside RLS. It is both the login
--      lookup AND the uniqueness constraint; there is deliberately not a second
--      mechanism for the same rule, because two of them drift.
--
-- FORCE ROW LEVEL SECURITY applies to the table OWNER, which is the role running this
-- migration — so a plain SELECT over `users` here returns nothing and the backfill
-- would silently write an empty directory, leaving every existing employee unable to
-- sign in. It is lifted for the duration of this transaction and restored at the end.
-- The application role is not the owner, so policies apply to it throughout regardless.

BEGIN;

ALTER TABLE users NO FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 1. Refuse rather than guess.
--
-- If the same address is already on two accounts there is no correct answer this file
-- can pick: whichever it keeps, somebody loses their sign-in without being asked. So it
-- stops, names every clash, and changes nothing. Resolve them — deactivate the account
-- that should not keep the address, or change its email — then run again.
-- ---------------------------------------------------------------------------

DO $guard$
DECLARE clashes text;
DECLARE n integer;
BEGIN
  SELECT string_agg(line, E'\n' ORDER BY line), count(*)
    INTO clashes, n
    FROM (
      SELECT format('    %s  ->  %s accounts: %s',
                    u.email,
                    count(*),
                    string_agg(c.company_code || ' [' || u.role || '/' || u.status || ']', ', ')) AS line
        FROM users u
        JOIN companies c ON c.id = u.company_id
       GROUP BY u.email
      HAVING count(*) > 1
    ) d;

  IF clashes IS NOT NULL THEN
    RAISE EXCEPTION 'cannot make user emails globally unique — % address(es) are on more than one account', n
      USING DETAIL = E'\n' || clashes,
            HINT = 'Give each account its own address, or remove the duplicates, then re-run. Nothing has been changed.';
  END IF;
END
$guard$;

-- ---------------------------------------------------------------------------
-- 2. What a status change leaves behind.
--
-- `deleted_email` exists because deletion RELEASES the address. A removed employee's
-- row is kept — every punch, attendance day and payslip references it — but their email
-- is rewritten to a tombstone so the same person, or anybody else, can sign up with
-- that address again. The original is preserved here so the record still says who it
-- belonged to; losing it would leave a payroll register naming somebody nobody can
-- identify afterwards.
--
-- The two timestamps are not derivable from `updated_at`, which any later edit moves.
-- ---------------------------------------------------------------------------

ALTER TABLE users
  ADD COLUMN deleted_email  citext,
  ADD COLUMN deactivated_at timestamptz,
  ADD COLUMN deleted_at     timestamptz;

-- A live account has no released address. Without this, a restore that forgot to clear
-- the column would leave the row claiming an email it also holds.
ALTER TABLE users ADD CONSTRAINT deleted_email_only_when_deleted
  CHECK (deleted_email IS NULL OR status = 'deleted');

COMMENT ON COLUMN users.deleted_email IS
  'The address this account held before deletion released it. NULL unless status = deleted.';

-- ---------------------------------------------------------------------------
-- 3. user_directory — the lookup, and the uniqueness rule, in one object.
--
-- The same shape and the same reasoning as owner_directory (0004) and
-- delegate_directory (0019): something has to sit outside the tenant predicate for the
-- predicate to be resolvable, because at the moment a login form is submitted there is
-- no company_id to set — finding it is the point of the lookup.
--
-- It holds NO CREDENTIALS. The password hash, status and lockout state stay in `users`
-- and are read inside a proper tenant transaction once the company is known, so this
-- shortens the lookup without widening what a leak would expose.
--
-- owner_directory is NOT replaced by it. That table carries UNIQUE (company_id), which
-- is what enforces one owner per company; this one carries UNIQUE (email), which is a
-- different rule. Both are trigger-maintained from the same source rows, so they cannot
-- disagree about a mapping.
-- ---------------------------------------------------------------------------

CREATE TABLE user_directory (
  email      citext PRIMARY KEY,
  user_id    uuid      NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
  company_id uuid      NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role       user_role NOT NULL,
  UNIQUE (user_id)
);

COMMENT ON TABLE user_directory IS
  'Email -> user + company for every account that can sign in, outside RLS so login '
  'can resolve a tenant. Its primary key IS the global uniqueness rule. '
  'Trigger-maintained from users; never written to by the application.';

-- Deliberately no RLS: this table is what makes the predicate resolvable. The route
-- layer restricts it to the login and signup paths, and it is never returned to a
-- client in any shape.

CREATE FUNCTION public.sync_user_directory() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$sync$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM user_directory WHERE user_id = OLD.id;
    RETURN OLD;
  END IF;

  -- A deleted account holds no address. This is what frees the email for reuse, and it
  -- is also what stops a removed person signing in: the login resolves through this
  -- table, so a missing row is an unknown email — the same answer a stranger gets.
  IF NEW.status = 'deleted' THEN
    DELETE FROM user_directory WHERE user_id = NEW.id;
    RETURN NEW;
  END IF;

  -- THE REFUSAL IS EXPLICIT rather than an ON CONFLICT clause.
  --
  -- `ON CONFLICT (email) DO UPDATE` — what owner_directory does — is right there
  -- because its conflict target is company_id, so an update means "this company's owner
  -- changed". Here the target is the email itself, and DO UPDATE would mean one account
  -- silently taking another's address: the exact thing this table exists to prevent,
  -- expressed as a successful write.
  --
  -- DO NOTHING is no better. It fails silently, leaving `users` updated and the
  -- directory pointing at somebody else — an account that cannot sign in, and no error
  -- anywhere to say why.
  IF EXISTS (SELECT 1 FROM user_directory WHERE email = NEW.email AND user_id <> NEW.id) THEN
    RAISE EXCEPTION 'that email address is already registered'
      USING ERRCODE = 'unique_violation', CONSTRAINT = 'user_directory_pkey';
  END IF;

  -- A changed address leaves the previous one mapped to this person. Deleted BEFORE the
  -- insert, because UNIQUE (user_id) would otherwise reject the new row.
  DELETE FROM user_directory WHERE user_id = NEW.id AND email <> NEW.email;

  INSERT INTO user_directory (email, user_id, company_id, role)
    VALUES (NEW.email, NEW.id, NEW.company_id, NEW.role)
  -- The EXISTS above proved any conflicting row is this user's own, so this is a
  -- refresh of their own mapping — a role change, or a restore — never a takeover.
  ON CONFLICT (email) DO UPDATE
    SET user_id = EXCLUDED.user_id, company_id = EXCLUDED.company_id, role = EXCLUDED.role;

  RETURN NEW;
END;
$sync$;

-- SECURITY DEFINER because the trigger writes to a table the app role has no need to
-- write to directly; the app is granted SELECT only. search_path is pinned so a caller
-- cannot redirect `user_directory` to a table of their own.
REVOKE ALL ON FUNCTION public.sync_user_directory() FROM PUBLIC;

CREATE TRIGGER users_sync_user_directory
  AFTER INSERT OR UPDATE OF email, role, company_id, status OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION public.sync_user_directory();

GRANT SELECT ON user_directory TO liveattendance_app;
REVOKE INSERT, UPDATE, DELETE ON user_directory FROM liveattendance_app;

-- Backfill. Step 1 has already proved this cannot collide; if it somehow does, the
-- primary key stops the migration rather than writing a directory that is missing
-- somebody — which would present as "my password stopped working" and nothing else.
INSERT INTO user_directory (email, user_id, company_id, role)
SELECT u.email, u.id, u.company_id, u.role FROM users u WHERE u.status <> 'deleted';

ALTER TABLE users FORCE ROW LEVEL SECURITY;

COMMIT;

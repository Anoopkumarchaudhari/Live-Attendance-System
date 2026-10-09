-- 0034_delegate_email_login.sql — a delegate signs in with their email, not a username
--
-- THE PROBLEM THIS SOLVES
--
-- 0019 gave a delegate a USERNAME, unique across the whole platform, because the sign-in
-- form carries no company code and something had to name exactly one account. That holds
-- — two companies can never both own "manager", so the same username and password can
-- never open the wrong company — but the way it holds is the problem:
--
--   * The names everybody wants are the names everybody wants. "manager", "accounts"
--     and "supervisor" go to whichever company asks first, and every owner after that is
--     told to "pick something more specific" for a reason that has nothing to do with
--     them.
--   * That refusal is an answer to a question about SOMEBODY ELSE'S company. Any owner
--     can type usernames into the form and learn which ones exist on the platform.
--   * A guessable name is a guessable target. Five wrong passwords lock an account, and
--     anybody who can spell "manager" can keep another company's supervisor locked out.
--
-- An email address has none of those properties. It is already unique to a person, it
-- is not something a stranger can enumerate from a dictionary, and the delegate already
-- has one on file — it is where their sign-in code goes, so they cannot be without it.
-- It is also what the owner and every member of staff already sign in with (0004, 0024):
-- a third identifier, used by one kind of account, was the odd one out.
--
-- WHAT CHANGES
--
--   1. delegate_directory is rebuilt keyed by EMAIL. As in 0024, that primary key is
--      both the login lookup and the uniqueness rule — one mechanism, so the two cannot
--      drift apart.
--   2. `delegates.username` is dropped. Nothing signs in with it any more, and a column
--      that looks like an identifier and is not one is how the next reader gets it wrong.
--
-- ONE ADDRESS, ONE VIEWING ACCOUNT, ANYWHERE. The same person cannot be a delegate for
-- two companies under one address, which is the price of a sign-in form that asks for an
-- email and a password and nothing else — the same trade 0024 made for staff. It is NOT
-- a rule against a delegate's address also being an employee's or an owner's: those sign
-- in on other forms and resolve through other directories.
--
-- FORCE ROW LEVEL SECURITY applies to the table OWNER, which is the role running this
-- migration — so a plain SELECT over `delegates` here returns nothing, the guard below
-- would find no clashes because it could see no rows, and the backfill would write an
-- empty directory that locked every existing delegate out. It is lifted for the duration
-- of this transaction and restored at the end, exactly as 0024 does for `users`.

BEGIN;

ALTER TABLE delegates NO FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 1. Refuse rather than guess.
--
-- Until now two delegates could share an address — it was only where a code was sent.
-- If any do, there is no correct answer this file can pick: whichever account keeps the
-- address, the other can no longer sign in, and nobody was asked. So it stops, names
-- every clash, and changes nothing.
-- ---------------------------------------------------------------------------

DO $guard$
DECLARE clashes text;
DECLARE n integer;
BEGIN
  SELECT string_agg(line, E'\n' ORDER BY line), count(*)
    INTO clashes, n
    FROM (
      SELECT format('    %s  ->  %s accounts: %s',
                    d.email,
                    count(*),
                    string_agg(c.company_code || ' [' || d.username || ']', ', ')) AS line
        FROM delegates d
        JOIN companies c ON c.id = d.company_id
       GROUP BY d.email
      HAVING count(*) > 1
    ) dup;

  IF clashes IS NOT NULL THEN
    RAISE EXCEPTION 'cannot make delegate emails the sign-in — % address(es) are on more than one viewing account', n
      USING DETAIL = E'\n' || clashes,
            HINT = 'Give each account its own address on the Permissions screen, or remove the duplicates, then re-run. Nothing has been changed.';
  END IF;
END
$guard$;

-- ---------------------------------------------------------------------------
-- 2. The directory, keyed by the thing people now type.
--
-- Dropped and rebuilt rather than altered in place: it is derived data — every row is
-- a copy of two columns from `delegates` — and rebuilding it from the source is simpler
-- to reason about than renaming a primary key underneath a live trigger.
-- ---------------------------------------------------------------------------

DROP TRIGGER delegates_directory_sync ON delegates;
DROP FUNCTION public.sync_delegate_directory();
DROP TABLE delegate_directory;

CREATE TABLE delegate_directory (
  email       citext PRIMARY KEY,
  -- UNIQUE, so a delegate has exactly one row here and the trigger below can refresh it
  -- in place when their address changes.
  delegate_id uuid NOT NULL UNIQUE REFERENCES delegates(id) ON DELETE CASCADE,
  company_id  uuid NOT NULL        REFERENCES companies(id) ON DELETE CASCADE
);

COMMENT ON TABLE delegate_directory IS
  'Delegate email -> account + company, outside RLS so delegate login can resolve a '
  'tenant. Its primary key IS the rule that one address holds one viewing account. '
  'Trigger-maintained from delegates; never written to by the application.';

-- Deliberately no RLS, for the reason given in 0019 and 0024: this table is what makes
-- the tenant predicate resolvable. It holds NO CREDENTIALS — no hash, no permissions, no
-- lockout state — and it is never returned to a client in any shape.

CREATE FUNCTION public.sync_delegate_directory() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$sync$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM delegate_directory WHERE delegate_id = OLD.id;
    RETURN OLD;
  END IF;

  -- THE CONFLICT TARGET IS THE DELEGATE, NOT THE EMAIL, and that is the whole safety of
  -- this function.
  --
  -- `ON CONFLICT (email) DO UPDATE` would mean one account silently taking another's
  -- address — the exact thing this table exists to prevent, expressed as a successful
  -- write. With the delegate as the target, the only row this statement may overwrite
  -- is the SAME delegate's own (their address or company changed); an address already
  -- held by somebody else collides with the primary key instead and raises 23505, which
  -- aborts the write to `delegates` that fired this trigger.
  --
  -- It is also why there is no "does it exist" check in front: two owners adding the
  -- same address in the same instant would both pass a check and only the index can
  -- tell them apart.
  INSERT INTO delegate_directory (email, delegate_id, company_id)
    VALUES (NEW.email, NEW.id, NEW.company_id)
  ON CONFLICT (delegate_id) DO UPDATE
    SET email = EXCLUDED.email, company_id = EXCLUDED.company_id;

  RETURN NEW;
END;
$sync$;

-- SECURITY DEFINER because the trigger writes to a table the app role has no need to
-- write to directly; the app is granted SELECT only. search_path is pinned so a caller
-- cannot redirect `delegate_directory` to a table of their own.
REVOKE ALL ON FUNCTION public.sync_delegate_directory() FROM PUBLIC;

CREATE TRIGGER delegates_directory_sync
  AFTER INSERT OR UPDATE OF email, company_id OR DELETE ON delegates
  FOR EACH ROW EXECUTE FUNCTION public.sync_delegate_directory();

GRANT SELECT ON delegate_directory TO liveattendance_app;
REVOKE INSERT, UPDATE, DELETE ON delegate_directory FROM liveattendance_app;

-- Backfill. Step 1 has already proved this cannot collide; if it somehow does, the
-- primary key stops the migration rather than writing a directory that is missing
-- somebody — which would present as "my password stopped working" and nothing else.
INSERT INTO delegate_directory (email, delegate_id, company_id)
SELECT d.email, d.id, d.company_id FROM delegates d;

-- ---------------------------------------------------------------------------
-- 3. The username goes.
--
-- Its UNIQUE index goes with it. Existing delegates lose nothing they need: the name
-- the owner gave the account and the address it signs in with are both still here, and
-- every audit entry that recorded a username keeps the copy it took at the time.
-- ---------------------------------------------------------------------------

ALTER TABLE delegates DROP COLUMN username;

ALTER TABLE delegates FORCE ROW LEVEL SECURITY;

COMMIT;

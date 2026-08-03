-- 0004_owner_directory.sql — resolving an owner login before tenant context exists
--
-- THE PROBLEM
--
-- §3.6 specifies that an owner logs in with email and password alone: "Email
-- resolves one row via the partial unique index." But `users` is under RLS, and
-- every policy on it is predicated on app.company_id. At the moment the login form
-- is submitted there is no company_id to set — finding it is the entire point of the
-- lookup. A query against `users` with no context returns zero rows, so owner login
-- as specified cannot work.
--
-- Employee login does not have this problem: its form carries the company code, so
-- the tenant is known before the password is checked. That asymmetry is exactly why
-- 0001 has two different unique indexes on users.
--
-- WHAT WAS REJECTED
--
--   * A SECURITY DEFINER function owned by liveattendance_owner. FORCE ROW LEVEL
--     SECURITY makes the owner subject to its own policies, so this does not work
--     without also granting BYPASSRLS somewhere — which puts a role that ignores
--     every policy on the login path, the most-attacked route in the system.
--   * Dropping RLS from `users`. It is the isolation boundary.
--
-- THE APPROACH
--
-- A narrow directory outside RLS, mapping an owner's email to their company — the
-- same move `companies` already makes, and for the same reason: something has to sit
-- outside the predicate for the predicate to be resolvable.
--
-- It holds no credentials. The password hash, status and lockout state all stay in
-- `users` and are read inside a proper tenant transaction once company_id is known,
-- so this table shortens the lookup without widening what a leak would expose.
--
-- It is maintained by trigger rather than by application code. A duplicated mapping
-- that the application has to remember to update is a mapping that drifts, and a
-- stale row here means an owner either cannot log in or resolves to the wrong
-- company.

BEGIN;

CREATE TABLE owner_directory (
  email      citext PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  UNIQUE (company_id)
);

COMMENT ON TABLE owner_directory IS
  'Owner email -> company, outside RLS so owner login can resolve a tenant. '
  'Trigger-maintained from users; never written to by the application.';

-- Deliberately no RLS: this table is what makes the predicate resolvable.
-- The route layer restricts it to the login path, and it is never returned to a
-- client in any shape.

CREATE FUNCTION public.sync_owner_directory() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.role = 'owner' THEN
      DELETE FROM owner_directory WHERE user_id = OLD.id;
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.role = 'owner' THEN
    INSERT INTO owner_directory (email, user_id, company_id)
      VALUES (NEW.email, NEW.id, NEW.company_id)
    ON CONFLICT (company_id) DO UPDATE
      SET email = EXCLUDED.email, user_id = EXCLUDED.user_id;

    -- An owner's email change leaves the previous address mapped to them. Without
    -- this, the old address still resolves and the login lookup finds a row whose
    -- password check will then fail confusingly rather than cleanly.
    DELETE FROM owner_directory WHERE user_id = NEW.id AND email <> NEW.email;

  ELSIF TG_OP = 'UPDATE' AND OLD.role = 'owner' THEN
    -- Demotion. Not a flow that exists today, but leaving a dangling mapping would
    -- let a former owner's email resolve a company.
    DELETE FROM owner_directory WHERE user_id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

-- SECURITY DEFINER because the trigger writes to a table the app role has no need to
-- write to directly; the app is granted SELECT only (below). search_path is pinned
-- so a caller cannot redirect `owner_directory` to a table of their own.
REVOKE ALL ON FUNCTION public.sync_owner_directory() FROM PUBLIC;

CREATE TRIGGER users_sync_owner_directory
  AFTER INSERT OR UPDATE OF email, role, company_id OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION public.sync_owner_directory();

-- Read-only for the application. Writes happen only through the trigger, so the
-- mapping cannot drift from `users` even via a bug in the onboarding transaction.
GRANT SELECT ON owner_directory TO liveattendance_app;
REVOKE INSERT, UPDATE, DELETE ON owner_directory FROM liveattendance_app;

-- Backfill any owners created before this migration.
INSERT INTO owner_directory (email, user_id, company_id)
SELECT u.email, u.id, u.company_id FROM users u WHERE u.role = 'owner'
ON CONFLICT (company_id) DO NOTHING;

COMMIT;

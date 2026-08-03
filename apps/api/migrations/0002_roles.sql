-- 0002_roles.sql — roles and grants
--
-- Three roles, three jobs:
--   liveattendance_owner  owns the tables, runs migrations, never serves traffic
--   liveattendance_app    the API — not owner, not superuser, no BYPASSRLS
--   liveattendance_ro     the developer console — read-only, narrow
--
-- Passwords are NOT set here. A password in a checked-in migration is a password in
-- everyone's git history. deploy/bootstrap.sql sets them once per environment from
-- the values in .env; this file only has to make the roles exist so the grants below
-- have something to attach to, and it is idempotent so re-running is harmless.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'liveattendance_owner') THEN
    CREATE ROLE liveattendance_owner LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'liveattendance_app') THEN
    CREATE ROLE liveattendance_app LOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'liveattendance_ro') THEN
    CREATE ROLE liveattendance_ro LOGIN;
  END IF;
END $$;

-- Stripping SUPERUSER/BYPASSRLS and granting CONNECT are deliberately NOT done here.
-- Both need privileges the migration role does not have — and should not have, since
-- a migration role that can grant itself BYPASSRLS is not a boundary. They live in
-- deploy/bootstrap.sql, which runs once as a superuser. assertRls re-checks the role
-- attributes at every boot, so a drift between the two fails closed.

-- ---------------------------------------------------------------------------
-- The API role
-- ---------------------------------------------------------------------------

GRANT USAGE ON SCHEMA public TO liveattendance_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public
  TO liveattendance_app;

-- audit_log.id is a bigserial. Without USAGE on its sequence, every INSERT into
-- audit_log fails with "permission denied for sequence" — and since every mutating
-- route writes an audit entry, that is every mutating route.
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO liveattendance_app;

-- GRANT ... ON ALL TABLES applies only to tables that exist right now. Without
-- these, the first table added by migration 0004 is invisible to the app role and
-- the failure looks like a missing table rather than a missing grant.
--
-- Attached to liveattendance_owner because that is the role that creates objects in
-- production. Anything created by a different role needs its own explicit grant.
ALTER DEFAULT PRIVILEGES FOR ROLE liveattendance_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO liveattendance_app;
ALTER DEFAULT PRIVILEGES FOR ROLE liveattendance_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO liveattendance_app;

-- Append-only history. This is what makes "the application cannot rewrite the
-- record" a property of the database rather than a promise about the code.
REVOKE UPDATE, DELETE ON audit_log FROM liveattendance_app;

-- The app must never alter its own isolation boundary. Without this it could
-- ALTER TABLE ... DISABLE ROW LEVEL SECURITY on anything it owns — it owns nothing,
-- so this is defence in depth against a future ownership mistake.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- The developer console role
--
-- Deliberately narrow. Under the v1 bring-your-own-database model the console
-- architecturally could not read tenant records; now it can, so the guarantee is
-- access control rather than architecture. No grant on attendance, punches or
-- compensation — assert that in a test, do not assume it.
-- ---------------------------------------------------------------------------

GRANT USAGE ON SCHEMA public TO liveattendance_ro;
GRANT SELECT ON companies TO liveattendance_ro;

-- The console's tenant table needs owner name, owner email and an approved-employee
-- count, so `users` is unavoidable — but only these columns. Column-level grants
-- keep password_hash and aadhaar_cipher out of reach entirely, which a table-level
-- grant would not.
GRANT SELECT (id, company_id, name, email, role, status, created_at)
  ON users TO liveattendance_ro;

-- The technical documentation grants audit_log to this role. It is withheld here on
-- purpose: audit_log.before/after carry salary values in JSONB, so granting it hands
-- the console the compensation data the previous grant was written to deny. If the
-- console genuinely needs change history, add a view that filters
-- entity <> 'compensation' and grant that instead.

COMMIT;

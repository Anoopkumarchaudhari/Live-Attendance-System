-- bootstrap.sql — run ONCE per environment, as a superuser, before migrations.
--
-- Migrations create the three roles but deliberately set no passwords: a password in
-- a checked-in migration is a password in everyone's git history forever. This file
-- is the one place they are set, and it is NOT checked in with real values — replace
-- the placeholders from your .env before running, or pipe it through envsubst.
--
--   psql "$SUPERUSER_URL" -f deploy/bootstrap.sql
--   pnpm migrate
--
-- Re-running is safe: it only ever ALTERs.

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

ALTER ROLE liveattendance_owner PASSWORD 'owner_dev_password';
ALTER ROLE liveattendance_app   PASSWORD 'app_dev_password';
ALTER ROLE liveattendance_ro    PASSWORD 'ro_dev_password';

-- The app role must never be able to reach around RLS. assertRls also checks this at
-- every boot, but stripping the attributes here means a privilege granted during a
-- debugging session does not quietly survive.
ALTER ROLE liveattendance_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
ALTER ROLE liveattendance_ro  NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

-- Migrations run as liveattendance_owner, so it must own the schema its tables land
-- in. It is NOT a superuser: FORCE ROW LEVEL SECURITY makes even the owner subject
-- to policies, and that only means anything if the owner cannot simply bypass them.
ALTER SCHEMA public OWNER TO liveattendance_owner;

-- Extensions are installed here rather than in 0001 because CREATE EXTENSION needs
-- CREATE on the database, which the migration role should not have permanently. The
-- `IF NOT EXISTS` in 0001 then finds them already present and does nothing — so the
-- migration stays runnable on a database where a platform (RDS, Cloud SQL) installs
-- extensions for you and never grants the privilege at all.
CREATE EXTENSION IF NOT EXISTS pgcrypto;    -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;      -- case-insensitive email
CREATE EXTENSION IF NOT EXISTS btree_gist;  -- the leave exclusion constraint

-- Database-level grants: only the database owner can issue these, which the
-- migration role is not.
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO liveattendance_app', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO liveattendance_ro',  current_database());
END $$;

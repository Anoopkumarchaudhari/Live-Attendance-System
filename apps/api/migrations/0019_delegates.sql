-- 0019_delegates.sql — accounts that can LOOK, and nothing else
--
-- WHAT THIS IS FOR
--
-- An owner is one person, and the console holds things other people legitimately need
-- to see: a supervisor checking who is in, an accounts clerk reading the attendance a
-- payroll run is built on. Today the only way to give them that is to hand over the
-- owner's password, which hands over everything — salaries, the roster, the ability to
-- correct attendance and approve leave — and leaves an audit trail that says the owner
-- did it.
--
-- A delegate is a named account with a username, its own password, its own second
-- factor, and a list of screens it may READ. It cannot write anything at all.
--
-- WHY NOT A ROW IN `users`
--
-- Because a delegate is not a person the company employs, and `users` is the roster.
-- Every attendance derivation, every payroll count, markAbsent, the leaderboard and the
-- employee directory all read that table — so a delegate in it would need excluding from
-- each of them, one WHERE clause at a time, and the first one anybody forgot would show
-- up as a supervisor marked absent or a headcount that pays somebody who does not work
-- here. Keeping them out of `users` makes that a structural impossibility rather than a
-- rule to remember.
--
-- HOW "READ ONLY" IS ENFORCED — three layers, and only the first is code:
--
--   1. The route guard refuses any non-GET request from a delegate, and any GET whose
--      area is not on their permission list.
--   2. `app.role = 'viewer'` satisfies `app_sees_all_users()` (so they can read the
--      company) but never `app_is_owner()`, so every owner-gated write policy in the
--      schema refuses them.
--   3. Their transactions are opened `READ ONLY`, so PostgreSQL itself rejects any
--      INSERT, UPDATE or DELETE with 25006 — whatever the route or the policies do.
--
-- Layer 3 is the one that holds when layers 1 and 2 are wrong. That is the point of it.

BEGIN;

/**
 * SEEING EVERYONE AND ACTING FOR EVERYONE ARE NOW TWO DIFFERENT QUESTIONS.
 *
 * `app_sees_all_users()` was written in 0006 as "the contexts allowed to see a whole
 * company", and later migrations reached for it to gate WRITES as well — 0008's holiday
 * insert/update/delete, 0009's `owner_decides` on leave, 0012's on photo requests. That
 * was harmless while the only members were owner and system, which are the same set
 * either way.
 *
 * It stops being harmless the moment a read-only role joins. Adding 'viewer' to that
 * one function would have granted a delegate the right to write holidays, APPROVE
 * LEAVE, and decide photo requests at the policy layer — three of the most consequential
 * writes in the product — while the route guard and the read-only transaction went on
 * looking correct above it. That is not a theory: the delegates test asserts a viewer
 * cannot insert a holiday, and it failed exactly this way before this split existed.
 *
 * So the predicate is split by what it authorises:
 *
 *   app_sees_all_users()   VISIBILITY — owner, system, viewer
 *   app_writes_all_users() AUTHORITY  — owner, system, and never a viewer
 *
 * Every write policy that named the first is repointed at the second below. Nothing
 * else changes: for owner and system the two are identical, which is why this is a
 * rename with a new member rather than a change of behaviour for anybody existing.
 */
CREATE FUNCTION public.app_writes_all_users() RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT public.app_role() IN ('owner', 'system') $$;

CREATE OR REPLACE FUNCTION public.app_sees_all_users() RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE AS
$$ SELECT public.app_role() IN ('owner', 'system', 'viewer') $$;

-- 0008 — holidays. A viewer reads the calendar; only an owner or the seeding job writes it.
DROP POLICY owner_writes_insert ON holidays;
DROP POLICY owner_writes_update ON holidays;
DROP POLICY owner_writes_delete ON holidays;

CREATE POLICY owner_writes_insert ON holidays
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (public.app_writes_all_users());

CREATE POLICY owner_writes_update ON holidays
  AS RESTRICTIVE FOR UPDATE
  USING      (public.app_writes_all_users())
  WITH CHECK (public.app_writes_all_users());

CREATE POLICY owner_writes_delete ON holidays
  AS RESTRICTIVE FOR DELETE
  USING (public.app_writes_all_users());

-- 0009 — deciding leave. The single most consequential write a delegate must not reach.
DROP POLICY owner_decides ON leave_requests;
DROP POLICY self_files ON leave_requests;

CREATE POLICY owner_decides ON leave_requests
  AS RESTRICTIVE FOR UPDATE
  USING      (public.app_writes_all_users())
  WITH CHECK (public.app_writes_all_users());

CREATE POLICY self_files ON leave_requests
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (
    public.app_writes_all_users()
    OR user_id = public.app_user_id()
  );

-- 0012 — deciding a photo change, which grants somebody a new face template.
DROP POLICY owner_decides ON photo_change_requests;
DROP POLICY self_files ON photo_change_requests;

CREATE POLICY owner_decides ON photo_change_requests
  AS RESTRICTIVE FOR UPDATE
  USING      (public.app_writes_all_users())
  WITH CHECK (public.app_writes_all_users());

CREATE POLICY self_files ON photo_change_requests
  AS RESTRICTIVE FOR INSERT
  WITH CHECK (
    public.app_writes_all_users()
    OR user_id = public.app_user_id()
  );

CREATE TABLE delegates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,

  /*
   * GLOBALLY UNIQUE, not per company, because the sign-in form asks for a username and
   * a password and nothing else. An employee's sign-in can be per-company because it
   * carries the company code; adding one here would mean a supervisor memorising a code
   * to reach a screen they are only allowed to read. Uniqueness across companies is the
   * price of that, and `citext` makes it case-insensitive so nobody is locked out by a
   * capital letter.
   */
  username      citext NOT NULL UNIQUE CHECK (btrim(username) <> ''),
  name          text NOT NULL CHECK (btrim(name) <> ''),

  /*
   * Their OWN address, and it is not optional. It receives the sign-in code, so an
   * account without one could never complete a login — and the owner is emailed
   * separately when a sign-in happens, which is the visibility they asked for.
   */
  email         citext NOT NULL,
  password_hash text NOT NULL,

  /**
   * WHICH SCREENS THEY MAY READ.
   *
   * A text[] rather than a table of rows, deliberately: this is a short fixed list of
   * areas that only ever changes when the console grows a screen, always read whole,
   * and never joined against. A permissions table would be three joins to answer a
   * question one array answers, and would tempt somebody into per-record permissions —
   * which this feature is explicitly not.
   *
   * NOT VALIDATED AGAINST AN ENUM HERE. The route validates against the shared list, so
   * adding a screen is one edit in TypeScript rather than a migration; and an unknown
   * string in this column grants nothing, because the guard tests for membership.
   */
  permissions   text[] NOT NULL DEFAULT '{}',

  /* Disabled rather than deleted, so a departing supervisor's audit trail survives. */
  is_active     boolean NOT NULL DEFAULT true,

  -- The same lockout machinery `users` carries. A delegate account is a password on the
  -- internet like any other, and the login route applies the same 5-failure rule.
  failed_logins integer NOT NULL DEFAULT 0,
  locked_until  timestamptz,
  last_login_at timestamptz,

  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- The login reads by username before any tenant context exists, so it must be fast and
-- it must not need one. UNIQUE above provides the index.
CREATE INDEX delegates_by_company ON delegates (company_id);

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
-- Stated, though 0002's DEFAULT PRIVILEGES already grant all four to the app role — see
-- 0017 for why that distinction is written down every time now. The controls below are
-- policies, not grants.
GRANT SELECT, INSERT, UPDATE, DELETE ON delegates TO liveattendance_app;

ALTER TABLE delegates ENABLE ROW LEVEL SECURITY;
ALTER TABLE delegates FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON delegates
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

/**
 * ONLY THE OWNER MANAGES THEM — and a delegate cannot see this table at all.
 *
 * That is narrower than their access to every other table, and it is meant to be: the
 * delegate list is the company's access-control configuration. A supervisor able to
 * read it learns which other accounts exist and what each may see, which is the
 * reconnaissance step before anything else. `app_sees_all_users()` would have let them
 * in, so this names `app_is_owner()` instead.
 *
 * 'system' is included because the LOGIN path writes here — the failure counter, the
 * lockout, `last_login_at` — and at that moment there is no owner in the picture. It is
 * the same context the sync drain uses, and it cannot be reached from a token.
 */
CREATE POLICY owner_or_system ON delegates
  AS RESTRICTIVE FOR ALL
  USING      (public.app_is_owner() OR public.app_is_system())
  WITH CHECK (public.app_is_owner() OR public.app_is_system());

/**
 * RESOLVING A USERNAME BEFORE THERE IS A TENANT — the same problem 0004 solved for
 * owner login, solved the same way.
 *
 * At the moment the delegate sign-in form is submitted there is no company_id to set,
 * and finding it is the entire point of the lookup. `delegates` is under RLS and every
 * policy on it needs a context, so a query with none returns zero rows. Something has
 * to sit outside the predicate for the predicate to be resolvable.
 *
 * It holds NO CREDENTIALS — no hash, no permissions, no lockout state. All of that
 * stays in `delegates` and is read inside a proper transaction once the company is
 * known, so this shortens the lookup without widening what a leak would expose. The
 * same reasoning, line for line, as owner_directory.
 *
 * Trigger-maintained, because a duplicated mapping the application has to remember to
 * update is one that drifts — and a stale row here means a delegate either cannot sign
 * in or resolves to the wrong company.
 */
CREATE TABLE delegate_directory (
  username   citext PRIMARY KEY,
  delegate_id uuid NOT NULL REFERENCES delegates(id)  ON DELETE CASCADE,
  company_id  uuid NOT NULL REFERENCES companies(id)  ON DELETE CASCADE
);

COMMENT ON TABLE delegate_directory IS
  'Delegate username -> company, outside RLS so delegate login can resolve a tenant. '
  'Trigger-maintained from delegates; never written to by the application.';

CREATE FUNCTION public.sync_delegate_directory() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM delegate_directory WHERE delegate_id = OLD.id;
    RETURN OLD;
  END IF;

  INSERT INTO delegate_directory (username, delegate_id, company_id)
    VALUES (NEW.username, NEW.id, NEW.company_id)
  ON CONFLICT (username) DO UPDATE
    SET delegate_id = EXCLUDED.delegate_id, company_id = EXCLUDED.company_id;

  -- A renamed delegate leaves the previous username mapped to them. Without this the
  -- old name still resolves, and the login finds a row whose password check then fails
  -- confusingly rather than cleanly.
  DELETE FROM delegate_directory
   WHERE delegate_id = NEW.id AND username <> NEW.username;

  RETURN NEW;
END;
$$;

CREATE TRIGGER delegates_directory_sync
  AFTER INSERT OR UPDATE OR DELETE ON delegates
  FOR EACH ROW EXECUTE FUNCTION public.sync_delegate_directory();

GRANT SELECT ON delegate_directory TO liveattendance_app;

/**
 * ONE SESSION MECHANISM, NOT TWO.
 *
 * `refresh_sessions.user_id` references `users`, where a delegate deliberately has no
 * row — so a delegate session could not be stored without either putting them in the
 * roster (see the header of this file for why not) or building a second session table.
 *
 * A second table was the tempting option and is the wrong one: /auth/refresh,
 * /auth/logout and "revoke all sessions" would each grow a branch, and the day somebody
 * adds a third they will update one of the three. Revocation is a security control, and
 * a control with two implementations has the weaker one's guarantees.
 *
 * So the column is added here and the subject becomes "exactly one of the two".
 */
ALTER TABLE refresh_sessions ALTER COLUMN user_id DROP NOT NULL;

ALTER TABLE refresh_sessions
  ADD COLUMN delegate_id uuid REFERENCES delegates(id) ON DELETE CASCADE;

-- `<>` on two booleans is XOR: exactly one of the two is set, never both and never
-- neither. A session belonging to nobody is a row that no revocation would ever match.
ALTER TABLE refresh_sessions
  ADD CONSTRAINT refresh_session_has_one_subject
  CHECK ((user_id IS NULL) <> (delegate_id IS NULL));

/**
 * The policy keeps its shape — "this session is mine" — now that "mine" has two
 * possible columns. COALESCE picks whichever is set, and the CHECK above guarantees
 * that is exactly one.
 *
 * THE SYSTEM BRANCH IS NEW, and it is here because of a circularity a delegate session
 * creates. Writing the session row is the one write a delegate's own login needs — but
 * their transactions are opened READ ONLY precisely so they can never write, and
 * `withCompany` (the only other context available before a session exists) sets no
 * app.user_id, so the old predicate matched nothing and the INSERT was refused 42501.
 *
 * 'system' is the context 0006 created for exactly this shape of problem: work the
 * server performs on a company's behalf with no authenticated user in the picture. It
 * is unforgeable from a token, it is set only by `withCompany`, and it does not widen
 * tenancy. What it grants here is the ability to write and revoke sessions within one
 * company — which is what a login and a password reset are.
 *
 * The OWNER is still excluded from other people's sessions, which is the property this
 * policy exists for: "revoke all sessions" is a self-service control, not a way to read
 * whose devices a colleague uses.
 */
DROP POLICY self_only ON refresh_sessions;

CREATE POLICY self_only ON refresh_sessions
  AS RESTRICTIVE FOR ALL
  USING (
    COALESCE(user_id, delegate_id) = public.app_user_id()
    OR public.app_is_system()
  )
  WITH CHECK (
    COALESCE(user_id, delegate_id) = public.app_user_id()
    OR public.app_is_system()
  );

COMMIT;

-- 0022_developer_console.sql — what the developer console is allowed to see
--
-- Phase 10 of CLAUDE.md. The console is a cross-tenant surface, which makes it the one
-- place in this system where the isolation everything else is built on does not apply —
-- so what it may read is defined HERE, in grants and policies, rather than in the route
-- handlers that use them. A route can be rewritten carelessly; a missing GRANT cannot be
-- talked round.
--
-- THE PROMISE THIS FILE KEEPS: the console can see WHO the tenants are and HOW MUCH
-- activity they have, and it cannot see anybody's attendance, punches or pay. 0002
-- established that by granting `liveattendance_ro` almost nothing. This migration adds
-- the three things the console actually needs, each one shaped so it cannot become a
-- back door to the data 0002 withheld.
--
-- ---------------------------------------------------------------------------
-- WHY THE SPEC'S MATERIALISED VIEW IS NOT WHAT IS BUILT HERE
-- ---------------------------------------------------------------------------
--
-- CLAUDE.md Phase 10 specifies the activity graph as:
--
--     CREATE MATERIALIZED VIEW activity_daily AS SELECT ... FROM punches ...
--     -- REFRESH MATERIALIZED VIEW CONCURRENTLY activity_daily;  -- hourly cron
--
-- That cannot work as written, and the failure is silent — which is the worst kind. A
-- REFRESH executes as the matview's OWNER, and `punches` carries FORCE ROW LEVEL
-- SECURITY, which is precisely the setting that makes an owner subject to policies too.
-- Its only policy is `tenant_isolation`, so with no `app.company_id` set the refresh
-- reads zero rows and the view populates with nothing. The console would draw an empty
-- graph and nobody would be told why.
--
-- The fixes available were: grant the owner a blanket SELECT policy on `punches` (widens
-- the most sensitive table in the schema so a chart can be drawn), or run the refresh as
-- a superuser (worse). So this is a plain TABLE, filled by a job that iterates companies
-- and sets `app.company_id` per company — the exact pattern markAbsent and
-- payrollSnapshot already use for cross-tenant work, and the only one in this codebase
-- that reads tenant data without weakening a policy to do it.
--
-- The console then reads a table of pure COUNTS. There is no personal data in it to
-- leak: no user_id, no timestamp finer than a day, nothing about who did what.

BEGIN;

CREATE TABLE activity_daily (
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,

  /*
   * The company's OWN local day, resolved through companies.timezone by the job that
   * writes this. Not a UTC date: a company in another zone would have its evening
   * punches counted against the following day, and the graph would show activity on
   * days their office was shut.
   */
  day         date NOT NULL,

  check_ins   integer NOT NULL DEFAULT 0,
  check_outs  integer NOT NULL DEFAULT 0,

  /* When this row was last recomputed — so the console can say how stale the graph is
   * rather than presenting an hour-old chart as live. */
  computed_at timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (company_id, day)
);

COMMENT ON TABLE activity_daily IS
  'Per-company daily punch counts for the developer console. Aggregates only — no '
  'user_id, no times. Rebuilt by the activityRollup job; never written by a route.';

-- The console reads a window of recent days across every tenant, so the scan is by day
-- first. The primary key already covers the job''s per-company upsert.
CREATE INDEX activity_daily_by_day ON activity_daily (day DESC);

-- ---------------------------------------------------------------------------
-- Grants and RLS
-- ---------------------------------------------------------------------------
-- Stated, not the control — see 0017. The policies below are.
GRANT SELECT, INSERT, UPDATE, DELETE ON activity_daily TO liveattendance_app;

ALTER TABLE activity_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_daily FORCE  ROW LEVEL SECURITY;

/*
 * Under RLS despite holding no personal data, because the rollup job writes it under a
 * per-company context like everything else — and a table outside RLS is one a future
 * route could read across tenants without anybody noticing it had. `companies` is
 * outside RLS for a reason that does not apply here: nothing resolves a policy predicate
 * against this table.
 */
CREATE POLICY tenant_isolation ON activity_daily
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

-- ---------------------------------------------------------------------------
-- The three console grants
-- ---------------------------------------------------------------------------
--
-- `TO liveattendance_ro` IS THE WHOLE MECHANISM, and it is worth being explicit about
-- why it is safe. A policy's role list is matched against the SESSION's actual role,
-- which is not something a connection can assert about itself: changing `current_user`
-- needs SET ROLE, and SET ROLE needs membership. `liveattendance_app` is not a member of
-- `liveattendance_ro` and nothing grants it that, so the API can never reach these
-- policies however its own context is set. Contrast `app.role`, which IS just a session
-- variable — that is why 'system' can be trusted only because withCompany is the sole
-- place that sets it, and why cross-tenant visibility must not be keyed on it.

GRANT SELECT ON activity_daily TO liveattendance_ro;

CREATE POLICY console_reads ON activity_daily
  AS PERMISSIVE FOR SELECT
  TO liveattendance_ro
  USING (true);

/**
 * `users` — the tenant table needs an owner name, an owner email and a headcount.
 *
 * 0002 already restricts this to seven columns, so `password_hash`, `aadhaar_cipher`,
 * the address and the phone number are unreachable whatever this policy says. What was
 * missing is that the column grant alone yields NOTHING: `users` is under FORCE RLS and
 * its only policy compares against `app.company_id`, which a console connection never
 * sets — so the console saw zero rows and the tenant table would have listed every
 * company with a blank owner and a headcount of nought.
 */
CREATE POLICY console_reads ON users
  AS PERMISSIVE FOR SELECT
  TO liveattendance_ro
  USING (true);

/**
 * `audit_log` — who did what, across every tenant.
 *
 * 0002 withheld this table deliberately and said why: `before`/`after` carry salary
 * figures in JSONB for `compensation.set`, so a plain grant would hand the console the
 * pay data the rest of that file exists to deny. Its suggested fix was a view filtering
 * `entity <> 'compensation'`.
 *
 * A COLUMN GRANT PLUS A ROW POLICY IS THE SAME IDEA, ENFORCED TWICE AND WITH NO VIEW.
 * The view would also have had to solve the FORCE-RLS-versus-view-owner problem the
 * matview above ran into; this does not.
 *
 *   the row policy   hides compensation entries entirely
 *   the column grant makes `before` and `after` unreadable ON EVERY ROW
 *
 * The second is the one that survives a mistake. If a future action writes a salary
 * into `after` under some other entity name — a bulk import, a correction tool — the
 * row filter would not catch it and the column grant still does. `SELECT *` on this
 * table fails outright for the console role, which is the intended outcome: the console
 * must name its columns, and the two it must not have are not nameable.
 */
GRANT SELECT (id, company_id, actor_name, actor_role, action, entity, entity_id, ip, at)
  ON audit_log TO liveattendance_ro;

CREATE POLICY console_reads ON audit_log
  AS PERMISSIVE FOR SELECT
  TO liveattendance_ro
  USING (entity <> 'compensation');

COMMIT;

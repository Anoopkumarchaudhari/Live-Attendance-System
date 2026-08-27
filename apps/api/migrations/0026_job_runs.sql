-- 0026_job_runs.sql — a record of every scheduled job that ran
--
-- WHAT THIS IS FOR
--
-- Six jobs keep this product honest and NONE of them could be seen. markAbsent writes the
-- absences payroll counts; closeOpenShifts ends the shifts nobody ended; payrollSnapshot
-- freezes a month; purgePhotos keeps a DPDP promise. Every one of them failing looks
-- exactly like a quiet week — no error reaches a user, nothing 500s, and the only trace is
-- a line in journald on a box nobody opens.
--
-- The scheduler already catches a throwing job so one failure cannot stop the others. That
-- is correct and it is also what makes the failure silent: it is logged and swallowed. This
-- table is where it is written down instead.
--
-- WHY IT IS NOT UNDER ROW LEVEL SECURITY
--
-- Every tenant table in this schema is, and the reason is always the same: it holds rows
-- belonging to a company, and the policy is what stops one company reading another's. This
-- table holds no company's rows. It has no company_id because a job sweeps every tenant at
-- once — "markAbsent inserted 3 rows" is a fact about the DEPLOYMENT, not about anybody's
-- staff — so there is no predicate for a policy to express. `companies` is outside RLS for
-- the mirror-image reason (0001), so this is not a new exception in kind.
--
-- What bounds it is the grants below: the API writes, the console reads, and neither can
-- learn anything about a person from either.

BEGIN;

CREATE TABLE job_runs (
  id           bigserial PRIMARY KEY,
  /** 'markAbsent', 'closeOpenShifts', … — the scheduler's own key for the job. */
  job          text NOT NULL,
  started_at   timestamptz NOT NULL DEFAULT now(),
  /** NULL while a run is in flight, which is also how a run that never returned reads. */
  finished_at  timestamptz,
  ok           boolean,
  duration_ms  integer,
  /**
   * What it did, as the job's own numbers — {"companies": 4, "inserted": 3}.
   *
   * COUNTS ONLY, and that is a rule rather than a convention: this is the one table in the
   * schema with no tenant predicate on it, so nothing that could identify a company or a
   * person may be written here. A count of rows touched cannot; a company name could.
   */
  detail       jsonb,
  /**
   * The error MESSAGE, never the stack.
   *
   * Same reasoning as the webhook alerter: a stack trace names file paths and internals,
   * and this is read through a browser session rather than by somebody with shell access.
   * The stack stays in the journal, where it belongs and where it is already written.
   */
  error        text
);

/**
 * The console's only question: "how did each job last do?" — which is a scan backwards
 * per job. Ordered DESC in the index because nothing ever asks for the oldest run.
 */
CREATE INDEX job_runs_recent_idx ON job_runs (job, started_at DESC);

/** For the retention sweep below, which is the one query that goes the other way. */
CREATE INDEX job_runs_age_idx ON job_runs (started_at);

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
-- EXPLICIT, not inherited — the test harness migrates as its own superuser, so ALTER
-- DEFAULT PRIVILEGES does not reach this table (0012, 0015, 0016, 0025).
--
-- DELETE is granted to the app because the recorder prunes its own history: the quarter-
-- hourly sweep alone writes ~35,000 rows a year, and an operational log that grows without
-- bound is the same disk-filling problem `purgePhotos` exists to prevent.
GRANT SELECT, INSERT, UPDATE, DELETE ON job_runs TO liveattendance_app;
GRANT USAGE, SELECT ON SEQUENCE job_runs_id_seq TO liveattendance_app;

-- The console reads it and cannot write it. Row security is off on this table, so the
-- grant is the whole of the boundary — which is exactly why it is SELECT and nothing else.
GRANT SELECT ON job_runs TO liveattendance_ro;

COMMIT;

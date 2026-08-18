-- 0001_init.sql — schema
--
-- Transcribed from Technical Documentation §6, which is the authoritative DDL.
-- Migrations are append-only: never edit this file once it has run in production.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;    -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;      -- case-insensitive email
CREATE EXTENSION IF NOT EXISTS btree_gist;  -- the leave exclusion constraint

-- ---------------------------------------------------------------------------
-- Enums. These mirror packages/shared/src/enums.ts exactly. A divergence shows up
-- as a runtime 22P02 on INSERT rather than a type error, so change both together.
-- ---------------------------------------------------------------------------

CREATE TYPE company_status AS ENUM ('active', 'inactive', 'deleted');
CREATE TYPE user_role      AS ENUM ('owner', 'employee');
CREATE TYPE user_status    AS ENUM ('pending', 'approved', 'rejected', 'inactive');
CREATE TYPE day_status     AS ENUM ('present', 'half_day', 'absent', 'leave', 'weekend', 'holiday');
CREATE TYPE live_status    AS ENUM ('not_started', 'live', 'checked_out', 'leave');
CREATE TYPE punch_type     AS ENUM ('in', 'out');
CREATE TYPE leave_type     AS ENUM ('paid', 'unpaid', 'sick');
CREATE TYPE leave_status   AS ENUM ('pending', 'approved', 'rejected');
CREATE TYPE holiday_type   AS ENUM ('national', 'regional', 'company');
CREATE TYPE otp_purpose    AS ENUM ('signup', 'login', 'password_change', 'email_change');

-- ---------------------------------------------------------------------------
-- companies — the one tenant table deliberately NOT under RLS. It is what the
-- policy predicate resolves against, and the developer console reads across it.
-- Guarded at the route layer instead.
-- ---------------------------------------------------------------------------

CREATE TABLE companies (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_code      text NOT NULL UNIQUE,
  name              text NOT NULL,
  logo_key          text,
  address_line1     text,
  address_line2     text,
  address_city      text,
  address_state     text,
  address_pincode   text,
  address_country   text NOT NULL DEFAULT 'IN',
  gstin             text CHECK (gstin IS NULL OR gstin ~ '^[0-9A-Z]{15}$'),
  organization_size integer NOT NULL DEFAULT 5 CHECK (organization_size > 0),
  -- Every local-date derivation in the system reads this column. No policy, job or
  -- query may hardcode a zone.
  timezone          text NOT NULL DEFAULT 'Asia/Kolkata',
  status            company_status NOT NULL DEFAULT 'active',
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- users — owners and employees in one table. An owner is a user with role='owner',
-- which is why the owner appears in the roster and punches their own attendance.
-- ---------------------------------------------------------------------------

CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_code    text,                        -- 'GFD1001', NULL until approved
  role             user_role   NOT NULL DEFAULT 'employee',
  status           user_status NOT NULL DEFAULT 'pending',
  name             text   NOT NULL,
  email            citext NOT NULL,
  password_hash    text   NOT NULL,
  phone            text,
  photo_key        text,
  aadhaar_last4    char(4),
  aadhaar_cipher   bytea,                       -- AES-256-GCM
  address_state    text,
  address_district text,
  address_full     text,
  department       text,
  joining_date     date,
  email_verified   boolean NOT NULL DEFAULT false,
  failed_logins    integer NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  last_login_at    timestamptz,
  approved_at      timestamptz,
  approved_by      uuid REFERENCES users(id),
  rejection_reason text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, email),
  UNIQUE (company_id, employee_code)
);

-- An owner logs in with email alone (the form carries no company code), so owner
-- emails must be globally unique. Employee emails need only be unique within their
-- company, because the employee form does carry the code. Two partial unique indexes
-- express both rules in one table without an application-level check.
CREATE UNIQUE INDEX users_owner_email_unique
  ON users (email) WHERE role = 'owner';

CREATE UNIQUE INDEX users_one_owner_per_company
  ON users (company_id) WHERE role = 'owner';

-- ---------------------------------------------------------------------------
-- compensation — current salary AND salary history. Never UPDATE, never DELETE;
-- 0003_rls.sql revokes both from the app role. A change appends a row with a later
-- effective_from, which is what makes the payroll engine's segment splitting work.
-- ---------------------------------------------------------------------------

CREATE TABLE compensation (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Nullable on purpose. NULL means "not configured", which the UI renders as a
  -- Set button and an em dash. Zero is a legitimate salary and must never be
  -- confused with an unset one.
  monthly_salary numeric(12,2) CHECK (monthly_salary >= 0),
  pf_percent     numeric(5,2)  NOT NULL DEFAULT 0
                   CHECK (pf_percent >= 0 AND pf_percent <= 100),
  allowance      numeric(12,2) NOT NULL DEFAULT 0 CHECK (allowance >= 0),
  custom_fields  jsonb NOT NULL DEFAULT '[]'::jsonb,
                   -- [{ "label":"Travel", "amount":800, "taxable":false }]
  effective_from date NOT NULL,
  note           text,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, effective_from)
);

-- ---------------------------------------------------------------------------
-- attendance — one row per user per calendar day, in the company's local zone.
-- ---------------------------------------------------------------------------

CREATE TABLE attendance (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_date       date NOT NULL,
  first_in        timestamptz,
  last_out        timestamptz,
  worked_minutes  integer NOT NULL DEFAULT 0 CHECK (worked_minutes >= 0),
  day_status      day_status  NOT NULL,
  live_status     live_status NOT NULL DEFAULT 'not_started',
  is_late         boolean NOT NULL DEFAULT false,
  late_by_minutes integer NOT NULL DEFAULT 0,
  -- The rules that applied on that date. If the owner moves the half-day cutoff in
  -- August, July's rows must not silently re-derive to different statuses.
  rules_snapshot  jsonb NOT NULL,
  edited_by       uuid REFERENCES users(id),
  edited_at       timestamptz,
  edit_field      text,
  edit_old_value  text,
  edit_new_value  text,
  edit_reason     text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, user_id, work_date),
  CHECK (last_out IS NULL OR first_in IS NULL OR last_out >= first_in)
);

-- ---------------------------------------------------------------------------
-- punches — their own rows, not a JSON array on attendance. Multiple in/out pairs
-- per day become natural, the geofence audit is queryable, and the retention purge
-- is a plain UPDATE ... WHERE photo_expires_at < now().
-- ---------------------------------------------------------------------------

CREATE TABLE punches (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  attendance_id    uuid NOT NULL REFERENCES attendance(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  punch_type       punch_type  NOT NULL,
  punched_at       timestamptz NOT NULL,
  lat              numeric(9,6),
  lng              numeric(9,6),
  accuracy_m       numeric(7,2),
  distance_m       numeric(9,2),
  flagged          boolean NOT NULL DEFAULT false,  -- outside the fence, allowed
  -- MUST be tenant-prefixed so a guessed key cannot cross companies:
  --   punches/{company_id}/{yyyy-mm-dd}/{punch_id}.jpg
  -- The server generates it; a client-supplied path is never accepted.
  photo_key        text,
  photo_expires_at timestamptz,
  device_hash      text,
  source           text NOT NULL DEFAULT 'web',
  -- Idempotency. An offline replay of the same event must not double-punch.
  client_event_id  uuid NOT NULL UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- leave_requests
-- ---------------------------------------------------------------------------

CREATE TABLE leave_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_date     date NOT NULL,
  to_date       date NOT NULL,
  leave_type    leave_type   NOT NULL DEFAULT 'unpaid',
  status        leave_status NOT NULL DEFAULT 'pending',
  reason        text,
  decided_by    uuid REFERENCES users(id),
  decided_at    timestamptz,
  decision_note text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (to_date >= from_date)
);

-- v1 checked this in application code, where a concurrent double-approval could
-- defeat it. Here the database will not allow it under any concurrency.
ALTER TABLE leave_requests ADD CONSTRAINT no_overlapping_leave
  EXCLUDE USING gist (
    user_id WITH =,
    daterange(from_date, to_date, '[]') WITH &&
  ) WHERE (status = 'approved');

-- ---------------------------------------------------------------------------
-- attendance_rules — one row per company, keyed by company_id.
-- ---------------------------------------------------------------------------

CREATE TABLE attendance_rules (
  company_id           uuid PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  week_off_days        smallint[] NOT NULL DEFAULT '{0}',   -- 0=Sun … 6=Sat
  workday_start        time NOT NULL DEFAULT '09:00',
  half_day_after       time NOT NULL DEFAULT '09:15',
  absent_after         time NOT NULL DEFAULT '13:00',
  min_full_day_minutes integer NOT NULL DEFAULT 464,
  min_half_day_minutes integer NOT NULL DEFAULT 240,
  geofence_label       text,
  geofence_lat         numeric(9,6),
  geofence_lng         numeric(9,6),
  -- 50 m, raised from v1's 10 m. Phone GPS lands within 5–20 m, so a 10 m fence is
  -- the same order as its own measurement error.
  geofence_radius_m    integer NOT NULL DEFAULT 50
                         CHECK (geofence_radius_m BETWEEN 10 AND 5000),
  geofence_strict      boolean NOT NULL DEFAULT false,
  -- emp_id_next is allocated with UPDATE ... RETURNING, which takes a row lock and
  -- serialises concurrent approvals into distinct codes.
  emp_id_prefix        text NOT NULL DEFAULT 'EMP'
                         CHECK (emp_id_prefix ~ '^[A-Z]{2,5}$'),
  emp_id_start         integer NOT NULL DEFAULT 1000,
  emp_id_next          integer NOT NULL DEFAULT 1000,
  default_pf_percent   numeric(5,2)  NOT NULL DEFAULT 0,
  default_allowance    numeric(12,2) NOT NULL DEFAULT 0,
  paid_leave_per_month numeric(4,1)  NOT NULL DEFAULT 0,
  auto_absent_hour     smallint NOT NULL DEFAULT 23,
  updated_by           uuid REFERENCES users(id),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE holidays (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  holiday_date date NOT NULL,
  name         text NOT NULL,
  holiday_type holiday_type NOT NULL DEFAULT 'company',
  is_paid      boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, holiday_date)
);

-- ---------------------------------------------------------------------------
-- payroll_snapshots — frozen on the 1st for the previous month. Reports read these
-- rather than recomputing, so a late edit to old attendance cannot silently change
-- a figure somebody has already been paid.
-- ---------------------------------------------------------------------------

CREATE TABLE payroll_snapshots (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period            char(7) NOT NULL,              -- '2026-07'
  month_days        integer NOT NULL,
  present_days      numeric(5,1) NOT NULL,
  half_days         numeric(5,1) NOT NULL,
  absent_days       numeric(5,1) NOT NULL,
  leave_days        numeric(5,1) NOT NULL,
  paid_leave_days   numeric(5,1) NOT NULL,
  full_days         numeric(5,1) NOT NULL,
  gross_earned      numeric(12,2) NOT NULL,
  allowance         numeric(12,2) NOT NULL,
  custom_additions  numeric(12,2) NOT NULL DEFAULT 0,
  pf_amount         numeric(12,2) NOT NULL,
  payable           numeric(12,2) NOT NULL,
  warning_flags     text[] NOT NULL DEFAULT '{}',
  -- Records which set of open decisions produced this figure: PF on gross earned,
  -- allowance not prorated. Changing either bumps the version rather than silently
  -- restating history.
  formula_version   integer NOT NULL DEFAULT 1,
  breakdown         jsonb NOT NULL,                -- every intermediate term
  frozen_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, period)
);

-- ---------------------------------------------------------------------------
-- audit_log — append-only. 0002 revokes UPDATE and DELETE from the app role, which
-- is what makes "keep the record of all previous changes" trustworthy rather than
-- merely intended: the application cannot rewrite history even with a bug.
-- ---------------------------------------------------------------------------

CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  actor_id   uuid REFERENCES users(id),
  actor_name text,
  actor_role user_role,
  action     text NOT NULL,          -- 'employee.approve', 'rules.update', …
  entity     text NOT NULL,
  entity_id  uuid,
  before     jsonb,
  after      jsonb,
  ip         inet,
  user_agent text,
  at         timestamptz NOT NULL DEFAULT now()
);

-- Not tenant-scoped: an OTP challenge exists before any company does, and the
-- signup flow has no app.company_id to set. Guarded by rate limiting instead.
CREATE TABLE otp_challenges (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email        citext NOT NULL,
  purpose      otp_purpose NOT NULL,
  code_hash    text NOT NULL,          -- sha256(code + OTP_PEPPER), never plaintext
  attempts     smallint NOT NULL DEFAULT 0,
  max_attempts smallint NOT NULL DEFAULT 5,
  expires_at   timestamptz NOT NULL,
  consumed_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX otp_challenges_lookup ON otp_challenges (email, purpose, created_at DESC);

-- ---------------------------------------------------------------------------
-- refresh_sessions
--
-- NOT in the technical documentation's DDL, but required by it: the refresh token
-- carries a jti described as "stored so it can be revoked on logout or password
-- change", and §8.2 promises an active-sessions list with a revoke-all control.
-- Neither is implementable without somewhere to put the jti.
-- ---------------------------------------------------------------------------

CREATE TABLE refresh_sessions (
  jti         uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  issued_at   timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  -- Shown in the active-sessions list so a user can recognise their own devices.
  user_agent  text,
  ip          inet,
  last_seen_at timestamptz
);

CREATE INDEX refresh_sessions_user ON refresh_sessions (company_id, user_id, issued_at DESC);
CREATE INDEX refresh_sessions_expiry ON refresh_sessions (expires_at) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- Indexes (Technical Documentation §6.6).
--
-- Every index on a tenant table leads with company_id. RLS adds that predicate to
-- every query, so an index that omits it will not be used.
-- ---------------------------------------------------------------------------

CREATE INDEX attendance_company_date      ON attendance (company_id, work_date);
CREATE INDEX attendance_user_date         ON attendance (company_id, user_id, work_date DESC);
CREATE INDEX attendance_company_date_stat ON attendance (company_id, work_date, day_status);

CREATE INDEX punches_attendance           ON punches (company_id, attendance_id, punched_at);
CREATE INDEX punches_photo_expiry         ON punches (photo_expires_at) WHERE photo_key IS NOT NULL;

CREATE INDEX users_roster                 ON users (company_id, status, department);
CREATE INDEX compensation_effective       ON compensation (company_id, user_id, effective_from DESC);
CREATE INDEX compensation_custom_fields   ON compensation USING gin (custom_fields);
CREATE INDEX leave_requests_queue         ON leave_requests (company_id, status, from_date);
CREATE INDEX audit_log_recent             ON audit_log (company_id, at DESC);
CREATE INDEX holidays_lookup              ON holidays (company_id, holiday_date);
CREATE INDEX payroll_snapshots_period     ON payroll_snapshots (company_id, period);

COMMIT;

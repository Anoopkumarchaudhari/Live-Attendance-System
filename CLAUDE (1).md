# CLAUDE.md — LiveAttendance Build Specification

> **Version 2.1 — PostgreSQL edition.** Supersedes the MongoDB / bring-your-own-database spec.
> Includes the concurrency corrections of §12 (presigned uploads, per-user rate limiting,
> per-company drain batching, separate sync process).
>
> **How to use this file.** Drop it at the repo root and run `claude` in that directory.
> Build **one phase at a time**, in order. Do not start a phase until the previous
> phase's Definition of Done is met. After each phase run `pnpm typecheck && pnpm test`
> and stop if anything is red.

---

## 0. Project Summary

**LiveAttendance** is a production-grade, multi-tenant, geo-verified attendance and
payroll platform.

- Employees punch in/out from a phone. Each punch captures **time + GPS + selfie**.
- A punch is accepted only inside a **geofence** the owner drew on a map.
- Attendance feeds a **payroll engine** that computes payable salary.
- All companies share **one PostgreSQL database**, isolated by **Row-Level Security**.
- A **SQLite outbox** absorbs writes when the network is down and drains them later.

### Non-negotiable invariants

If any of these break, the product is wrong rather than merely buggy. Re-read before every phase.

1. **RLS is the isolation boundary.** Every tenant-scoped table has `ENABLE` + `FORCE ROW LEVEL SECURITY`. The app connects as a role that is neither the table owner nor a superuser and does not have `BYPASSRLS`.
2. **Tenant context comes only from a verified JWT.** Never from a header, query param, or unverified token. Set with `SET LOCAL` inside an explicit transaction — never plain `SET`.
3. **A punch is durable before the HTTP response returns.** SQLite insert first, Postgres write second, always.
4. **Historic attendance is immutable with respect to rule changes.** Every attendance row embeds `rules_snapshot`.
5. **Compensation is append-only.** A salary change inserts a new effective-dated row. It never updates the old one.
6. **`audit_log` has UPDATE and DELETE revoked from the app role.** History cannot be rewritten, even by a bug.
7. **Money is `NUMERIC(12,2)` in the database and `decimal.js` in the engine.** Never IEEE floats.
8. **Secrets are never logged, never returned in full, never in a client bundle.**
9. **Photo bytes never traverse the API server.** Clients upload directly to R2 with a presigned URL and send only the key. See §12.1.
10. **Nothing per-company is ever cached in a module-level singleton.** Always an LRU keyed by `company_id`. A singleton rules cache judges one company's staff by another company's rules, silently. See §12.5.
11. **No hot counter on the punch write path, ever.** `activity_daily` is a materialised view, not a running total. See §12.4.

---

## 1. Tech Stack (do not substitute without asking)

| Layer | Choice |
|---|---|
| Monorepo | pnpm workspaces + Turborepo |
| Web | Next.js 15 App Router, TypeScript strict, React 19 |
| Styling | Tailwind CSS + shadcn/ui |
| Data fetching | TanStack Query v5 |
| Charts | Recharts |
| Dates | date-fns + date-fns-tz |
| Maps | Google Maps JS API (`@vis.gl/react-google-maps`) |
| API | Node 20 + Fastify 4 + TypeScript |
| Validation | Zod (shared package, used by BOTH client and server) |
| Database | PostgreSQL 16 |
| Query layer | **Kysely** + `pg` — typed SQL, not an ORM |
| Migrations | node-pg-migrate, plain SQL files, checked in |
| Money | decimal.js |
| Offline | better-sqlite3 |
| Cron | node-cron |
| Mail | Nodemailer |
| Storage | Cloudflare R2 via `@aws-sdk/client-s3` |
| Auth | jsonwebtoken + argon2 |
| Test | Vitest, **Testcontainers** (real Postgres), Playwright |

**Why Kysely and not Prisma/TypeORM.** RLS works best when you can see the exact statement
being sent. A heavyweight ORM obscures that, and its connection handling fights the
`SET LOCAL` pattern. Kysely gives compile-time column checking without hiding the SQL.

---

## 2. Repository Layout

```
liveattendance/
├─ apps/
│  ├─ web/                       # Next.js
│  │  ├─ app/
│  │  │  ├─ (marketing)/         # page.tsx, terms/, privacy/
│  │  │  ├─ (auth)/              # choose-role/, choose-mode/,
│  │  │  │                       # owner/signup/, owner/login/,
│  │  │  │                       # employee/signup/, employee/login/
│  │  │  ├─ owner/               # layout + profile/ dashboard/ employees/
│  │  │  │                       # attendance/ live/ rules/
│  │  │  ├─ employee/            # layout + pending/ profile/ dashboard/
│  │  │  │                       # attendance/ live/ rules/
│  │  │  └─ ctrl/[secret]/       # developer console
│  │  ├─ components/{ui,charts,calendar,attendance,layout}
│  │  └─ lib/
│  └─ api/
│     ├─ migrations/             # 0001_init.sql, 0002_rls.sql, …
│     └─ src/
│        ├─ server.ts
│        ├─ plugins/{auth,tenantContext,rateLimit,errorHandler}.ts
│        ├─ routes/{auth,onboarding,company,employee,attendance,
│        │          leave,rules,payroll,dashboard,platform}.routes.ts
│        ├─ db/{pool,types,assertRls}.ts
│        ├─ db/queries/          # one file per domain
│        ├─ services/{otp,mail,geo,payroll,attendance,
│        │            idgen,storage,crypto,audit}.service.ts
│        ├─ offline/{sqlite,writeRouter,syncWorker}.ts
│        └─ jobs/{markAbsent,payrollSnapshot,purgePhotos,
│                 cleanOtp,refreshActivity}.job.ts
├─ packages/shared/              # Zod schemas + shared TS types
├─ packages/config/              # eslint / tsconfig / tailwind presets
├─ deploy/{Caddyfile,pgbackrest.conf,postgresql.conf,systemd/}
├─ .env.example
└─ docker-compose.yml            # local dev: postgres 16 + minio
```

---

## 3. Environment Variables

Generate `.env.example` with **exactly** these keys. Browser-visible values need `NEXT_PUBLIC_`.
Validate the whole env with Zod at boot in both apps; fail fast and name the missing keys.

```bash
# BRAND
NEXT_PUBLIC_APP_NAME="LiveAttendance"
NEXT_PUBLIC_APP_LOGO_URL="/logo.svg"
NEXT_PUBLIC_APP_TAGLINE="Live attendance, honestly recorded."
NEXT_PUBLIC_FOUNDER_NAME="Your Name"

# FOOTER · SOCIAL  (blank string = link is NOT rendered)
NEXT_PUBLIC_SOCIAL_LINKEDIN=""
NEXT_PUBLIC_SOCIAL_TWITTER=""
NEXT_PUBLIC_SOCIAL_INSTAGRAM=""
NEXT_PUBLIC_SOCIAL_FACEBOOK=""

# FOOTER · CONTACT & ADDRESS
NEXT_PUBLIC_CONTACT_EMAIL="support@example.com"
NEXT_PUBLIC_CONTACT_PHONE="+91 98XXXXXXXX"
NEXT_PUBLIC_ADDRESS_LINE1=""
NEXT_PUBLIC_ADDRESS_LINE2=""
NEXT_PUBLIC_ADDRESS_CITY=""
NEXT_PUBLIC_ADDRESS_STATE=""
NEXT_PUBLIC_ADDRESS_PINCODE=""
NEXT_PUBLIC_ADDRESS_COUNTRY="India"

# LEGAL
NEXT_PUBLIC_LEGAL_ENTITY=""
NEXT_PUBLIC_LEGAL_JURISDICTION="New Delhi, India"
NEXT_PUBLIC_LEGAL_GOVERNING_LAW="the laws of India"
NEXT_PUBLIC_TERMS_EFFECTIVE_DATE="2026-07-27"

# DATABASE
DATABASE_URL="postgres://liveattendance_app:PASS@localhost:5432/liveattendance"
MIGRATION_DATABASE_URL="postgres://liveattendance_owner:PASS@localhost:5432/liveattendance"
PG_POOL_MAX="20"
PG_STATEMENT_TIMEOUT_MS="10000"
SQLITE_PATH="/var/lib/liveattendance/outbox.db"

# CRYPTO
JWT_SECRET=""             # 64+ random chars
OTP_PEPPER=""             # 32+ random chars
FIELD_ENCRYPTION_KEY=""   # 64 hex chars — Aadhaar column only

# MAIL (this is the "developer email" that sends OTPs)
SMTP_HOST=""
SMTP_PORT="587"
SMTP_SECURE="false"
SMTP_USER=""
SMTP_PASSWORD=""
SMTP_FROM="LiveAttendance <no-reply@example.com>"

# DEVELOPER CONSOLE (hidden URL)
DEV_CONSOLE_PATH="9f3a7c21e4b8d5a6"
DEV_CONSOLE_USERNAME="root"
DEV_CONSOLE_PASSWORD_HASH=""
DEV_CONSOLE_TOTP_SECRET=""
DEV_CONSOLE_IP_ALLOWLIST=""
DEV_CONSOLE_DATABASE_URL="postgres://liveattendance_ro:PASS@localhost:5432/liveattendance"

# MAPS
NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=""

# STORAGE
S3_ENDPOINT=""
S3_BUCKET="liveattendance-photos"
S3_ACCESS_KEY_ID=""
S3_SECRET_ACCESS_KEY=""
S3_REGION="auto"
PHOTO_RETENTION_DAYS="90"
PHOTO_MAX_DIMENSION="400"
PHOTO_JPEG_QUALITY="72"

# DEFAULTS FOR A NEW COMPANY
DEFAULT_ORG_SIZE="5"
DEFAULT_HALF_DAY_AFTER="09:15"
DEFAULT_ABSENT_AFTER="13:00"
DEFAULT_GEOFENCE_RADIUS_M="50"
DEFAULT_GEOFENCE_STRICT="false"
DEFAULT_WEEK_OFF_DAYS="0"     # 0=Sun … 6=Sat
DEFAULT_PF_PERCENT="0"
DEFAULT_ALLOWANCE="0"
DEFAULT_PAID_LEAVE_PER_MONTH="0"
DEFAULT_EMPLOYEE_ID_PREFIX="EMP"
DEFAULT_EMPLOYEE_ID_START="1000"
DEFAULT_TIMEZONE="Asia/Kolkata"

# RUNTIME
NODE_ENV="development"
API_PORT="4000"
NEXT_PUBLIC_API_URL="http://localhost:4000/api"
WEB_ORIGIN="http://localhost:3000"
SYNC_INTERVAL_SECONDS="30"
```

---

## 4. Design Tokens

Put these in `tailwind.config.ts` as named colours. Never hardcode a hex in a component.

```ts
colors: {
  status: {
    present: '#16A34A', absent: '#EA8C00', leave: '#DC2626',
    halfday: '#EAB308', weekoff: '#94A3B8', holiday: '#8B5CF6',
  },
  action:  { checkin: '#1E3A8A', checkout: '#7F1D1D', leave: '#DC2626' },
  chart:   { salary: '#2563EB', pf: '#C026D3', allowance: '#7C3AED' },
  brand:   { primary: '#1F6FEB' },
}
```

**Accessibility rule:** every status colour must be paired with a letter or icon.
The calendar leans on red/green, which ~8% of men cannot distinguish.

---

# BUILD PHASES

---

## Phase 1 — Scaffold & Shared Contracts

**Goal:** a monorepo that builds, with every Zod schema and TS type defined up front.

### Tasks
1. `pnpm init`, workspaces for `apps/*` and `packages/*`, Turborepo pipeline.
2. `packages/config`: shared `tsconfig.base.json` (strict, `noUncheckedIndexedAccess`), ESLint flat config, Prettier, Tailwind preset with §4 tokens.
3. `packages/shared`:
   - `src/schemas/` — Zod schemas for every request and response body.
   - `src/types/` — types inferred with `z.infer`.
   - `src/enums.ts` — mirror the Postgres enums exactly (`DayStatus`, `LiveStatus`, `UserStatus`, `UserRole`, `LeaveType`, `LeaveStatus`, `OtpPurpose`, `CompanyStatus`, `PunchType`, `HolidayType`).
   - `src/constants.ts` — Indian states/districts JSON, national holidays for current + next year.
4. `apps/web`: Next.js 15, App Router, Tailwind, shadcn/ui init.
5. `apps/api`: Fastify, TypeScript, `tsx watch`, `GET /api/health`.
6. `.env.example` exactly as §3. Zod env validation in both apps.
7. `docker-compose.yml` with `postgres:16` and `minio` for local dev.

### Definition of Done
- `pnpm dev` starts web on 3000 and api on 4000.
- `pnpm typecheck` clean.
- `GET /api/health` returns `{ ok: true }`.
- Booting with a missing env key exits 1 and names the key.
- `docker compose up` gives a working Postgres on 5432.

---

## Phase 2 — Schema & Row-Level Security

**This is the security-critical phase. Do not rush it, and do not start Phase 3 until the
isolation test passes.**

### 2.1 Migration `0001_init.sql`

Create extensions (`pgcrypto`, `citext`, `btree_gist`), all enums, and all tables exactly
as specified in the technical documentation §6. Key points the agent must not simplify away:

- `users` holds **both** owners and employees. `role = 'owner'` marks the owner.
- Two partial unique indexes on `users`:
  ```sql
  CREATE UNIQUE INDEX users_owner_email_unique
    ON users (email) WHERE role = 'owner';
  CREATE UNIQUE INDEX users_one_owner_per_company
    ON users (company_id) WHERE role = 'owner';
  ```
  Owner e-mails must be globally unique (owner login carries no company code);
  employee e-mails need only be unique per company.
- `compensation` is **both** current salary and history. Never `UPDATE` it.
  `monthly_salary` is **nullable** — NULL means "not configured", which is different from 0.
- `attendance` has `UNIQUE (company_id, user_id, work_date)` and a `rules_snapshot jsonb NOT NULL`.
- `punches` is its own table (not a JSON array), with `client_event_id uuid NOT NULL UNIQUE`.
- `leave_requests` gets an exclusion constraint so approved leave cannot overlap:
  ```sql
  ALTER TABLE leave_requests ADD CONSTRAINT no_overlapping_leave
    EXCLUDE USING gist (
      user_id WITH =,
      daterange(from_date, to_date, '[]') WITH &&
    ) WHERE (status = 'approved');
  ```
- `attendance_rules` is keyed by `company_id` (one row per company) and holds
  `emp_id_prefix`, `emp_id_start`, `emp_id_next` for atomic code allocation.
- Every index on a tenant table **leads with `company_id`** — RLS adds that predicate to
  every query, so an index that omits it will not be used.

### 2.2 Migration `0002_roles.sql`

```sql
CREATE ROLE liveattendance_owner LOGIN PASSWORD '…';  -- migrations only
CREATE ROLE liveattendance_app   LOGIN PASSWORD '…';  -- the API
CREATE ROLE liveattendance_ro    LOGIN PASSWORD '…';  -- dev console

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public
  TO liveattendance_app;
REVOKE UPDATE, DELETE ON audit_log FROM liveattendance_app;
GRANT SELECT ON companies TO liveattendance_ro;
-- liveattendance_ro gets NO grant on attendance, punches, compensation
```

### 2.3 Migration `0003_rls.sql`

For each of `users`, `compensation`, `attendance`, `punches`, `leave_requests`,
`attendance_rules`, `holidays`, `payroll_snapshots`, `audit_log`:

```sql
ALTER TABLE <t> ENABLE ROW LEVEL SECURITY;
ALTER TABLE <t> FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON <t>
  USING      (company_id = current_setting('app.company_id', true)::uuid)
  WITH CHECK (company_id = current_setting('app.company_id', true)::uuid);
```

`companies` is deliberately **not** under RLS — it is what the predicate resolves against
and the developer console reads across it. Guard it at the route layer.

Then add the second-layer policy on `attendance`, `punches`, `compensation` and
`payroll_snapshots` so employees see only themselves:

```sql
CREATE POLICY self_or_owner ON attendance FOR SELECT USING (
  company_id = current_setting('app.company_id', true)::uuid
  AND (current_setting('app.role', true) = 'owner'
       OR user_id = current_setting('app.user_id', true)::uuid)
);
```

And restrict attendance edits to the current day:

```sql
CREATE POLICY edit_today_only ON attendance FOR UPDATE USING (
  work_date = current_setting('app.today', true)::date   -- NOT a hardcoded tz
  AND current_setting('app.role', true) = 'owner'
);
```

### 2.4 `db/assertRls.ts` — boot guard

Run at server start; **exit 1** if any check fails:
- The connected role is not a superuser and does not have `rolbypassrls`.
- The connected role is not the owner of any tenant table.
- Every tenant table has `relrowsecurity = true` AND `relforcerowsecurity = true`.
- Every tenant table has at least one policy.

### 2.5 `plugins/tenantContext.plugin.ts`

```ts
fastify.decorate('withTenant', async (req, fn) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // ONE round trip, not four. set_config(_, _, true) === SET LOCAL.
    await client.query(
      `SELECT set_config('app.company_id', $1, true),
              set_config('app.user_id',    $2, true),
              set_config('app.role',       $3, true),
              set_config('app.today',      $4, true),
              set_config('statement_timeout', '10s', true)`,
      [req.user.companyId, req.user.sub, req.user.role,
       localDateFor(req.company.timezone)]);   // NEVER hardcode a timezone
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) { await client.query('ROLLBACK'); throw e; }
  finally { client.release(); }
});
```

The `true` third argument makes each setting transaction-local — the function form of
`SET LOCAL`. The value must die at COMMIT so a pooled connection cannot carry one tenant's
context into the next tenant's request. **This is the most dangerous bug class in the
design and that argument is the whole defence.**

`app.today` carries the company's **local** date from `companies.timezone`. It exists so
no policy hardcodes a time zone — a company outside IST must not be judged against an
Indian calendar day.

### Definition of Done — the isolation test

Write this before anything else in Phase 3:

```
Given two companies A and B, each with users, attendance, punches, compensation:
  SET app.company_id = A
  → SELECT count(*) FROM users        returns only A's count
  → SELECT count(*) FROM attendance   returns only A's count   (bare, no WHERE)
  → SELECT count(*) FROM punches      returns only A's count
  → INSERT with company_id = B        is REJECTED
  SET app.role = 'employee', app.user_id = <A's employee 1>
  → SELECT * FROM attendance          returns only that employee's rows
  → SELECT * FROM compensation        returns only that employee's row
  No context set at all
  → every tenant table returns ZERO rows
```

Also: `assertRls` exits 1 when pointed at a superuser connection.

---

## Phase 3 — Auth, OTP, Onboarding

### 3.1 Tokens
| Token | Payload | TTL | Transport |
|---|---|---|---|
| access | `{ sub, role, companyId, employeeCode, typ:'access' }` | 15 min | `Authorization: Bearer` |
| refresh | `{ sub, companyId, jti, typ:'refresh' }` | 7 days | httpOnly + Secure + SameSite=Strict cookie |
| onboarding | `{ email, step, typ:'onboarding' }` | 30 min | body |

One `JWT_SECRET` for all of them. (v1 used a per-tenant secret; unnecessary now, because
the `companyId` claim is only trusted post-verification and RLS derives from it.)

### 3.2 OTP service
- 6 digits, stored as `sha256(code + OTP_PEPPER)`. **Never store or log the plaintext.**
- 10-min expiry, max 5 attempts, 3 issuances per email per 15 min, 60 s resend cooldown (server-side too).
- Purposes: `signup`, `login`, `password_change`, `email_change`.
- Nightly `cleanOtp` job deletes consumed/expired rows (no TTL index in Postgres).

### 3.3 Owner signup — **4 steps** (v1's database step is gone)

| Step | Route | Behaviour |
|---|---|---|
| 1 Details | `POST /onboarding/owner/details` | company name, address, owner name, owner email, password+confirm, GSTIN (optional, 15-char), org size (default 5). Returns onboarding token. |
| 2 OTP | `POST /auth/otp/request` → `/verify` | Six single-char inputs with paste support, 10-min countdown, resend at 60 s. 5 failures kills the challenge. |
| 3 Review | `PATCH /onboarding/owner/details` | Read-only summary + **Edit** → pre-filled form → *Save & Next*. **Changing the email invalidates verification → back to step 2.** |
| 4 Complete | `POST /onboarding/owner/complete` | The §3.4 transaction. Shows the company code large, with copy button and QR. |

### 3.4 Provisioning is ONE transaction

```sql
BEGIN;
  INSERT INTO companies (…) RETURNING id;
  INSERT INTO attendance_rules (company_id, …)   -- seeded from DEFAULT_* env
  INSERT INTO users (company_id, role, status, employee_code, …)
     VALUES (…, 'owner', 'approved', prefix || start, …);
  UPDATE attendance_rules SET emp_id_next = emp_id_start + 1 WHERE company_id = …;
  INSERT INTO holidays (…) SELECT … FROM seed;
  INSERT INTO audit_log (…) VALUES (…, 'company.create', …);
COMMIT;
```

Postgres rolls back DDL and DML together, so a failure leaves nothing behind. **No manual
teardown path is needed** — delete any v1 code that did this.

Owner gets the base code: prefix `GFD` + start `1000` → owner is `GFD1000`, first hire `GFD1001`.

### 3.5 Employee signup — 4 steps
1. **Personal details** — name, email, password+confirm, Aadhaar (optional), address as **State select → District select (populated from state) → free-text full address**. Ship states/districts as a static JSON asset; no external API.
2. **Review & edit** — same pattern.
3. **Join** — company email + company code → resolves company → inserts user `status='pending'` → emails owner.
4. **Pending page** — status badge, company name, request date. **Nothing else reachable, enforced server-side.**

### 3.6 Login
- Owner: email + password + OTP. Email resolves one row via the partial unique index.
- Employee: email + password + **company code**.
- argon2id, 64 MB memory, t=3. Lockout after 5 failures via `locked_until`, exponential unlock.
- **Anti-enumeration:** identical message and timing for unknown email and wrong password — compare against a dummy hash when no user is found.

### Definition of Done
- Both wizards complete end to end against Testcontainers Postgres.
- A forced failure mid-provisioning leaves zero rows in `companies`.
- A token for company A returns no data on company B's routes.
- Wrong OTP five times forces a resend.

---

## Phase 4 — Offline Sync Engine

### 4.1 SQLite schema
```sql
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  role       TEXT NOT NULL,
  statement  TEXT NOT NULL,           -- parameterised SQL
  params     TEXT NOT NULL,           -- JSON array
  client_event_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_attempt_at INTEGER,
  created_at INTEGER NOT NULL,
  synced_at INTEGER
);
CREATE INDEX idx_outbox_pending ON outbox(status, next_attempt_at);

CREATE TABLE attendance_mirror (
  company_id TEXT, user_id TEXT, work_date TEXT,
  row_json TEXT NOT NULL, updated_at INTEGER,
  PRIMARY KEY (company_id, user_id, work_date)
);

CREATE TABLE sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_success_at INTEGER, consecutive_failures INTEGER, last_error TEXT
);
```

Set on every SQLite connection, in both processes:
```sql
PRAGMA journal_mode = WAL;      -- readers do not block the writer
PRAGMA synchronous  = NORMAL;   -- still crash-safe under WAL
PRAGMA busy_timeout = 5000;
```

The outbox stores `company_id`, `user_id` and `role` because the sync worker **must replay
inside the same RLS context**. Replaying without it affects zero rows and silently loses the punch.

> ⚠️ **The sync worker is a SEPARATE PROCESS, not a `node-cron` job inside the API.**
> `better-sqlite3` is synchronous — right for a durable insert on the request path, fatal
> for a batch drain. A 200-row batch blocks the Node event loop for its full duration and
> drops requests every 30 seconds, hardest during the 09:00 spike. Separate process, own
> SQLite handle, WAL on, batch ≤ 50 with a short pause between batches.

### 4.2 Write router
```
enqueue(ctx, statement, params, clientEventId):
  1. INSERT into outbox status='pending'  (synchronous, cannot fail on healthy disk)
  2. upsert attendance_mirror so reads in this process see it immediately
  3. RETURN to caller  ← the punch is now durable
  4. fire-and-forget flush:  success → 'synced' ; failure → leave 'pending'
```

### 4.3 Drain worker — batch by company, not by row

One transaction per row means 2,000 transactions for 2,000 queued punches. Group by
company and it is 20.

```ts
const rows = db.prepare(
  `SELECT * FROM outbox WHERE status='pending'
     AND next_attempt_at <= ? ORDER BY id ASC LIMIT 500`).all(Date.now());

// Round-robin, NOT strict id order. Without the shuffle, a company with
// 1,500 pending punches drains fully before one with 12 gets a single row.
for (const [companyId, batch] of shuffle(groupBy(rows, r => r.company_id))) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.company_id', $1, true)`, [companyId]);  // ONCE
    for (const r of batch) await client.query(r.statement, JSON.parse(r.params));
    await client.query('COMMIT');
    markSynced(batch);
  } catch (e) {
    await client.query('ROLLBACK');
    if (isTransient(e)) backoff(batch);      // min(2^n * 1000, 300000)
    else await drainOneByOne(batch);         // isolate the offending row
  } finally { client.release(); }
}
```

`drainOneByOne` runs one transaction per row: `23505` → `'synced'` (idempotency working),
constraint violation → `'failed'` + alert, connection error → backoff. **Never retry a
constraint violation** — it fails identically forever.

The per-row fallback is not optional: a batch is all-or-nothing, so without it one
malformed row permanently blocks that company's entire backlog.

**Only `app.company_id` is needed for the replay.** The `WITH CHECK` predicate depends on
`company_id` alone and `self_or_owner` is `FOR SELECT` only, so a write never consults it.
That is what makes per-company batching possible.

### 4.4 Conflict resolution
- Attendance row exists both places → the **punch insert** is what syncs; then re-derive the attendance row from all punches for that user+date. Derivation is a pure function of the punch set, so it converges regardless of arrival order.
- Owner edit vs queued punch → last-write-wins on scalars, but **`edit_*` columns are never overwritten by a sync**.

### 4.5 UI
Header pill: 🟢 `Synced` / 🟠 `3 pending` / 🔴 `Sync error`. Click opens a panel with **Retry now**.

### Definition of Done
- Stop the Postgres container, punch 10 times, all return 201, all in the outbox.
- Restart it → all 10 land within one sync interval, **exactly once**.
- Replaying the same `client_event_id` creates no duplicate.
- `GET /api/sync/status` reports outbox depth and last success.

---

## Phase 5 — The Payroll Engine

**Build before any UI that displays money. Write the test table first.**

Pure function. No I/O, no `Date.now()`, no DB access. Use `decimal.js` throughout.

### 5.1 Formulae
```
unit_salary  = monthly_salary / days_in_month     // 31 Jul, 28/29 Feb
full_days    = present_days − half_days + paid_leave_days
gross_earned = full_days × unit_salary + (half_days × unit_salary) / 2
pf_amount    = gross_earned × (pf_percent / 100)
payable      = gross_earned + allowance + custom_additions − pf_amount
```

| Term | Definition |
|---|---|
| `days_in_month` | Actual calendar length. Not 30, not the working-day count. |
| `present_days` | `day_status IN ('present','half_day')`. Half days counted here **and** subtracted next line — that is why they are not double-paid. |
| `paid_leave_days` | `min(approved_paid_leave_taken, paid_leave_per_month)`. Earns a full day. |
| `pf_percent` | From the effective `compensation` row, default 0. |
| `allowance` | Flat monthly, default 0. **Not** prorated. |

**Two open decisions — positions taken. Record in `payroll_snapshots.formula_version`.**
- PF computed on `gross_earned` (a half-attended month contributes half the PF).
- Allowance flat, not prorated.

### 5.2 Test table — implement first, verify to the paisa
| # | Month | Salary | Present | Half | PaidLeave | PF% | Allow | Expected |
|---|---|---|---|---|---|---|---|---|
| 1 | Jul 2026 (31) | 30000 | 24 | 2 | 1 | 12 | 1500 | **21,938.71** |
| 2 | Feb 2028 (29) | 22000 | 20 | 0 | 0 | 0 | 0 | **15,172.41** |
| 3 | Sep 2026 (30) | 45000 | 22 | 6 | 0 | 12 | 2000 (+800 custom) | **27,880.00** |

```
Check #1:  unit  = 30000/31 = 967.7419
           full  = 24 − 2 + 1 = 23
           gross = 23×967.7419 + (2×967.7419)/2 = 23225.81
           pf    = 23225.81 × 0.12 = 2787.10
           pay   = 23225.81 + 1500 − 2787.10 = 21938.71 ✓
```

### 5.3 Counts come from one query
```sql
SELECT
  count(*) FILTER (WHERE day_status IN ('present','half_day')) AS present_days,
  count(*) FILTER (WHERE day_status = 'half_day')              AS half_days,
  count(*) FILTER (WHERE day_status = 'absent')                AS absent_days,
  count(*) FILTER (WHERE day_status = 'leave')                 AS leave_days
FROM attendance WHERE user_id = $1 AND work_date BETWEEN $2 AND $3;
```
No `company_id` predicate — RLS supplies it.

### 5.4 Effective-dated salary
Do **not** take a single salary figure. Read `compensation` rows overlapping the period,
split the period at each `effective_from`, compute per segment, sum. A raise effective
16 July computes days 1–15 at the old rate and 16–31 at the new one.

### 5.5 Edge cases (each needs a test)
| Case | Rule |
|---|---|
| Arithmetic | `decimal.js` in the engine, `NUMERIC(12,2)` in the DB. Never IEEE floats. |
| Rounding | Full precision through intermediates; round **only** final `payable`, half-up, 2 dp. |
| No salary set | `monthly_salary IS NULL` → return `null`, render em dash. **Never 0.** |
| Joined mid-month | Days before `joining_date` are neither present nor absent; excluded. |
| Negative payable | Clamp to 0, push a code into `warning_flags`. |
| Weekend / holiday | Neither present nor absent. Not in the counts at all. |

### 5.6 Snapshots
`payrollSnapshot.job.ts` runs on the 1st and freezes the previous month into
`payroll_snapshots` with the full `breakdown` JSONB. Reports read the snapshot, never
recompute — a late edit to old attendance must not change a figure already paid out.

### Definition of Done
- All three table cases pass to the paisa; all six edge cases tested.
- A mid-month raise splits correctly.

---

## Phase 6 — Attendance Core

### 6.1 Day-status derivation
```ts
function deriveDayStatus(date, rules, punches, leave): DayStatus {
  if (isHoliday(date))              return 'holiday';
  if (rules.weekOffDays.has(dow))   return 'weekend';
  if (leave?.status === 'approved') return 'leave';
  if (punches.length === 0)         return 'absent';
  const firstIn = punches.find(p => p.type === 'in').at;
  const worked  = totalWorkedMinutes(punches);
  if (firstIn > rules.absentAfter)       return 'absent';
  if (firstIn > rules.halfDayAfter)      return 'half_day';
  if (worked  < rules.minFullDayMinutes) return 'half_day';
  return 'present';
}
```

### 6.2 Live status machine
```
not_started ──check-in──▶ live ──check-out──▶ checked_out ──re-check-in──▶ live
     └──────leave approved──────▶ leave
```

### 6.3 Geofence
```ts
function verifyPunch(coords, rules) {
  if (coords.accuracy > rules.geofence_radius_m + 25)
    return { ok:false, code:'LOW_GPS_ACCURACY', accuracy: coords.accuracy };
  const d = haversineMeters(coords, rules.geofence);
  if (d > rules.geofence_radius_m)
    return rules.geofence_strict
      ? { ok:false, code:'OUTSIDE_GEOFENCE', distance:d }
      : { ok:true, flagged:true, distance:d };
  return { ok:true, distance:d };
}
```
**Always return the measured distance.** "You are 34 m away, you need to be within 50 m"
is actionable. "Location verification failed" is not.

> **Defaults changed from v1.** Radius default is now **50 m**, and `geofence_strict`
> defaults to **false** (flag-and-allow). Phone GPS is accurate to 5–20 m — the same order
> as a 10 m fence. Show the user their accuracy *before* they punch.

### 6.4 Time zone — get this right or a month shifts by a day
Store every instant as `timestamptz` (UTC). Derive the local date with
`(punched_at AT TIME ZONE companies.timezone)::date`. A punch at 00:30 IST belongs to
that IST date, not the previous UTC one.

### 6.5 Nightly `markAbsent` job
```sql
INSERT INTO attendance (company_id, user_id, work_date, day_status,
                        live_status, rules_snapshot)
SELECT u.company_id, u.id, $work_date, 'absent', 'not_started', $snapshot
  FROM users u
 WHERE u.status = 'approved' AND u.joining_date <= $work_date
   AND NOT EXISTS (SELECT 1 FROM attendance a
                    WHERE a.user_id=u.id AND a.work_date=$work_date)
   AND NOT EXISTS (SELECT 1 FROM leave_requests l
                    WHERE l.user_id=u.id AND l.status='approved'
                      AND $work_date BETWEEN l.from_date AND l.to_date)
ON CONFLICT (company_id, user_id, work_date) DO NOTHING;
```
Working days only. Without this, absence is an absence of data — impossible to count, chart or pay against.

### 6.6 Photo pipeline — presigned, never through the API

**Image bytes must never traverse the API server.** 2,000 punches × 80 KB = 160 MB; routing
that through Node means 16 MB/s in, 16 MB/s back out, and 160 MB of buffers resident.

```
1. POST /api/attendance/upload-url   → presigned PUT URL     (~200 bytes)
2. PUT  https://<acct>.r2.cloudflarestorage.com/...          ← 80 KB DIRECT
3. POST /api/attendance/check-in     → { photoKey, lat, lng,
                                          accuracy, clientEventId }  (~400 bytes)
4. 201 in ~5 ms
```

- Presigned URL: single key, method `PUT` only, content-length ceiling, **5-minute expiry**.
- **The server generates the key** — never accept a client-chosen path, or a client can
  write into another company's prefix.
- **Key format is tenant-prefixed:** `punches/{company_id}/{yyyy-mm-dd}/{punch_id}.jpg`
- **Compress client-side** to `PHOTO_MAX_DIMENSION` (400 px) JPEG at `PHOTO_JPEG_QUALITY`
  before upload. A raw phone photo is 3–5 MB, 50× the budget.
- Step 3 verifies the object exists and is under the size cap before writing the punch row.
- Set `photo_expires_at = now() + PHOTO_RETENTION_DAYS`. Serve via 5-minute signed URLs.
  Bucket is private.
- Nightly `purgePhotos` deletes objects past expiry and nulls the key. **Alert if it fails.**

### 6.7 The rules cache — keyed by company or not at all

```ts
// CATASTROPHIC — company B judged by company A's cutoff, silently
let cachedRules: Rules | null = null;

// CORRECT
const rulesCache = new LRUCache<string, Rules>({ max: 500, ttl: 300_000 });
```

This bug raises no error. It produces wrong attendance and wrong salaries, discovered a
month later. Test it explicitly: load company A's rules, then request company B's, assert
the half-day cutoffs differ.

### Definition of Done
- Every rule permutation has a `deriveDayStatus` test.
- Haversine matches known coordinate pairs within 1 m.
- Punching outside the fence returns the distance.
- `markAbsent` skips weekends, holidays, approved leave and pre-joining dates.
- A punch at 00:30 IST lands on the correct `work_date`.
- **Loading company A's rules then company B's returns two different cutoffs.**
- **A presigned URL issued for company A cannot write to company B's key prefix.**

---

## Phase 7 — Landing Page & Legal

Seven sections, in this order. Copy from env where marked.

| § | Section | Content |
|---|---|---|
| a | **What is it** | Hero: app name + logo from env, one-line value prop, **Create an account** primary + **Sign in** secondary. Then three short paragraphs: what it is, who it's for, what's different. |
| b | **How it works** | Four numbered cards: 1 Owner sets up → 2 Employees join with the code → 3 Everyone punches inside the geofence → 4 Payroll calculates itself. Two lines each max. |
| c | **Features** | Grid of nine: live check-in/out with photo · GPS geofencing · auto half-day and absent · PF and allowance · payable-salary calculation · month calendar with festivals and week-offs · employee approval workflow · full audit history · offline mode. |
| d | **How to create an account** | Two side-by-side vertical steppers — owner (**4 steps**) and employee (4 steps) — mirroring §3.3 and §3.5. |
| e | **Footer** | Four columns. *Social*: LinkedIn, X, Instagram, Facebook — **each rendered only if its env var is non-empty**. *Contact*: email and phone as `mailto:`/`tel:`. *Address*: from env. *Legal*: Terms, Privacy, Refund. Bottom bar: copyright + entity + year. |
| f | **Address** | Footer column three, repeated in the Terms contact clause. |
| g | **Terms & Privacy** | `/terms` and `/privacy`: definitions · licence and acceptable use · account responsibilities · data ownership · privacy and data handling · disclaimers · limitation of liability · indemnity · termination · governing law and jurisdiction · contact. Entity names and jurisdiction interpolated from env. |

> ⚠️ **The legal position changed with the architecture.** Under the v1 bring-your-own-database
> model the customer held their own data. Under this model **you** hold every customer's
> attendance records, location traces, photographs and salary data. You are unambiguously
> the Data Fiduciary under the DPDP Act 2023. Generate the legal pages as a clearly-marked
> **starting draft** and tell the user to have a lawyer review before the first paying customer.
> Do not copy v1's "your data lives in your own cluster" claim — it is no longer true.

### Definition of Done
- Lighthouse ≥ 90 performance and accessibility.
- Blanking `NEXT_PUBLIC_SOCIAL_TWITTER` removes the icon cleanly — no gap, no broken link.
- Mobile responsive at 360 px.

---

## Phase 8 — Owner Console

### 8.1 Shell
```
┌──────────────────────────────────────────────────────────────┐
│ [logo] AppName          ●Synced      [logo] Company Name ▾   │
│        by Founder                          Owner · Ravi      │
├──────────┬───────────────────────────────────────────────────┤
│ Profile  │                                                   │
│ Dashboard│              page content                         │
│ Employees│                                                   │
│Attendance│                                                   │
│ Live     │                                                   │
│ Rules    │                                                   │
└──────────┴───────────────────────────────────────────────────┘
```
Top-left = **platform** identity (env). Top-right = **tenant** identity (company row).

### 8.2 Profile
- **Company** — name, logo upload, address, GSTIN, org size, registered date. Inline edit → audit entry.
- **Company code** — large, monospaced, copy button, QR. Immutable.
- **Owner** — name, email, phone, photo. Email change → OTP to the **old** address.
- **Security** — change password (OTP-gated), active sessions, revoke all.
- **Data** — *Export my company's data*: background job producing a ZIP of CSVs + photo archive, emailed as a signed link. **This must be real, not aspirational** — it is what replaces v1's data-ownership promise.
- **Change history** — reverse-chron `audit_log`: field, old, new, by, when. Filterable.

### 8.3 Dashboard

**Nine KPI tiles, one query, each a button opening a drawer:**
```sql
SELECT
  count(*) FILTER (WHERE u.status='approved')                    AS total_employees,
  count(*) FILTER (WHERE a.day_status IN ('present','half_day')) AS present,
  count(*) FILTER (WHERE a.day_status='half_day')                AS half_day,
  count(*) FILTER (WHERE a.day_status='absent')                  AS absent,
  count(*) FILTER (WHERE a.day_status='leave')                   AS on_leave,
  count(*) FILTER (WHERE a.first_in IS NOT NULL)                 AS checked_in,
  count(*) FILTER (WHERE a.live_status='checked_out')            AS checked_out,
  count(*) FILTER (WHERE a.live_status='live')                   AS currently_live
FROM users u LEFT JOIN attendance a ON a.user_id=u.id AND a.work_date=$1
WHERE u.status='approved';
```
Plus **today's payout** — sum of one day's earned wage across present + half-day.

Period selector — **Monthly / Yearly / Custom** — governs everything on the page,
persisted in the **URL query string** so the view is shareable.

**Chart 1 — attendance mix.** Stacked bars: 🟩 present · 🟧 absent · 🟥 leave · 🟨 half day.
Tooltip must be detailed: date, each count with % of headcount, total, 2–3 most-affected
departments. Click a bar → drill into that day.

**Chart 2 — payroll composition.** 🟦 salary · 🟪 PF · 🟣 allowance. Tooltip: period, each
component in ₹, net payable, employee count, signed % change vs previous period.

**Month calendar.** 7-column grid. Each cell: date, coloured status strip, compact count
(`28P · 2A · 1L`). Week-offs grey, holidays violet with the festival name. Click a day →
drawer with the full table + summary (present, absent, half day, payable for the day).

### 8.4 Employees

**Approval queue** — banner (*3 waiting*) expanding to cards with name, email, photo,
requested date, address, **Approve** / **Reject**.

**Approval transaction:**
```sql
BEGIN;
  UPDATE attendance_rules SET emp_id_next = emp_id_next + 1
   WHERE company_id = $1 RETURNING emp_id_prefix, emp_id_next - 1 AS allocated;
  UPDATE users SET status='approved', employee_code = $prefix || $allocated,
         approved_at=now(), approved_by=$actor,
         joining_date = COALESCE(joining_date, current_date)
   WHERE id = $2;
  INSERT INTO compensation (company_id, user_id, pf_percent, allowance,
                            effective_from, created_by)
  SELECT $1, $2, default_pf_percent, default_allowance, current_date, $actor
    FROM attendance_rules WHERE company_id = $1;
  INSERT INTO audit_log (…) VALUES (…, 'employee.approve', …);
COMMIT;
```
The `UPDATE … RETURNING` takes a row lock, so concurrent approvals serialise. The new
employee gets a `compensation` row immediately with NULL salary — which is what makes
the roster show a **Set** button rather than a missing record.

**Roster table**
```
ID       │ Photo │ Name        │ Department │ Set salary │ Payable  │ 👁
GFD1001  │  ◍    │ Priya Menon │ Production │ ₹30,000    │ ₹28,451  │ 👁
GFD1002  │  ◍    │ Arjun Nair  │ Accounts   │ [ Set ]    │ —        │ 👁
```

**Employee detail page**
- Summary strip for the period: present, leave, absent, half day, payable, PF, allowance.
- Compensation panel: salary, PF %, allowance, **Add field** → `custom_fields` JSONB (label, amount, taxable). Every change asks for effective-from (*this month* / *next month* / custom) and **INSERTs a new `compensation` row**. Never UPDATE.
- Salary history: every `compensation` row, newest first, with who and when.
- Personal attendance calendar with the period filter.

### 8.5 Attendance
```
ID │ Photo │ Name │ Dept │ In    │ Out   │ Status      │ Day      │ Hrs │ 👁
…  │  ◍    │ …    │ …    │ 09:02 │ 18:14 │ checked out │ present  │ 9.2 │ 👁
…  │  ◍    │ …    │ …    │ 09:31 │ —     │ live        │ half day │ 4.1 │ 👁
```
- **Today** — refresh every 30 s. In/out times editable **today only** (enforced by the `edit_today_only` RLS policy, not just the UI). Saving fills `edit_by/at/field/old/new/reason` with a **required reason**; row shows *edited by …* on hover.
- **History** — defaults to 5 days before today, date-range picker, CSV export. **Read-only.**
- **Eye dialog** — row data + check-in and check-out photos side by side, coordinates, distance from centre, small static map.

### 8.6 Live attendance
1. **Punch buttons** — Check In (navy) · Check Out (maroon) · Leave (red). The owner is an employee too. Camera + geolocation + post. Buttons disable by state.
2. **Summary tiles** — today's present / leave / half day / absent, clickable.
3. **Live table** — 8.5 columns, today only, auto-refresh, animated live badge.

### 8.7 Rules
| # | Rule | Control & default |
|---|---|---|
| 1 | Working week | Radio: Mon–Fri (default) or Mon–Sat, plus advanced per-day checkboxes → `week_off_days` |
| 2 | Half day after | Time picker, default **09:15**. Plus *absent after*, default 13:00 |
| 3 | Office location | Google Map, draggable marker, Places autocomplete, shows address + raw lat/lng |
| 4 | Radius | Slider 10–500 m, default **50**, live circle, plus a **strict** toggle (default off) |
| 5 | Employee ID | Prefix (auto-uppercase, 2–5 letters) + start (default 1000). Preview: *Owner: GFD1000 · Next: GFD1004*. **Both lock once any code is issued.** |
| 6 | PF & allowance | Company defaults, both **0**. Applied to newly approved only |
| 7 | Paid leave | Days per month, default **0** |

Saving diffs against the current row, writes `audit_log` with `before`/`after` JSONB,
invalidates the rules cache. **Prospective only.**

### Definition of Done
- Every tile drawer lists the right employees.
- Both charts render with the mandated colours and detailed tooltips.
- Editing yesterday's check-in is rejected **by the database**, not just hidden in the UI.
- Two concurrent approvals produce two different employee codes (write this test).
- Setting a salary inserts a row; the old row is still queryable.

---

## Phase 9 — Employee Console

A narrower version of the owner's, scoped to one person. Most of the scoping is already
done by the `self_or_owner` RLS policy — an employee calling an owner-shaped endpoint
gets their own data, not an error and not anyone else's.

| Screen | Contents |
|---|---|
| **Header** | Left: app logo, name, "by {founder}" (env). Right: employee photo, name, company name. |
| **Pending** | Until approval: status badge, company name, request date. **Nothing else reachable, enforced server-side.** |
| **Profile** | Personal details, department, joining date, employee code, company name and code, compensation **read-only**. Editable: photo, phone, address. **Salary never employee-editable.** |
| **Dashboard** | Row 1: today's status + pending leave request state. Row 2: period totals (monthly/yearly/custom) — present, leave, absent, half day, set salary, payable, PF, allowance. Row 3: personal calendar. |
| **Attendance** | Today's row + 5 days history, same columns as 8.5. Read-only. Eye shows own punch photos. |
| **Live** | Check In (navy) · Check Out (maroon) · **Request Leave** (red — employee *requests*, owner *records*). Today's tiles + own record only. |
| **Rules** | Read-only rendering of the owner's rules: working week, half-day cutoff, office location on a static map with the radius circle, PF/allowance defaults, paid leave. **Exists to make disputes rarer.** |

### Definition of Done
- A pending employee cannot reach any console route (test the **server**, not the UI).
- An employee querying `/attendance/history` gets only their own rows — verified at the DB level.
- Leave request → owner approval → the day flips to `leave` on both calendars.

---

## Phase 10 — Developer Console

Served at `/ctrl/{DEV_CONSOLE_PATH}`. **Obscurity is a filter, not the security control.**

### Access layers
1. URL segment must match, else **404 not 403** (a 403 confirms the route family exists).
2. Username + password against an argon2 hash in env.
3. TOTP second factor.
4. Optional IP allow-list.
5. Session cookie scoped to the console path, 30-min idle expiry.
6. `X-Robots-Tag: noindex, nofollow` + robots.txt disallow.
7. **Connects as `liveattendance_ro`**, which has no grant on `attendance`, `punches` or `compensation`.

### Contents
**Tenant table** — logo, name, owner name, owner email, approved-employee count,
registration date, per-row **Activate / Deactivate / Delete**. Deactivation sets
`status='inactive'`, which the request lifecycle rejects — sessions break at the next
request. Delete is a **soft delete** requiring the company name to be typed.

**Activity graph** — 🟩 check-ins, 🟥 check-outs across all tenants, from a materialised view:
```sql
CREATE MATERIALIZED VIEW activity_daily AS
SELECT p.company_id, (p.punched_at AT TIME ZONE c.timezone)::date AS day,
       count(*) FILTER (WHERE punch_type='in')  AS check_ins,
       count(*) FILTER (WHERE punch_type='out') AS check_outs
FROM punches p JOIN companies c ON c.id = p.company_id GROUP BY 1,2;
CREATE UNIQUE INDEX ON activity_daily (company_id, day);
-- REFRESH MATERIALIZED VIEW CONCURRENTLY activity_daily;   -- hourly cron
```

> **An honest change from v1.** Under bring-your-own-database the console *architecturally
> could not* read tenant records. Now it can. The guarantee is policy and access control,
> not architecture. Enforce it with the read-only role, and **make the privacy policy
> describe your actual access honestly** rather than repeating the v1 claim.

### Definition of Done
- A wrong path returns 404.
- Deactivating a company breaks its sessions within one request.
- The console connection **cannot** `SELECT` from `attendance` (assert the permission error in a test).

---

## Phase 11 — Hardening & Ship

### Security checklist
| Risk | Control |
|---|---|
| Cross-tenant leak | RLS + FORCE + non-owner non-superuser role + `SET LOCAL` + the Phase 2 isolation test. **Highest severity in the design.** |
| RLS silently disabled | `assertRls` boot guard exits 1 if `relrowsecurity`, `relforcerowsecurity`, or the role's `rolbypassrls`/ownership is wrong. |
| SQL injection | Parameterised statements only. RLS does not save you if the predicate itself is interpolated. |
| Postgres exposed | `listen_addresses='localhost'` or a private interface with `pg_hba.conf` CIDR limits. **Port 5432 never public** — scanners find it in hours. |
| Company-code enumeration | 10+ chars mixed alphabet, join endpoint 5/IP/hour, uniform error text. |
| **IP rate limit locks out a whole site** | **Punch endpoints are rate-limited PER USER, never per IP.** A factory has everyone behind one NAT — an IP-keyed limit throttles the 11th arrival and everyone after. Keep IP limiting on unauthenticated routes only (login, OTP, join). Three-tier scheme in §12.2. |
| Cross-tenant photo access | Keys prefixed `punches/{company_id}/{date}/{punch_id}.jpg`. Server generates the key; never accept a client-supplied path. |
| Rules cache keyed globally | LRU keyed by `company_id`, never a singleton. Silent wrong-salary bug — see §6.7. |
| OTP brute force | Hashed with pepper, 5 attempts, 10-min TTL, 3 issuances/15 min, 60 s resend. |
| User enumeration | Identical message and timing for unknown email vs wrong password; dummy hash compare. |
| Punch spoofing | Geofence + live camera + device hash with flagging on change. **Raises cost, is not proof** — real anti-spoofing needs liveness detection. |
| Owner tampering | `edit_today_only` policy, required reason, permanent attribution, visible to employee. |
| Aadhaar | Optional, `aadhaar_cipher` AES-256-GCM, only last 4 returned, never in a list endpoint. **Strongly consider dropping the field** — it serves no attendance purpose and materially increases DPDP exposure. |
| Selfie storage | Private bucket, 5-min signed URLs, `photo_expires_at`, nightly purge with failure alert. |
| Transport | TLS via Caddy, HSTS, strict CSP, `X-Frame-Options: DENY`, CORS limited to `WEB_ORIGIN`. |
| Passwords | argon2id, 64 MB / t=3, lockout after 5, exponential unlock. |
| Backup exposure | Backups hold every tenant's data. `repo1-cipher-type=aes-256-cbc`, passphrase stored **separately** from the bucket credentials. |

### Test coverage required before ship
- **Unit** — payroll table (3 cases + 6 edge cases), `deriveDayStatus` across every rule permutation, haversine, effective-dated segment splitting.
- **Isolation** — the Phase 2 test. Non-negotiable.
- **Integration** (Testcontainers) — both onboarding flows; provisioning rollback on forced failure; concurrent approvals producing distinct codes; sync worker against a stopped DB container.
- **Migration** — every migration up and down against a fresh DB, and up against a restored production-shaped dump.
- **E2E** (Playwright) — landing → owner signup → OTP → review/edit → dashboard. Employee signup → pending → approval → punch. Geolocation and camera mocked.
- **Load** (k6) — two scenarios, both gating release. See §12.6.

### Deployment — single VPS (200 GB, 4 vCPU, 8 GB RAM)
```
Caddy         :443   TLS, reverse proxy
Next.js       :3000  web
Fastify       :4000  api + cron jobs
Sync worker          SEPARATE PROCESS, own SQLite handle, WAL mode
PostgreSQL 16 :5432  localhost only
SQLite outbox        /var/lib/liveattendance/outbox.db  ⚠️ persistent volume
R2                   punch selfies, 90-day retention
Backblaze B2         pgBackRest repo — DIFFERENT PROVIDER
```

**Postgres tuning for 8 GB RAM:**
```
shared_buffers=2GB   effective_cache_size=6GB   work_mem=16MB
maintenance_work_mem=512MB   max_connections=100
random_page_cost=1.1   effective_io_concurrency=200
wal_level=replica   archive_mode=on
archive_command='pgbackrest --stanza=la archive-push %p'
checkpoint_completion_target=0.9   max_wal_size=4GB
log_min_duration_statement=500   shared_preload_libraries='pg_stat_statements'
```
Raising `max_connections` is almost always the wrong answer to connection pressure —
each backend costs memory. Add PgBouncer in **transaction mode** instead (compatible
with `SET LOCAL` inside an explicit transaction).

**Capacity on 200 GB (500 companies, ~10,000 employees):**
| Item | Per year |
|---|---|
| Database total (attendance + punches + audit + rest, with indexes) | **~4.5 GB** |
| With WAL, bloat and temp headroom (3×) | ~15 GB |
| Selfies **if kept on the VPS** | **~400 GB — does not fit** |
| Selfies on R2, 90-day retention | ~100 GB, off the VPS entirely |

The database is not the constraint — 200 GB holds a decade of it. Photos are the only
thing that can fill the disk, which is why they go to object storage and why the
client-side compression in Phase 6.6 is mandatory rather than an optimisation.

### Operations
- Health endpoint: DB reachability, outbox depth, last successful sync.
- Alerts: disk **> 70%** (not 95% — WAL and bloat fill disks quietly and a full disk stops writes dead), outbox > 500, five consecutive sync failures, backup failure.
- `pg_stat_statements` reviewed weekly; index anything sequential-scanning `attendance`.
- Structured logs with request id + company id; never a password, token or decrypted field.
- **Backups:** pgBackRest, weekly full + daily diff + continuous WAL to a different provider. ~5-minute RPO, 4-week window.

> ⚠️ **An untested backup is not a backup; it is a feeling.** Put a recurring monthly task
> in a *calendar*, not a document: restore the latest backup into a scratch container, run
> `SELECT count(*) FROM attendance`, confirm the number is plausible. This is the most-skipped
> item in every self-hosted deployment and the one that ends companies. Thirty minutes a month.

### The move-to-managed trigger — decide now, not under stress
> **Move to managed Postgres at 50 paying companies.** At that point you hold payroll
> records for ~1,000 people, a failed restore ends the business, and a year of managed
> fees costs less than one bad weekend. The migration is a `pg_dump` and a connection-string
> change — a few planned hours.
>
> Move earlier if: sustained CPU > 70%, a restore rehearsal fails or exceeds an hour, or
> you postpone a Postgres security update because you're nervous about the restart.

---

---

# 12. Concurrency Reference

Everything in this section is a correction to a naive implementation, not an optimisation.
Read it before Phase 4 and again before Phase 11.

## 12.1 The arithmetic

| Scenario | Req/s | Verdict |
|---|---|---|
| 2,000 punches over 15 min | ~2 avg, ~10 peak | Trivial |
| 2,000 punches over 60 s | ~33 | Comfortable |
| 2,000 punches over 10 s | ~200 | Fine **if** photos are off the request path |
| 2,000 across 20 companies | Lower | Easier than one company — see §12.5 |

Postgres is not the constraint. A punch is one `INSERT` into `punches` plus one upsert into
`attendance`, on different rows per employee — **zero lock contention between employees**.
The constraint is 160 MB of photographs and where those bytes flow. See §6.6.

## 12.2 Rate limiting — three tiers

| Tier | Key | Limit |
|---|---|---|
| Per user | `punch:{user_id}` | 10/min |
| Per company | `punch:co:{company_id}` | 5 × approved headcount per min |
| Global | — | circuit-break above measured capacity |

The company tier scales with actual size, so a 500-person client is not held to a
12-person client's ceiling, and one tenant's runaway client cannot degrade the rest.

## 12.3 One round trip for context, not four

Four sequential statements before any work is four round trips of pure overhead per punch.
The single `set_config` form in Phase 2.5 collapses them into one — 600 round trips per
second recovered at 200 req/s.

## 12.4 Never put a counter on the write path

```sql
-- DO NOT DO THIS
UPDATE daily_stats SET check_ins = check_ins + 1 WHERE company_id = $1;
```

Every punch from that company contends on **one row**. 2,000 transactions serialise behind
a single row lock and throughput collapses to roughly one punch per lock round trip. This
is exactly why `activity_daily` is a materialised view refreshed hourly. Reject any future
feature that wants a live counter here.

## 12.5 Why 20 companies is easier than one

- **Index pressure spreads.** 2,000 punches from one company land in adjacent
  `(company_id, work_date)` btree pages — a hot spot with page-split contention. Across
  20 companies they land in 20 separate index regions.
- **The spike flattens itself.** Twenty businesses do not share a start time.
- **The pool is indifferent.** One database, one pool. The superseded per-tenant-database
  design would have needed 20 pools and a thrashing LRU.

**Three bugs that only appear with multiple tenants:**

| Bug | Consequence |
|---|---|
| Rules cache as a singleton | Company B judged by company A's cutoff. **No error** — wrong salaries found a month later. §6.7. |
| Hardcoded timezone in a policy | Wrong the moment one company is outside IST. Use `app.today`. Phase 2.5. |
| Flat photo key namespace | A guessed key crosses companies. Prefix with `company_id`. §6.6. |

**Plan-cache skew — watch, do not pre-optimise.** Postgres builds generic plans for prepared
statements, and a plan tuned for a 100-employee tenant can be badly wrong for a 5,000-employee
one. Twenty similar-sized SMBs will not trigger this. Watch once tenant sizes diverge by
more than ~20×, via one query text in `pg_stat_statements` with divergent mean times.

## 12.6 The load tests that gate release

```js
// Scenario A — single-tenant siren
{ executor: 'per-vu-iterations', vus: 2000, iterations: 1, maxDuration: '30s' }

// Scenario B — multi-tenant siren: 20 companies × 100 employees in 60 s
{ executor: 'per-vu-iterations', vus: 2000, iterations: 1, maxDuration: '90s' }

Pass criteria for BOTH:
  p99 latency < 500 ms
  error rate  = 0          ← 429s count as errors; catches the IP-key bug
  outbox depth returns to 0 within 3 minutes
  zero duplicate client_event_id rows in Postgres

Additional assertions for Scenario B:
  every punch's day_status matches ITS OWN company's rules
                           ← catches the singleton rules cache
  zero rows where punches.company_id != users.company_id
                           ← catches any RLS context leak
```

Scenario B's two extra assertions are its entire point. Neither failure is detectable in a
single-tenant load test.

## 12.7 What changes at a 2,000-employee single customer

- **Kiosk mode stops being optional.** A workforce that size includes people without
  smartphones. It is v1.1 on the roadmap; for this client it is a prerequisite. It also
  changes geofencing — a fixed tablet has no trustworthy GPS, so its registered location
  becomes the authority rather than the device reading.
- **Migrate to managed Postgres before onboarding them, not after.** One 2,000-employee
  client carries roughly the payroll-record risk of ten SMB clients.

---

## Coding Conventions

- TypeScript strict everywhere. No `any`. No non-null `!` without a comment justifying it.
- Zod schemas live in `packages/shared`, used by **both** client form and server route. Drift becomes a compile error.
- **Every authenticated DB access goes through `withTenant`.** A raw `pool.query` outside it is a bug — add an ESLint rule banning direct pool access in `routes/`.
- **Never write `WHERE company_id = …` by hand.** RLS supplies it. A hand-written one is a smell that the context is missing.
- Errors use one envelope: `{ error: { code, message, details? } }`. Codes are `SCREAMING_SNAKE`. Every user-facing message says what to do next.
- Server components by default in Next.js; `'use client'` only where interactivity needs it.
- No business logic in route handlers — validate, call a service, serialise.
- Every mutating route writes an `audit_log` entry.
- Money: `NUMERIC(12,2)` in the DB, `decimal.js` in the engine, `Intl.NumberFormat('en-IN')` at display.
- Dates: `timestamptz` in the DB, `date` for day keys, always derived via `AT TIME ZONE`.
- Migrations are append-only. Never edit a migration that has run in production.
- **No per-company state in a module-level variable.** Caches are LRUs keyed by `company_id`. Add an ESLint rule flagging module-scope `let` in `services/`.
- **No timezone literal anywhere outside `companies.timezone`.** Grep for `'Asia/` in CI and fail the build.
- Commits: conventional commits. One phase per branch.

## What to Ask Before Assuming

Stop and ask the user if you hit any of these:
1. Should PF be computed on gross earned or on the full monthly salary? (Default taken: gross earned.)
2. Should allowance be prorated by attendance? (Default taken: no.)
3. Is a punch outside the geofence rejected or flagged-and-allowed? (Default: flagged, `geofence_strict=false`, radius 50 m.)
4. Do you actually need Aadhaar numbers? (Recommendation: no. Drop the column.)
5. Do all employees have smartphones, or is kiosk mode needed in v1? (This may be the largest adoption blocker for workshops and factories.)

## Build Order

```
1 Scaffold ─▶ 2 Schema + RLS ─▶ 3 Auth/Onboarding ─▶ 4 Offline Sync
                    │                                       │
                    │            5 Payroll ◀────────────────┘
                    │                │
                    │                └─▶ 6 Attendance Core ─▶ 7 Landing
                    │                                              │
                    │                        8 Owner Console ◀─────┘
                    │                              │
                    └── isolation test ──▶ 9 Employee ─▶ 10 Dev ─▶ 11 Ship
```

Phases 2, 5 and 6 are load-bearing. If you are running short, cut UI polish from 8 and 9 —
never cut the isolation test from 2 or the payroll table from 5.

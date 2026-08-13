# LiveAttendance

Multi-tenant, geo-verified attendance and payroll. Built to the specification in
[CLAUDE (1).md](<CLAUDE (1).md>); the authoritative DDL lives in
`LiveAttendance_Technical_Documentation (1).pdf` §6.

**Status: Phases 1–7 complete.** Scaffold, shared contracts, schema, Row-Level
Security, auth/OTP/onboarding, the offline sync engine, the payroll engine,
attendance core, and the landing page + legal pages. The signed-in consoles are
Phases 8–9.

295 API tests pass; the ones that need a database run against a real PostgreSQL 16
via Testcontainers. The web app is verified separately with
`pnpm --filter @liveattendance/web verify:landing <url>` against a running server.

The payroll engine is a pure function — no I/O, no `Date.now()`, no database access —
so [payroll.test.ts](apps/api/tests/payroll.test.ts) needs no container at all. All
three §5.2 table cases verify to the paisa.

The sync worker is a **separate process** — `pnpm --filter @liveattendance/api sync`.
Not a cron job inside the API: `better-sqlite3` is synchronous, so a 200-row batch
would block the event loop and drop requests every 30 seconds, hardest during the
09:00 spike.

## Setup

```bash
pnpm install
node scripts/make-dev-env.mjs        # writes .env with generated secrets
docker compose up -d                 # postgres 16 + minio

# Once per environment, as a superuser. Creates extensions, sets role passwords,
# and hands schema ownership to liveattendance_owner.
docker exec -i liveattendance-postgres \
  psql -U postgres -d liveattendance -v ON_ERROR_STOP=1 -f - < deploy/bootstrap.sql

# Migrations, as the owner role.
for f in apps/api/migrations/*.sql; do
  docker exec -i -e PGPASSWORD=owner_dev_password liveattendance-postgres \
    psql -U liveattendance_owner -d liveattendance -v ON_ERROR_STOP=1 -f - < "$f"
done

pnpm dev                             # web :3000, api :4000
```

If the machine already runs a native PostgreSQL on 5432, set `POSTGRES_PORT` in
`.env` to something free and update the three connection URLs to match.

## Checks

```bash
pnpm typecheck
pnpm lint
pnpm test              # needs Docker: the isolation test boots a real postgres:16
pnpm guard:timezone    # no IANA zone literals outside companies.timezone

# Against a running server, after `pnpm --filter @liveattendance/web build && start`:
pnpm --filter @liveattendance/web verify:pwa http://127.0.0.1:3000
```

## Installing it as an app

The web app installs onto a phone, tablet or desktop from the site itself — no
app store, no download. There is an **Install** button in the site header, in the
landing hero, on **`/install`** and in the console's More menu. Clicking it opens
the browser's install dialog where one exists, and the exact steps for that device
where one does not — so it does something on every browser rather than being
absent on the ones that need it most.

Android, Windows and macOS install in one tap from Chrome or Edge. **iPhone and
iPad cannot be prompted at all** — there is no install API on iOS, only Safari
can add to the Home Screen, and Chrome or an in-app browser such as WhatsApp
cannot. `/install` says so rather than showing steps that will not work.

Offline, the installed app opens and explains itself. It does **not** queue
punches — that queue is the API's (`apps/api/src/offline/`), deliberately, so
attendance has one source of truth.

Full detail, including the caching rules and how updates reach installed devices:
[apps/web/PWA.md](apps/web/PWA.md).

## The three database roles

| Role | Used by | Notes |
|---|---|---|
| `liveattendance_owner` | migrations only | owns the tables; never serves traffic |
| `liveattendance_app` | the API | not owner, not superuser, no `BYPASSRLS` |
| `liveattendance_ro` | developer console | column-level grants; no attendance/punches/compensation |

`assertRls` runs before the server listens and exits 1 if any of that stops being
true — including a behavioural probe that every tenant table returns zero rows with
no `app.company_id` set.

## Where the spec was corrected

Each change is documented inline at the point of change:

1. **`0003_rls.sql` — second-layer policies are `AS RESTRICTIVE`.** Both source
   documents create them permissive, and PostgreSQL ORs permissive policies for the
   same command. Since `tenant_isolation` is permissive and `FOR ALL`, it already
   permits every row in the company, so the narrower policies beside it restricted
   nothing. Verified against a real database: as specified, an employee reading
   `attendance` got 3 rows across 2 users instead of their own 1, and an owner's
   `UPDATE` on yesterday changed 1 row instead of 0 — the Phase 8 and Phase 9
   Definitions of Done both fail.

2. **`0001_init.sql` adds `refresh_sessions`.** The refresh token carries a `jti`
   described as "stored so it can be revoked", and §8.2 promises an active-sessions
   list with revoke-all. Neither was implementable without a table.

3. **`0002_roles.sql` withholds `audit_log` from `liveattendance_ro`.** The
   technical documentation grants it, but `audit_log.before/after` carry salary
   values in JSONB — which hands the console exactly the compensation data the
   neighbouring grants were written to deny.

4. **`0004_owner_directory.sql` — owner login could not work as specified.**
   §3.6 has the owner log in with email alone, and says the email "resolves one row
   via the partial unique index". But `users` is under RLS and every policy on it is
   predicated on `app.company_id` — which is precisely what the lookup is trying to
   find. With no context set, that query returns zero rows, so no owner could ever
   sign in. A narrow trigger-maintained directory (email → company) sits outside RLS,
   the same move `companies` already makes. It holds no credentials; the password
   hash, status and lockout state stay in `users` and are read inside a proper tenant
   transaction once the company is known. A `SECURITY DEFINER` function was rejected:
   `FORCE ROW LEVEL SECURITY` makes even the table owner subject to policies, so it
   would have required putting a `BYPASSRLS` role on the login path.

   Employee login has no such problem — its form carries the company code, so the
   tenant is known before the password is checked. That asymmetry is exactly why
   `users` has two different unique indexes.

5. **`0005_pending_signups.sql` — wizard drafts live server-side.**
   Both wizards collect details at step 1 and commit at step 4. The onboarding token
   carries only `{ email, step }`: a JWT is signed, not encrypted, and step 1 collects
   a password. Drafts are stored with the password already argon2-hashed, so there is
   no point in the flow where a plaintext password is at rest.

6. **`0006_sync_context.sql` — the drain needed a context to run in.**
   §4.3 asserts "only `app.company_id` is needed for the replay… a write never
   consults [the self-scoping policies]". That held for the spec's *permissive*
   policies. Once they are restrictive (see 1), it stops: §4.4 has the drain re-derive
   the attendance row from all punches for a user+date, which is a SELECT that
   `self_or_owner` gates and an UPDATE that `edit_today_only` gates. With no role set,
   the drain read zero punches and updated zero rows — silently, because RLS returns
   an empty result rather than an error.

   A third `app.role` value, `'system'`, marks work with no authenticated user behind
   it. It is unforgeable from a token: the `user_role` enum and `AccessTokenClaims`
   admit only `owner` and `employee`. It does not widen tenancy — `tenant_isolation` is
   untouched — only which users within the one company are visible, which is exactly
   what a drain and the nightly jobs need. `withTenant`, the path every authenticated
   request takes, can never produce it.

7. **The outbox stores intent, not SQL.** §4.1 specifies `statement TEXT -- parameterised SQL`
   replayed verbatim, but §4.4 rules that out: a punch row needs `attendance_id`,
   which PostgreSQL generates, so offline there is no finished INSERT to capture. The
   drain must upsert the day, learn its id, insert the punch and re-derive. Storing
   intent also survives a migration landing between enqueue and drain — which is
   exactly when a fix gets deployed.

8. **`0007_snapshot_payable_nullable.sql` — `payable` had nowhere to put "unset".**
   §5.5 says an unconfigured salary returns null and "NEVER 0", but
   `payroll_snapshots.payable` is `NOT NULL` in the §6.4 DDL. Storing 0 is the exact
   confusion the rule forbids — it tells someone they earned nothing, which is a
   different and false claim from "nobody has set your salary yet". Making the column
   nullable puts the distinction in the database instead of in a convention every
   reader has to remember. `gross_earned` and `pf_amount` stay `NOT NULL`: those are
   genuinely 0 when no salary was earned.

9. **`0008_holiday_reads.sql` — my own bug from step 1.** The `owner_writes` policy I
   added on `holidays` was `AS RESTRICTIVE FOR ALL`, and `FOR ALL` includes SELECT. So
   holidays were invisible to anyone but an owner, which meant `markAbsent` — running
   as `system` — read zero holidays, concluded every festival was an ordinary working
   day, and **marked the entire company absent on it**. Those rows then feed the
   payroll counts. It also made the employee calendar in §9 impossible. Now split per
   command so only writes are restricted; reads fall back to `tenant_isolation`, and
   holidays carry no personal data anyway.

10. **`0014_punch_face_replay.sql` — a matching face did not prove a live one.**
    0013 made the server compare each punch against the signed-in user's own template,
    which ended "punch in a colleague by asserting their name". It could not end a
    *replay*: capture one genuine embedding — from a real scan, a patched client, the
    network — and post those same floats every morning. They match perfectly, because
    they are the account holder's face. No resemblance to them is needed at all.

    A camera never produces the same embedding twice; two consecutive frames of a
    motionless face already differ. So a byte-identical descriptor is proof the bytes
    were stored and re-sent. Each punch now carries a SHA-256 of its embedding — a hash,
    not the vector, because the comparison only ever asks "exactly equal?" and a table
    of embeddings beside every punch would be a far worse thing to hold under the DPDP
    Act than the one template per person that already exists.

    The check reads **both** PostgreSQL and the SQLite outbox. A punch is durable in the
    outbox before the response returns and reaches PostgreSQL only when the drain runs,
    so consulting PostgreSQL alone leaves a window in which a replay cannot see the
    punch it is copying — and during an outage that window is the entire outage, which
    is exactly when replaying a captured scan is most attractive.

    Two smaller holes closed alongside it. A check-in with an enrolled face must now
    carry its photograph: the face comparison happens against data nobody can look at,
    and the photo is the part a human can check. And the liveness and anti-spoof scores
    must clear the same bar the scanner itself enforces — that cannot detect a lie, since
    both are measured in the browser, but a punch claiming `liveness: 0.1` did not come
    from this app, and recording it as though the check had passed is the one outcome
    that is definitely wrong. Both apply only when the template was readable, so the
    offline path is untouched and invariant 3 holds.

11. **Punch photos now live for `PHOTO_RETENTION_DAYS`, not until midnight.** They
    expired at the end of the company's local day, which held the smallest amount of
    somebody's face the system could — the right instinct and the wrong number. The
    attendance table an owner actually opens defaults to the last five days, so every
    photo it could have shown had already been purged; a record whose evidence is always
    missing is not a privacy win, it is a broken feature that also stores nothing. 90
    days is not a new promise: `/privacy` has always told employees punch photographs
    are deleted after 90 days, and the code was quietly stricter than the published
    policy. The purge itself is unchanged.

Two RLS restrictions were deliberately **not** added, with reasons at the foot of
`0003_rls.sql`: self-scoping `users` breaks employee login (the email + company-code
lookup runs before `app.user_id` exists), and restricting `punches` INSERT to
`user_id = app_user_id()` breaks the per-company sync batching in §4.3.

Two robustness fixes that are not spec deviations but were load-bearing:

- **`pool.on('error')`.** node-postgres emits `error` on *idle* clients when the
  server goes away (57P01). An `error` event with no listener terminates the process —
  so restarting PostgreSQL killed the API, during exactly the outage the outbox exists
  to survive.
- **Auth degrades instead of failing.** `requireAuth` re-reads company status and
  `requireApproved` re-reads user status on every request, so with the database down
  nothing authenticated worked and the outbox was unreachable. Both now fall back to a
  short-TTL per-key LRU when the database is unreachable, and fail closed (503) when
  there is no cached value to fall back on.

## The legal pages are a draft

`/terms`, `/privacy` and `/refund` carry a visible banner saying they have not been
reviewed by a lawyer, and they must be before the first paying customer. The reason is
specific and is not boilerplate: under the superseded bring-your-own-database model the
customer held their own data. Under this one **you** hold every customer's attendance
records, location traces, photographs and salary data, which makes you the Data
Fiduciary under the DPDP Act 2023.

The privacy policy therefore states the real access model — that a single database
holds every tenant, separated by database permissions rather than architecture, and
that the operator *can* technically read customer records. That is deliberately not
the v1 claim, and `verify-landing.mjs` fails the build if the old wording reappears.

`NEXT_PUBLIC_LEGAL_ENTITY` ships blank; the pages name the product and show an extra
warning until it is filled in.

## Known gaps before Phase 3

- `DISTRICTS_BY_STATE` in `packages/shared/src/constants.ts` covers only the smaller
  union territories. `districtsFor()` throws on any unpopulated state rather than
  returning a silently wrong list. Populate from the LGD directory.
- `NATIONAL_HOLIDAYS` holds the three gazetted fixed-date holidays only. Festival
  dates are lunar and regional; seeding guesses would put wrong holidays on real
  calendars and change `day_status`.
- `DEV_CONSOLE_PASSWORD_HASH` is left as an unusable placeholder by
  `make-dev-env.mjs`. The developer console is built; generate real credentials with
  `node scripts/make-console-credentials.mjs` when you want to use it. Until then the
  console simply refuses every sign-in.

## The developer console

Served at `/ctrl/{DEV_CONSOLE_PATH}` — the one cross-tenant surface in the product.

```bash
node scripts/make-console-credentials.mjs   # prints the .env block + an otpauth:// URI
```

It shows every company, its owner, its headcount, a graph of check-ins and check-outs
across all tenants, and a change log; it can activate, deactivate and soft-delete a
company. **It cannot read attendance, punches or pay** — not by convention, but because
it connects as `liveattendance_ro`, which has no `GRANT` on those tables. Migration 0022
adds the three things it *can* read; `apps/api/tests/devConsole.test.ts` asserts the rest
fails with `42501`.

Four layers guard it: argon2 password, TOTP second factor, an optional IP allow-list
(`DEV_CONSOLE_IP_ALLOWLIST`), and a 5-failure lockout. Sessions are in memory, bound to
the address that created them, 30-minute idle and 8-hour absolute — so a restart signs
everybody out. The hidden path is a filter to keep it out of scanner logs, not a control;
a wrong segment is a 404 rather than a 403 so it cannot be probed.

**Honest note, carried from the spec:** under the v1 bring-your-own-database model this
console *architecturally could not* read tenant records. It can now. The guarantee is
access control, not architecture — so the privacy policy must describe what it can
actually see.

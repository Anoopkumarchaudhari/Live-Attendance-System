#!/usr/bin/env bash
#
# Prove the backup restores. Run it monthly.
#
# WHY THIS SCRIPT EXISTS. A backup job that reports success is a job that produced a
# file. It is not evidence that the file contains a database, that the database contains
# your data, or that anyone can get it back — and every one of those has failed in the
# wild while the nightly job stayed green. The deployment guide puts it as "an untested
# backup is a feeling", and this is the script that turns it into a fact.
#
# WHAT IT DOES. Takes a dump, restores it into a throwaway container that shares nothing
# with production, and then ASKS THE RESTORED DATABASE QUESTIONS — is the schema all
# there, are there rows in the tables that matter, did the RLS policies survive, is the
# migration ledger current. A restore that comes up empty passes `pg_restore` and fails
# every one of those.
#
# IT NEVER TOUCHES PRODUCTION beyond a read. The scratch container listens on its own
# port, is named distinctly, and is removed on exit however the script ends.
#
#   ./deploy/verify-backup.sh                      # dump prod, restore, verify
#   ./deploy/verify-backup.sh /path/to/dump.gz     # verify an EXISTING backup file
#
# The second form is the one that matters: it verifies the artefact your backup system
# actually produced, rather than a fresh dump this script took itself. Point it at last
# night's file from the offsite bucket.

set -euo pipefail

SCRATCH_NAME="liveattendance-restore-check"
SCRATCH_PORT="${SCRATCH_PORT:-15499}"
SCRATCH_PASSWORD="restore-check-$RANDOM"
IMAGE="postgres:16"   # replaced below when dumping live; see detect_major

# ---------------------------------------------------------------------------
# Teardown first, so a killed run cannot leave a container holding the port and
# every subsequent run cannot fail with "port already allocated".
# ---------------------------------------------------------------------------
cleanup() {
  docker rm -f "$SCRATCH_NAME" >/dev/null 2>&1 || true
  [ -n "${TMP_DUMP:-}" ] && [ -f "${TMP_DUMP:-}" ] && rm -f "$TMP_DUMP"
}
trap cleanup EXIT

fail() { printf '\n  FAILED: %s\n\n' "$1" >&2; exit 1; }
step() { printf '\n== %s\n' "$1"; }

# ---------------------------------------------------------------------------
# 1. Get a backup to verify.
# ---------------------------------------------------------------------------
if [ $# -ge 1 ]; then
  DUMP="$1"
  [ -f "$DUMP" ] || fail "no such file: $DUMP"
  step "Verifying an existing backup: $DUMP"
else
  # ---------------------------------------------------------------------------
  # A SUPERUSER URL, AND IT HAS TO BE. This is the trap that makes this whole script
  # worth running, and it is measured rather than assumed:
  #
  #   pg_dump as liveattendance_owner  ->  exit 1, "query would be affected by
  #                                        row-level security policy"
  #   pg_dump as postgres              ->  exit 0, every row present
  #
  # FORCE ROW LEVEL SECURITY applies to the table's OWNER too — that is the point of
  # FORCE, and it is what makes the isolation real. It also means the role that runs
  # migrations cannot read the tables it owns without a tenant context, so a backup taken
  # as that role either fails outright or, if the error is swallowed by a `|| true` in a
  # cron wrapper, produces a dump with the SCHEMA and NO DATA. That file restores
  # perfectly into an empty database.
  #
  # Superusers bypass RLS unconditionally, which is why the API is forbidden from
  # connecting as one and why a logical backup must.
  #
  # Physical backups — pgBackRest, pg_basebackup — are immune to all of this because they
  # copy files rather than run queries. That is what the deployment guide recommends and
  # it is the right default; this path exists for the `pg_dump` most people reach for
  # first, so that it fails loudly rather than quietly.
  # ---------------------------------------------------------------------------
  : "${BACKUP_DATABASE_URL:?set BACKUP_DATABASE_URL to a SUPERUSER connection (not the app or migration role), or pass a dump file}"
  TMP_DUMP="$(mktemp -t la-backup-XXXXXX.sql.gz)"
  DUMP="$TMP_DUMP"

  # ---------------------------------------------------------------------------
  # BOTH ENDS PINNED TO THE SOURCE SERVER'S MAJOR VERSION, and this is not pedantry —
  # it is the second thing that broke when this script was first run.
  #
  # A newer pg_dump emits newer syntax. Dumping a v16 server with the v18 client that
  # happened to be on PATH produced a file beginning `SET transaction_timeout = 0`, and
  # restoring it into postgres:16 died on the first line: "unrecognized configuration
  # parameter". The backup was fine; the verification was checking the wrong thing.
  #
  # So the server is asked what it is, and that answer chooses both the client (pg_dump
  # runs inside the image rather than off PATH) and the scratch container. The restore
  # then rehearses the version you actually run, which is the only rehearsal worth doing.
  # ---------------------------------------------------------------------------
  MAJOR=$(psql -tAX "$BACKUP_DATABASE_URL" -c 'SHOW server_version_num' | cut -c1-2)
  [ -n "$MAJOR" ] || fail "could not read the server version from BACKUP_DATABASE_URL"
  IMAGE="postgres:$MAJOR"
  step "Source server is PostgreSQL $MAJOR — dumping and restoring with $IMAGE"

  # --no-owner/--no-acl: the scratch container has none of the app's roles, and a restore
  # that halts on a missing GRANT tells you nothing about your data.
  #
  # PIPEFAIL IS LOAD-BEARING. `pg_dump | gzip` reports gzip's status, and gzip will
  # happily compress an error message into a valid .gz — which is how a failed backup
  # becomes a green cron job and a 200-byte file nobody opens.
  # `host.docker.internal` + `--add-host` so a URL pointing at the host's own loopback
  # still resolves from inside the container, on Docker Desktop and on Linux alike.
  DUMP_URL="${BACKUP_DATABASE_URL//localhost/host.docker.internal}"
  DUMP_URL="${DUMP_URL//127.0.0.1/host.docker.internal}"

  if ! docker run --rm --add-host=host.docker.internal:host-gateway "$IMAGE"         pg_dump --no-owner --no-acl "$DUMP_URL" | gzip > "$DUMP"; then
    fail "pg_dump failed. If it mentions row-level security, BACKUP_DATABASE_URL is not a superuser — see the note above this line."
  fi
  printf '   %s\n' "$(du -h "$DUMP" | cut -f1) written"
fi

# A dump smaller than this is an error message, an empty schema, or a truncated
# transfer. Catching it here is the difference between a failed check and a failed
# restore six months from now.
MIN_BYTES=10240
SIZE=$(wc -c < "$DUMP")
[ "$SIZE" -ge "$MIN_BYTES" ] || fail "backup is only ${SIZE} bytes — that is not a database"

# ---------------------------------------------------------------------------
# 2. Restore into a container that shares nothing with anything.
# ---------------------------------------------------------------------------
step "Starting a scratch $IMAGE on port $SCRATCH_PORT"
docker rm -f "$SCRATCH_NAME" >/dev/null 2>&1 || true
docker run -d --name "$SCRATCH_NAME" \
  -e POSTGRES_PASSWORD="$SCRATCH_PASSWORD" \
  -e POSTGRES_DB=liveattendance \
  -p "127.0.0.1:$SCRATCH_PORT:5432" \
  "$IMAGE" >/dev/null

SCRATCH_URL="postgres://postgres:$SCRATCH_PASSWORD@127.0.0.1:$SCRATCH_PORT/liveattendance"

printf '   waiting for it to accept queries'
for _ in $(seq 1 60); do
  if psql "$SCRATCH_URL" -c 'SELECT 1' >/dev/null 2>&1; then break; fi
  printf '.'; sleep 1
done
printf '\n'
psql "$SCRATCH_URL" -c 'SELECT 1' >/dev/null 2>&1 || fail "scratch database never came up"

# ---------------------------------------------------------------------------
# THE ROLES COME FIRST, exactly as they do on a real restore.
#
# A dump references `liveattendance_owner`, `_app` and `_ro` in its policies and grants,
# and roles are CLUSTER-level objects — `pg_dump` of one database does not carry them.
# On a fresh machine the order is bootstrap.sql, then restore; a rehearsal that skips
# the first step is rehearsing something you will never do.
#
# NOLOGIN here, and only here: this container exists for ninety seconds and nothing
# should be able to connect to it as the application.
# ---------------------------------------------------------------------------
step "Creating the cluster roles the dump expects"
psql --quiet -v ON_ERROR_STOP=1 "$SCRATCH_URL" >/dev/null <<'SQL'
DO $$
BEGIN
  CREATE ROLE liveattendance_owner NOLOGIN;
  CREATE ROLE liveattendance_app   NOLOGIN;
  CREATE ROLE liveattendance_ro    NOLOGIN;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
SQL

step "Restoring"
# ON_ERROR_STOP so a broken dump fails here loudly rather than half-restoring quietly.
gunzip -c "$DUMP" | psql --quiet -v ON_ERROR_STOP=1 "$SCRATCH_URL" >/dev/null

# ---------------------------------------------------------------------------
# 3. Ask the restored database whether it is actually your database.
#
# This is the part `pg_restore` cannot do for you. Each check below has a failure mode
# that a "successful" restore still exhibits.
# ---------------------------------------------------------------------------
step "Checking what came back"

check() { # name, sql, condition-description, test
  local label="$1" sql="$2" want="$3"
  local got
  got=$(psql -tAX "$SCRATCH_URL" -c "$sql" 2>/dev/null || echo "ERROR")
  printf '   %-34s %s\n' "$label" "$got"
  [ "$got" != "ERROR" ] || fail "$label could not be read at all"
  [ "$got" -ge "$want" ] 2>/dev/null || fail "$label is $got, expected at least $want"
}

# The schema. A dump of the wrong database restores cleanly and has none of these.
check "tables"          "SELECT count(*) FROM pg_tables WHERE schemaname='public'"                        20
check "migrations applied" "SELECT count(*) FROM schema_migrations"                                       24

# THE ISOLATION BOUNDARY. RLS policies live in the dump; a restore that lost them comes
# up as a working database with every tenant able to read every other. Silent, and the
# single worst thing that can survive a restore.
check "RLS policies"    "SELECT count(*) FROM pg_policy"                                                  15
check "forced RLS"      "SELECT count(*) FROM pg_class WHERE relforcerowsecurity"                         10

# The data. Counts, not existence: a schema-only dump has the tables and no rows, which
# is exactly what a misconfigured --schema-only flag produces and nothing else catches.
check "companies"       "SELECT count(*) FROM companies"                                                   1
check "users"           "SELECT count(*) FROM users"                                                       1
check "attendance rows" "SELECT count(*) FROM attendance"                                                  1

# The directories are trigger-maintained. If they came back empty, sign-in is broken for
# everybody on the restored copy — which you want to discover here, not during an outage.
check "user_directory"  "SELECT count(*) FROM user_directory"                                              1
check "owner_directory" "SELECT count(*) FROM owner_directory"                                             1

step "Most recent attendance in the restored copy"
psql -tAX "$SCRATCH_URL" -c \
  "SELECT '   latest work_date: ' || COALESCE(max(work_date)::text, 'NONE') FROM attendance"

printf '\n  PASSED — this backup restores into a working database.\n'
printf '  Scratch container removed. Nothing in production was written to.\n\n'

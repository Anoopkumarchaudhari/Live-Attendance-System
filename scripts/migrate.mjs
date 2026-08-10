/**
 * The migration runner.
 *
 * WHY THIS EXISTS
 *
 * Migrations were being applied by hand with psql, which tracks nothing. The
 * development database ended up on 0003 while the code expected 0008, and the failure
 * was a 500 with `relation "owner_directory" does not exist` — at runtime, from a
 * route, long after the mistake.
 *
 * This records what has been applied, so "which migrations does this database have?"
 * has an answer, and running it twice is a no-op instead of a pile of errors.
 *
 *   node scripts/migrate.mjs          apply anything outstanding
 *   node scripts/migrate.mjs --status list applied and pending, change nothing
 *
 * Uses MIGRATION_DATABASE_URL — the owner role — never the API's role. The API role
 * cannot create tables, and that separation is the point.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(here, '..', 'apps', 'api', 'migrations');

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('MIGRATION_DATABASE_URL is not set. Run with: node --env-file=.env scripts/migrate.mjs');
  process.exit(1);
}

const statusOnly = process.argv.includes('--status');
/**
 * Adopts a database whose schema is already current — the case this project is in,
 * because migrations were applied by hand before this runner existed. Records every
 * file as applied WITHOUT executing it.
 *
 * Only ever correct when the schema genuinely matches the files. On a database that
 * is actually behind it would skip real changes, so it is opt-in and never automatic.
 */
const baseline = process.argv.includes('--baseline');
const client = new pg.Client({ connectionString: url });
await client.connect();

// Owned by the migration role, and deliberately not under RLS: it describes the
// schema itself, not any tenant's data.
await client.query(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    filename   text PRIMARY KEY,
    checksum   text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )
`);

const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
const { rows: applied } = await client.query('SELECT filename, checksum FROM schema_migrations');
const appliedBy = new Map(applied.map((r) => [r.filename, r.checksum]));

const pending = [];
for (const filename of files) {
  const sql = readFileSync(join(MIGRATIONS_DIR, filename), 'utf8');
  const checksum = createHash('sha256').update(sql).digest('hex').slice(0, 16);
  const previous = appliedBy.get(filename);

  if (previous === undefined) {
    pending.push({ filename, sql, checksum });
  } else if (previous !== checksum) {
    // Migrations are append-only. Editing one that has already run means this
    // database and a production database no longer have the same schema, and
    // nothing else will ever tell you.
    console.error(
      `\n${filename} has CHANGED since it was applied.\n` +
        `Migrations are append-only — add a new file instead of editing this one.\n`,
    );
    await client.end();
    process.exit(1);
  }
}

if (statusOnly) {
  for (const filename of files) {
    console.log(`  ${appliedBy.has(filename) ? 'applied' : 'PENDING'}  ${filename}`);
  }
  await client.end();
  process.exit(0);
}

if (baseline) {
  for (const migration of pending) {
    await client.query(
      `INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)
       ON CONFLICT (filename) DO NOTHING`,
      [migration.filename, migration.checksum],
    );
    console.log(`  recorded (not run)  ${migration.filename}`);
  }
  console.log(
    `\nBaselined ${pending.length} migration(s). Only do this when the schema is ` +
      `already current — nothing was executed.`,
  );
  await client.end();
  process.exit(0);
}

if (pending.length === 0) {
  console.log(`Schema is up to date (${files.length} migrations applied).`);
  await client.end();
  process.exit(0);
}

for (const migration of pending) {
  process.stdout.write(`applying ${migration.filename} … `);
  try {
    // Each migration already wraps itself in BEGIN/COMMIT. The bookkeeping row is
    // written in the same connection immediately after, so a failure leaves neither
    // the change nor the record of it.
    await client.query(migration.sql);
    await client.query(
      `INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)`,
      [migration.filename, migration.checksum],
    );
    console.log('ok');
  } catch (err) {
    /*
     * `err` is `unknown` — anything can be thrown — and reading `.message` off it
     * blindly is how this prints "FAILED / undefined" on the one path where the message
     * is the entire point. A migration fails against a real database, usually at 2am.
     *
     * `detail` is printed when the driver supplies one: for a DDL failure pg puts the
     * useful half there — which constraint, which column, which existing row — and the
     * `message` above it is often just "violates check constraint".
     */
    const reason = err instanceof Error ? err.message : String(err);
    const detail =
      err && typeof err === 'object' && 'detail' in err && err.detail
        ? `\n${String(err.detail)}`
        : '';

    console.error(`FAILED\n\n${reason}${detail}\n`);
    await client.end();
    process.exit(1);
  }
}

console.log(`\nApplied ${pending.length} migration(s).`);
await client.end();

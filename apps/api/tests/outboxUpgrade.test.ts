/**
 * THE BUG THIS FILE EXISTS FOR.
 *
 * The outbox gained a column, and the index over it was added to OUTBOX_SCHEMA beside
 * the others. That script runs first and unconditionally, and `CREATE TABLE IF NOT
 * EXISTS` does nothing to a table that already exists — so against a real, existing
 * outbox file the CREATE INDEX named a column that was not there yet, threw `no such
 * column`, and the API refused to start. Punches already queued in that file became
 * unreachable, which is the one failure the outbox exists to prevent.
 *
 * It passed every test and every fresh install. Tests open ':memory:' and installs
 * start empty, and in both the CREATE TABLE carries the column, so the index is fine.
 * The only way to catch it is to open a file in the OLD shape — which is what a deploy
 * does, and what this does.
 *
 * So these tests are about UPGRADING, not about the schema. Anything added to the
 * outbox from here has to survive being introduced to a file that predates it.
 */

import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openOutbox } from '../src/offline/sqlite.js';

let dir = '';
let path = '';

/** The outbox exactly as the build before `face_descriptor_hash` created it. */
const SCHEMA_BEFORE = `
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  role       TEXT NOT NULL,
  intent     TEXT NOT NULL,
  payload    TEXT NOT NULL,
  client_event_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  synced_at INTEGER
);
CREATE INDEX idx_outbox_pending ON outbox(status, next_attempt_at);
CREATE INDEX idx_outbox_company ON outbox(status, company_id);
`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'outbox-upgrade-'));
  path = join(dir, 'outbox.db');

  const old = new Database(path);
  old.exec(SCHEMA_BEFORE);
  // An undrained punch. This is the whole stake: the file is not a cache, it is the
  // only copy of attendance that has not reached PostgreSQL yet.
  old
    .prepare(
      `INSERT INTO outbox (company_id, user_id, role, intent, payload, client_event_id, created_at)
       VALUES ('c1', 'u1', 'employee', 'punch.record', '{"punchType":"in"}', 'event-1', 1)`,
    )
    .run();
  old.close();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('opening an outbox written by an older build', () => {
  it('does not throw', () => {
    // The regression itself: this threw `no such column: face_descriptor_hash`, and
    // the API exited before it ever listened.
    const db = openOutbox(path);
    db.close();
  });

  it('adds the column and its index', () => {
    const db = openOutbox(path);

    const columns = (db.pragma('table_info(outbox)') as { name: string }[]).map(
      (column) => column.name,
    );
    expect(columns).toContain('face_descriptor_hash');

    const index = db
      .prepare(
        `SELECT count(*) AS n FROM sqlite_master
          WHERE type = 'index' AND name = 'idx_outbox_face_replay'`,
      )
      .get() as { n: number };
    expect(index.n).toBe(1);

    db.close();
  });

  it('KEEPS the punches that had not drained yet', () => {
    const db = openOutbox(path);
    const row = db
      .prepare(`SELECT client_event_id, status FROM outbox WHERE client_event_id = 'event-1'`)
      .get() as { client_event_id: string; status: string } | undefined;

    // Recreating the table instead of altering it would lose this row, and with it
    // somebody's attendance. An upgrade path that drops data is not an upgrade path.
    expect(row?.client_event_id).toBe('event-1');
    expect(row?.status).toBe('pending');

    db.close();
  });

  it('is idempotent — opening it again is a no-op, not a second migration', () => {
    // Every restart re-runs this. An ALTER that fired twice would throw `duplicate
    // column`, which is the same outage with a different message.
    for (let i = 0; i < 3; i++) {
      const db = openOutbox(path);
      db.close();
    }

    const db = openOutbox(path);
    const columns = (db.pragma('table_info(outbox)') as { name: string }[]).filter(
      (column) => column.name === 'face_descriptor_hash',
    );
    expect(columns).toHaveLength(1);
    db.close();
  });

  it('still writes and reads the new column afterwards', () => {
    const db = openOutbox(path);
    db.prepare(
      `INSERT INTO outbox (company_id, user_id, role, intent, payload, client_event_id,
                           created_at, face_descriptor_hash)
       VALUES ('c1', 'u1', 'employee', 'punch.record', '{}', 'event-2', 2, 'abc123')`,
    ).run();

    const found = db
      .prepare(`SELECT 1 FROM outbox WHERE user_id = 'u1' AND face_descriptor_hash = 'abc123'`)
      .get();
    expect(found).toBeDefined();

    db.close();
  });
});

describe('a fresh outbox', () => {
  it('gets the column from CREATE TABLE and the index anyway', () => {
    // The path every new install takes. It was always fine; it is asserted here so
    // that moving the index out of OUTBOX_SCHEMA cannot silently drop it for them.
    const fresh = join(dir, 'fresh.db');
    const db = openOutbox(fresh);

    const columns = (db.pragma('table_info(outbox)') as { name: string }[]).map(
      (column) => column.name,
    );
    expect(columns).toContain('face_descriptor_hash');

    const index = db
      .prepare(
        `SELECT count(*) AS n FROM sqlite_master
          WHERE type = 'index' AND name = 'idx_outbox_face_replay'`,
      )
      .get() as { n: number };
    expect(index.n).toBe(1);

    db.close();
  });
});

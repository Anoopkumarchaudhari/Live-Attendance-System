/**
 * Phase 2 Definition of Done — the isolation test.
 *
 * CLAUDE.md: "Write this before anything else in Phase 3." Non-negotiable per §11.
 *
 * Runs against a real PostgreSQL 16 via Testcontainers, not a mock. RLS behaviour is
 * emergent from role ownership, FORCE, and permissive/restrictive composition — none
 * of which a fake reproduces.
 *
 * Three distinct connections, because the bug classes are different:
 *   superuser  — seeds fixtures; bypasses RLS unconditionally, which is the point
 *   owner      — ran the migrations and owns the tables; FORCE makes it subject to
 *                policies anyway (that is what FORCE is for)
 *   app        — what the API actually uses; every assertion below is about this one
 */

import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { Client, Pool, type PoolClient } from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { waitForPostgres } from './helpers/postgres.js';

const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');
const APP_PASSWORD = 'app_test_password';
const RO_PASSWORD = 'ro_test_password';

const TENANT_TABLES = [
  'users',
  'compensation',
  'attendance',
  'attendance_notes',
  'late_reasons',
  'announcements',
  'announcement_recipients',
  'announcement_reads',
  'punches',
  'leave_requests',
  'attendance_rules',
  'holidays',
  'payroll_snapshots',
  'audit_log',
  'refresh_sessions',
  'push_subscriptions',
  'activity_daily',
  'suspicious_punches',
  'notifications',
];

let container: StartedTestContainer;
let superuser: Client;
let appPool: Pool;

const companyA = { id: '', employee1: '', employee2: '', owner: '' };
const companyB = { id: '', employee1: '', owner: '' };

interface Ctx {
  companyId?: string;
  userId?: string;
  role?: string;
  today?: string;
}

/** Runs `fn` inside a transaction with the tenant GUCs set, exactly as withTenant does. */
async function withContext<T>(ctx: Ctx, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await appPool.connect();
  try {
    await client.query('BEGIN');
    // set_config(_, _, true) is the function form of SET LOCAL. The `true` is the
    // whole defence against a pooled connection carrying one tenant's context into
    // the next tenant's request. An unset key is passed as null so the GUC stays
    // unset, which is what the "no context at all" case needs.
    await client.query(
      `SELECT set_config('app.company_id', $1, true),
              set_config('app.user_id',    $2, true),
              set_config('app.role',       $3, true),
              set_config('app.today',      $4, true)`,
      [ctx.companyId ?? null, ctx.userId ?? null, ctx.role ?? null, ctx.today ?? null],
    );
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Asserts the statement is rejected by the database, and returns the SQLSTATE. */
async function expectRejected(ctx: Ctx, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await withContext(ctx, (c) => c.query(sql, params));
  } catch (e) {
    return (e as { code: string }).code;
  }
  throw new Error(`Expected rejection, but the statement succeeded:\n${sql}`);
}

beforeAll(async () => {
  container = await new GenericContainer('postgres:16')
    .withEnvironment({ POSTGRES_PASSWORD: 'postgres', POSTGRES_DB: 'liveattendance' })
    .withExposedPorts(5432)
    .withWaitStrategy(Wait.forListeningPorts())
    .start();

  const base = {
    host: container.getHost(),
    port: container.getMappedPort(5432),
    database: 'liveattendance',
  };

  const superuserConfig = { ...base, user: 'postgres', password: 'postgres' };
  // The port binds before the server answers queries, and initdb's temporary server
  // muddies every in-container check. See helpers/postgres.ts.
  await waitForPostgres(superuserConfig);

  superuser = new Client(superuserConfig);
  await superuser.connect();

  // Migrations run as liveattendance_owner in production. Here the superuser applies
  // them so the CREATE ROLE in 0002 succeeds, and ownership is transferred straight
  // after — a superuser-owned table would make the FORCE assertions vacuous.
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    await superuser.query(await readFile(join(MIGRATIONS_DIR, f), 'utf8'));
  }
  await superuser.query(`ALTER ROLE liveattendance_app PASSWORD '${APP_PASSWORD}'`);
  await superuser.query(`ALTER ROLE liveattendance_ro PASSWORD '${RO_PASSWORD}'`);
  await superuser.query(`
    DO $$ DECLARE t text;
    BEGIN
      FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public'
      LOOP EXECUTE format('ALTER TABLE %I OWNER TO liveattendance_owner', t); END LOOP;
    END $$;
  `);

  appPool = new Pool({ ...base, user: 'liveattendance_app', password: APP_PASSWORD, max: 5 });

  await seed();
}, 240_000);

afterAll(async () => {
  await appPool?.end();
  await superuser?.end();
  await container?.stop();
});

async function seed() {
  const mkCompany = async (code: string, name: string) => {
    const { rows } = await superuser.query(
      `INSERT INTO companies (company_code, name) VALUES ($1, $2) RETURNING id`,
      [code, name],
    );
    return rows[0].id as string;
  };

  const mkUser = async (companyId: string, email: string, role: 'owner' | 'employee') => {
    const { rows } = await superuser.query(
      `INSERT INTO users (company_id, email, name, password_hash, role, status)
       VALUES ($1, $2, $3, 'x', $4, 'approved') RETURNING id`,
      [companyId, email, email.split('@')[0], role],
    );
    return rows[0].id as string;
  };

  const mkDay = async (companyId: string, userId: string, workDate: string) => {
    const { rows } = await superuser.query(
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
       VALUES ($1, $2, $3, 'present', '{}'::jsonb) RETURNING id`,
      [companyId, userId, workDate],
    );
    await superuser.query(
      `INSERT INTO punches (company_id, attendance_id, user_id, punch_type,
                            punched_at, client_event_id)
       VALUES ($1, $2, $3, 'in', now(), gen_random_uuid())`,
      [companyId, rows[0].id, userId],
    );
  };

  // One compensation row per user, not per day. UNIQUE is (user_id, effective_from),
  // so seeding inside mkDay would silently give each employee one row per work date.
  const mkSalary = async (companyId: string, userId: string) =>
    superuser.query(
      `INSERT INTO compensation (company_id, user_id, monthly_salary, effective_from)
       VALUES ($1, $2, 30000, '2026-01-01')`,
      [companyId, userId],
    );

  companyA.id = await mkCompany('ALPHA-1234', 'Alpha Works');
  companyA.owner = await mkUser(companyA.id, 'owner@alpha.test', 'owner');
  companyA.employee1 = await mkUser(companyA.id, 'e1@alpha.test', 'employee');
  companyA.employee2 = await mkUser(companyA.id, 'e2@alpha.test', 'employee');

  companyB.id = await mkCompany('BETA-5678', 'Beta Works');
  companyB.owner = await mkUser(companyB.id, 'owner@beta.test', 'owner');
  companyB.employee1 = await mkUser(companyB.id, 'e1@beta.test', 'employee');

  /*
   * THREE DATES, AND THE SPREAD IS THE POINT since 0025 widened the correction window.
   *
   *   2026-07-29  today, as app.today below says
   *   2026-07-28  yesterday — INSIDE the window, and the day the whole overtime feature
   *               turns on: a check-out forgotten on Tuesday evening is discovered on
   *               Wednesday morning, and an owner who cannot touch it can fix nothing.
   *   2026-05-01  eighty-nine days back, comfortably OUTSIDE it — the assertions that
   *               the wall still exists need a day the window genuinely cannot reach,
   *               and "yesterday" stopped being one.
   */
  for (const u of [companyA.owner, companyA.employee1, companyA.employee2]) {
    await mkSalary(companyA.id, u);
    await mkDay(companyA.id, u, '2026-05-01');
    await mkDay(companyA.id, u, '2026-07-28');
    await mkDay(companyA.id, u, '2026-07-29');
  }
  for (const u of [companyB.owner, companyB.employee1]) {
    await mkSalary(companyB.id, u);
    await mkDay(companyB.id, u, '2026-07-29');
  }
}

// Both are functions, deliberately. The company ids do not exist until seed() runs
// inside beforeAll, and a const object literal here would capture the empty string —
// which RLS answers with zero rows rather than an error, so every assertion would
// "pass" by finding nothing.
const asOwnerA = (): Ctx => ({ companyId: companyA.id, role: 'owner', today: '2026-07-29' });
const asEmployeeA = (): Ctx => ({
  companyId: companyA.id,
  userId: companyA.employee1,
  role: 'employee',
  today: '2026-07-29',
});

// ---------------------------------------------------------------------------

describe('the connection itself', () => {
  it('is neither superuser nor BYPASSRLS', async () => {
    const { rows } = await appPool.query(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('does not own any tenant table', async () => {
    const { rows } = await appPool.query(
      `SELECT tablename FROM pg_tables
        WHERE schemaname = 'public' AND tableowner = current_user`,
    );
    expect(rows).toHaveLength(0);
  });

  it('has ENABLE and FORCE row security on every tenant table', async () => {
    const { rows } = await appPool.query(
      `SELECT relname FROM pg_class
        WHERE relname = ANY($1)
          AND (relrowsecurity IS NOT TRUE OR relforcerowsecurity IS NOT TRUE)`,
      [TENANT_TABLES],
    );
    expect(rows.map((r) => r.relname)).toEqual([]);
  });

  it('has at least one policy on every tenant table', async () => {
    const { rows } = await appPool.query(
      `SELECT c.relname FROM pg_class c
        WHERE c.relname = ANY($1)
          AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)`,
      [TENANT_TABLES],
    );
    expect(rows.map((r) => r.relname)).toEqual([]);
  });
});

describe('tenant isolation', () => {
  it('scopes bare counts to company A — no WHERE clause anywhere', async () => {
    const counts = await withContext(asOwnerA(), async (c) => ({
      users: Number((await c.query('SELECT count(*) FROM users')).rows[0].count),
      attendance: Number((await c.query('SELECT count(*) FROM attendance')).rows[0].count),
      punches: Number((await c.query('SELECT count(*) FROM punches')).rows[0].count),
    }));
    // Nine: three people, three days each — see the note in seed() on why there are
    // three dates rather than two.
    expect(counts).toEqual({ users: 3, attendance: 9, punches: 9 });
  });

  it('rejects an INSERT carrying company B while scoped to company A', async () => {
    const code = await expectRejected(
      asOwnerA(),
      `INSERT INTO attendance (company_id, user_id, work_date, day_status, rules_snapshot)
       VALUES ($1, $2, '2026-07-30', 'present', '{}'::jsonb)`,
      [companyB.id, companyB.employee1],
    );
    expect(code).toBe('42501'); // insufficient_privilege — the WITH CHECK predicate
  });

  it('cannot reach company B rows by explicit id', async () => {
    const rows = await withContext(
      asOwnerA(),
      async (c) => (await c.query('SELECT id FROM users WHERE id = $1', [companyB.employee1])).rows,
    );
    expect(rows).toHaveLength(0);
  });

  it('returns zero rows from every tenant table with no context set', async () => {
    const counts = await withContext({}, async (c) => {
      const out: Record<string, number> = {};
      for (const t of TENANT_TABLES) {
        out[t] = Number((await c.query(`SELECT count(*) AS count FROM ${t}`)).rows[0].count);
      }
      return out;
    });
    expect(Object.entries(counts).filter(([, n]) => n !== 0)).toEqual([]);
  });

  it('does not carry context across a released connection', async () => {
    // The whole reason set_config's third argument is `true`. Looping makes it
    // near-certain the pool hands back a connection that previously served company A.
    await withContext(asOwnerA(), (c) => c.query('SELECT count(*) FROM attendance'));
    for (let i = 0; i < 10; i++) {
      const n = await withContext({}, async (c) =>
        Number((await c.query('SELECT count(*) AS count FROM attendance')).rows[0].count),
      );
      expect(n).toBe(0);
    }
  });
});

describe('second layer — an employee sees only themselves', () => {
  // These are the assertions that fail if the policies are PERMISSIVE, because
  // tenant_isolation is FOR ALL and permissive policies are ORed together. They
  // pass only with AS RESTRICTIVE.

  it('scopes attendance to the employee, not the company', async () => {
    const rows = await withContext(
      asEmployeeA(),
      async (c) => (await c.query('SELECT user_id FROM attendance')).rows,
    );
    expect(rows).toHaveLength(3); // their own three days, not the company's nine
    expect(new Set(rows.map((r) => r.user_id))).toEqual(new Set([companyA.employee1]));
  });

  it('scopes compensation to the employee', async () => {
    const rows = await withContext(
      asEmployeeA(),
      async (c) => (await c.query('SELECT user_id, monthly_salary FROM compensation')).rows,
    );
    expect(rows).toHaveLength(1); // their own row, not the company's five
    expect(rows[0].user_id).toBe(companyA.employee1);
  });

  it('scopes punches to the employee', async () => {
    const rows = await withContext(
      asEmployeeA(),
      async (c) => (await c.query('SELECT user_id FROM punches')).rows,
    );
    expect(new Set(rows.map((r) => r.user_id))).toEqual(new Set([companyA.employee1]));
  });

  it('hides a colleague even when named explicitly', async () => {
    const rows = await withContext(
      asEmployeeA(),
      async (c) =>
        (await c.query('SELECT id FROM attendance WHERE user_id = $1', [companyA.employee2])).rows,
    );
    expect(rows).toHaveLength(0);
  });

  it('still shows the owner the whole company', async () => {
    const n = await withContext(asOwnerA(), async (c) =>
      Number((await c.query('SELECT count(*) AS count FROM attendance')).rows[0].count),
    );
    expect(n).toBe(9);
  });
});

describe('attendance edits are owner-only and inside the correction window', () => {
  it("lets the owner edit today's row", async () => {
    const n = await withContext(
      asOwnerA(),
      async (c) =>
        (await c.query(`UPDATE attendance SET worked_minutes = 500 WHERE work_date = '2026-07-29'`))
          .rowCount,
    );
    expect(n).toBe(3);
  });

  /**
   * YESTERDAY IS NOW EDITABLE, AND THAT IS A DELIBERATE REVERSAL.
   *
   * This asserted zero until 0025, because edit_today_only meant exactly today. That rule
   * turned out to be unworkable for the case it most needed to cover: somebody who forgets
   * to press CHECK OUT on Tuesday evening is discovered on WEDNESDAY MORNING, at which
   * point the row was frozen at the database level — the owner could see the broken day,
   * know what it should say, and have no way at all to fix it.
   *
   * The window replaced the wall. What has NOT changed is that a correction is signed:
   * every one still writes who, when, from, to and why.
   */
  it("lets the owner correct yesterday's row — the day the window exists for", async () => {
    const n = await withContext(
      asOwnerA(),
      async (c) =>
        (await c.query(`UPDATE attendance SET worked_minutes = 500 WHERE work_date = '2026-07-28'`))
          .rowCount,
    );
    expect(n).toBe(3);
  });

  it('refuses a day older than the window — at the database, not the UI', async () => {
    const n = await withContext(
      asOwnerA(),
      async (c) =>
        (await c.query(`UPDATE attendance SET worked_minutes = 500 WHERE work_date = '2026-05-01'`))
          .rowCount,
    );
    expect(n).toBe(0);
  });

  // The two halves of edit_recent_only fail differently, and both matter.
  //
  // USING filters which rows the UPDATE can even see, so a statement targeting a day
  // outside the window matches nothing and reports zero rows rather than raising. Silent,
  // but the row is untouched — which is the property being asserted.
  it('cannot drag a row from outside the window into it: USING matches nothing', async () => {
    const n = await withContext(
      asOwnerA(),
      async (c) =>
        (
          await c.query(
            `UPDATE attendance SET work_date = '2026-07-30' WHERE work_date = '2026-05-01'`,
          )
        ).rowCount,
    );
    expect(n).toBe(0);

    const stillThere = await withContext(asOwnerA(), async (c) =>
      Number(
        (await c.query(`SELECT count(*) AS count FROM attendance WHERE work_date = '2026-05-01'`))
          .rows[0].count,
      ),
    );
    expect(stillThere).toBe(3);
  });

  // WITH CHECK tests the row AFTER the update, so pushing today's row out of the window
  // — the way an owner could otherwise park an edited row somewhere nothing can reach it
  // again — is rejected outright.
  it("cannot push today's row out of the window: WITH CHECK rejects", async () => {
    const code = await expectRejected(
      asOwnerA(),
      `UPDATE attendance SET work_date = '2026-05-02' WHERE work_date = '2026-07-29'`,
    );
    expect(code).toBe('42501');
  });

  it('refuses an employee editing their own row', async () => {
    const n = await withContext(
      asEmployeeA(),
      async (c) =>
        (await c.query(`UPDATE attendance SET worked_minutes = 999 WHERE work_date = '2026-07-29'`))
          .rowCount,
    );
    expect(n).toBe(0);
  });

  it('refuses to delete historic attendance', async () => {
    const n = await withContext(
      asOwnerA(),
      async (c) => (await c.query(`DELETE FROM attendance WHERE work_date = '2026-07-28'`)).rowCount,
    );
    expect(n).toBe(0);
  });

  it('refuses to delete punches at all', async () => {
    const n = await withContext(
      asOwnerA(),
      async (c) => (await c.query('DELETE FROM punches')).rowCount,
    );
    expect(n).toBe(0);
  });
});

/**
 * attendance_notes — an explanation of a day, on any date.
 *
 * THE WHOLE REASON IT IS ITS OWN TABLE. A reason has to be writable weeks after the
 * fact, and every write to `attendance` is bound to today by edit_today_only. Putting
 * it in a column would have meant weakening that policy or writing as 'system'; putting
 * it here means an UPDATE cannot express a change to a punch time, because there is no
 * such column on it. These tests assert both directions of that trade.
 */
describe('the reason on a day', () => {
  /** Yesterday's row, which is exactly the case a note has to reach and an edit must not. */
  async function historicDay(): Promise<string> {
    const { rows } = await superuser.query(
      `SELECT id FROM attendance
        WHERE company_id = $1 AND user_id = $2 AND work_date = '2026-07-28'`,
      [companyA.id, companyA.employee1],
    );
    return rows[0].id as string;
  }

  it('lets the owner explain a day that is NOT today', async () => {
    const id = await historicDay();
    const n = await withContext(
      asOwnerA(),
      async (c) =>
        (
          await c.query(
            `INSERT INTO attendance_notes (company_id, attendance_id, user_id, reason, written_by)
             VALUES ($1, $2, $3, 'Half day — dentist', $4)`,
            [companyA.id, id, companyA.employee1, companyA.owner],
          )
        ).rowCount,
    );
    expect(n).toBe(1);
  });

  it('refuses an employee writing one about themselves', async () => {
    const id = await historicDay();
    // 42501 — owner_writes rejects it outright rather than filtering it to nothing.
    // Without this an employee could file "approved by management" against their own
    // absence and have the payroll register print it as the company's words.
    const code = await expectRejected(
      asEmployeeA(),
      `INSERT INTO attendance_notes (company_id, attendance_id, user_id, reason, written_by)
       VALUES ($1, $2, $3, 'Approved by management', $3)`,
      [companyA.id, id, companyA.employee1],
    );
    expect(code).toBe('42501');
  });

  it('refuses an employee editing or removing the one written about them', async () => {
    const edited = await withContext(
      asEmployeeA(),
      async (c) => (await c.query(`UPDATE attendance_notes SET reason = 'Nicer wording'`)).rowCount,
    );
    expect(edited).toBe(0);

    const removed = await withContext(
      asEmployeeA(),
      async (c) => (await c.query('DELETE FROM attendance_notes')).rowCount,
    );
    expect(removed).toBe(0);
  });

  it('lets an employee READ the one written about them, and no one else’s', async () => {
    const id = await historicDay();
    await superuser.query(
      `INSERT INTO attendance_notes (company_id, attendance_id, user_id, reason, written_by)
       SELECT $1, a.id, a.user_id, 'About employee two', $2
         FROM attendance a
        WHERE a.company_id = $1 AND a.user_id = $3 AND a.work_date = '2026-07-28'`,
      [companyA.id, companyA.owner, companyA.employee2],
    );

    const mine = await withContext(asEmployeeA(), async (c) =>
      (await c.query('SELECT attendance_id, user_id FROM attendance_notes')).rows,
    );
    // A reason recorded against somebody's pay is theirs to read. A colleague's is not.
    expect(mine).toHaveLength(1);
    expect(mine[0].attendance_id).toBe(id);
    expect(mine[0].user_id).toBe(companyA.employee1);
  });

  it('does not leak across companies', async () => {
    const seen = await withContext(
      { companyId: companyB.id, role: 'owner', today: '2026-07-29' },
      async (c) => Number((await c.query('SELECT count(*) AS count FROM attendance_notes')).rows[0].count),
    );
    expect(seen).toBe(0);
  });

  /**
   * THE POINT. A note can be written about ANY day, however old; retiming one is still
   * bounded by the correction window. If this ever fails, the notes feature has quietly
   * become a way around edit_recent_only.
   *
   * The date moved from yesterday to 2026-05-01 when 0025 widened that window — yesterday
   * is now legitimately correctable, so it stopped being able to prove anything here. The
   * guarantee is unchanged; only the day far enough back to demonstrate it has moved.
   */
  it('has not made an out-of-window day editable', async () => {
    const n = await withContext(
      asOwnerA(),
      async (c) =>
        (await c.query(`UPDATE attendance SET worked_minutes = 123 WHERE work_date = '2026-05-01'`))
          .rowCount,
    );
    expect(n).toBe(0);
  });
});

/**
 * late_reasons — the employee's own account of arriving late.
 *
 * The mirror image of the table above, and the pair only works if each keeps to its own
 * side: attendance_notes is written by the owner about any day, this is written by the
 * employee about today. Every assertion here is one half of "these two sentences can
 * never be mistaken for each other".
 */
describe('the reason an employee gives for being late', () => {
  const dayOf = async (userId: string, workDate: string): Promise<string> => {
    const { rows } = await superuser.query(
      `SELECT id FROM attendance
        WHERE company_id = $1 AND user_id = $2 AND work_date = $3`,
      [companyA.id, userId, workDate],
    );
    return rows[0].id as string;
  };

  const write = (
    ctx: Ctx,
    attendanceId: string,
    userId: string,
    workDate: string,
    reason = 'Held up in traffic',
  ) =>
    withContext(
      ctx,
      async (c) =>
        (
          await c.query(
            `INSERT INTO late_reasons (company_id, attendance_id, user_id, work_date, reason)
             VALUES ($1, $2, $3, $4, $5)`,
            [companyA.id, attendanceId, userId, workDate, reason],
          )
        ).rowCount,
    );

  it('lets somebody explain their own arrival TODAY', async () => {
    const id = await dayOf(companyA.employee1, '2026-07-29');
    expect(await write(asEmployeeA(), id, companyA.employee1, '2026-07-29')).toBe(1);
  });

  it('refuses one written about a colleague', async () => {
    // The reason the policy names app_user_id() rather than trusting the route: an
    // explanation somebody else typed against your day is not your account of it.
    const id = await dayOf(companyA.employee2, '2026-07-29');
    const code = await expectRejected(
      asEmployeeA(),
      `INSERT INTO late_reasons (company_id, attendance_id, user_id, work_date, reason)
       VALUES ($1, $2, $3, '2026-07-29', 'They were with me')`,
      [companyA.id, id, companyA.employee2],
    );
    expect(code).toBe('42501');
  });

  it('refuses one backdated to yesterday', async () => {
    /*
     * THE WINDOW, and the whole reason this table has a work_date column. A reason
     * typed a day later is a reconstruction — and one that could be written weeks after
     * a payroll dispute started is worth nothing as evidence of anything.
     */
    const id = await dayOf(companyA.employee1, '2026-07-28');
    const code = await expectRejected(
      asEmployeeA(),
      `INSERT INTO late_reasons (company_id, attendance_id, user_id, work_date, reason)
       VALUES ($1, $2, $3, '2026-07-28', 'Remembered a week later')`,
      [companyA.id, id, companyA.employee1],
    );
    expect(code).toBe('42501');
  });

  it('lets the author fix the wording today, and only today', async () => {
    const today = await withContext(
      asEmployeeA(),
      async (c) =>
        (
          await c.query(
            `UPDATE late_reasons SET reason = 'Held up in traffic on the bypass'
              WHERE work_date = '2026-07-29'`,
          )
        ).rowCount,
    );
    expect(today).toBe(1);

    // Yesterday's, seeded past the policy so the UPDATE has something to fail against.
    const id = await dayOf(companyA.employee1, '2026-07-28');
    await superuser.query(
      `INSERT INTO late_reasons (company_id, attendance_id, user_id, work_date, reason)
       VALUES ($1, $2, $3, '2026-07-28', 'What they said yesterday')`,
      [companyA.id, id, companyA.employee1],
    );

    const older = await withContext(
      asEmployeeA(),
      async (c) =>
        (
          await c.query(
            `UPDATE late_reasons SET reason = 'A better story' WHERE work_date = '2026-07-28'`,
          )
        ).rowCount,
    );
    expect(older, "yesterday's account is not revisable").toBe(0);
  });

  it('lets the drain write one for a punch that queued yesterday', async () => {
    /*
     * INVARIANT 3. A punch is durable in SQLite before its response returns and reaches
     * PostgreSQL when the drain runs, which may be the next day — so the system branch
     * cannot be held to app.today. Without this, an outage would silently drop the
     * explanation and keep the half day.
     */
    const id = await dayOf(companyA.employee2, '2026-07-28');
    const n = await write(
      { companyId: companyA.id, role: 'system' },
      id,
      companyA.employee2,
      '2026-07-28',
      'Queued in a basement, drained the next morning',
    );
    expect(n).toBe(1);
  });

  it('is readable by the employer — that is the point of collecting it', async () => {
    const seen = await withContext(
      asOwnerA(),
      async (c) => (await c.query('SELECT user_id FROM late_reasons')).rows,
    );
    // Everybody's, because the owner is who acts on them.
    expect(seen.length).toBeGreaterThan(1);
  });

  it('cannot be rewritten or removed by the employer', async () => {
    /*
     * The guarantee that makes the attribution worth printing. An employer who could
     * edit these could put words in somebody's mouth and sign them with their name;
     * one who could delete them could make an inconvenient explanation disappear before
     * payroll. Their own answer goes in attendance_notes, beside it and signed.
     */
    const edited = await withContext(
      asOwnerA(),
      async (c) =>
        (await c.query(`UPDATE late_reasons SET reason = 'Overslept'`)).rowCount,
    );
    expect(edited).toBe(0);

    expect(await expectRejected(asOwnerA(), 'DELETE FROM late_reasons')).toBe('42501');
  });

  /**
   * THE SAME REFUSAL, WITH THE PRIVILEGE PRESENT — and this is the test that has to
   * exist rather than the one above.
   *
   * This harness applies migrations as its own superuser, so the DEFAULT PRIVILEGES
   * 0002 attached to liveattendance_owner never fire and the app role genuinely has no
   * DELETE here. Production creates these tables AS that owner, so it gets all four
   * privileges the moment the table exists. 0016 mistook "I did not grant DELETE" for
   * "DELETE is not granted", the assertion above passed on the harness's grant state,
   * and an employee could delete their own reason on every real database.
   *
   * So the grant is put back for the length of this test, which is the shape production
   * actually has, and what is asserted is the layer that holds either way: the
   * `no_delete` policy added in 0017. Restored in `finally` — leaving the app role
   * holding DELETE would quietly weaken every test after this one.
   */
  it('still refuses when the privilege IS granted, the way production has it', async () => {
    await superuser.query('GRANT DELETE ON late_reasons TO liveattendance_app');
    try {
      const removed = await withContext(
        asEmployeeA(),
        async (c) => (await c.query(`DELETE FROM late_reasons`)).rowCount,
      );
      // No error now — the privilege is there. USING (false) matches no row, so the
      // statement succeeds and takes nothing with it.
      expect(removed, 'no_delete must match zero rows for anybody').toBe(0);

      const asOwner = await withContext(
        asOwnerA(),
        async (c) => (await c.query(`DELETE FROM late_reasons`)).rowCount,
      );
      expect(asOwner).toBe(0);

      // Including the drain's context, which writes these and has never removed one.
      const asSystem = await withContext(
        { companyId: companyA.id, role: 'system' },
        async (c) => (await c.query(`DELETE FROM late_reasons`)).rowCount,
      );
      expect(asSystem).toBe(0);
    } finally {
      await superuser.query('REVOKE DELETE ON late_reasons FROM liveattendance_app');
    }
  });

  it('shows an employee their own and nobody else’s', async () => {
    const mine = await withContext(
      asEmployeeA(),
      async (c) => (await c.query('SELECT user_id FROM late_reasons')).rows,
    );
    expect(mine.every((row) => row.user_id === companyA.employee1)).toBe(true);
  });

  it('does not leak across companies', async () => {
    const seen = await withContext(
      { companyId: companyB.id, role: 'owner', today: '2026-07-29' },
      async (c) =>
        Number((await c.query('SELECT count(*) AS count FROM late_reasons')).rows[0].count),
    );
    expect(seen).toBe(0);
  });
});

/**
 * The noticeboard — and the one policy the whole feature rests on.
 *
 * A read receipt persuades the OWNER. So the interesting question is not whether an
 * employee can forge one about themselves — that is harmless, they are asserting a thing
 * about their own reading — but whether the person who benefits can write it for them.
 * `self_marks` says no, and if it ever stops saying no, "seen by 12 of 12" becomes a
 * sentence an owner can type.
 */
describe('announcements and their receipts', () => {
  let toEveryone = '';
  let toEmployeeTwo = '';

  beforeAll(async () => {
    const { rows: all } = await superuser.query(
      `INSERT INTO announcements (company_id, title, body, audience, starts_on, ends_on, written_by)
       VALUES ($1, 'Everyone', 'Body', 'everyone', '2026-07-28', '2026-08-30', $2)
       RETURNING id`,
      [companyA.id, companyA.owner],
    );
    toEveryone = all[0].id as string;

    const { rows: some } = await superuser.query(
      `INSERT INTO announcements (company_id, title, body, audience, starts_on, ends_on, written_by)
       VALUES ($1, 'For employee two', 'Body', 'chosen', '2026-07-28', '2026-08-30', $2)
       RETURNING id`,
      [companyA.id, companyA.owner],
    );
    toEmployeeTwo = some[0].id as string;

    await superuser.query(
      `INSERT INTO announcement_recipients (company_id, announcement_id, user_id)
       VALUES ($1, $2, $3)`,
      [companyA.id, toEmployeeTwo, companyA.employee2],
    );

    // Company B gets one too, so "does not leak" has something to leak.
    await superuser.query(
      `INSERT INTO announcements (company_id, title, body, audience, starts_on, ends_on, written_by)
       VALUES ($1, 'Beta only', 'Body', 'everyone', '2026-07-28', '2026-08-30', $2)`,
      [companyB.id, companyB.owner],
    );
  });

  it('shows a company-wide notice to an employee', async () => {
    const seen = await withContext(
      asEmployeeA(),
      async (c) => (await c.query('SELECT id FROM announcements')).rows,
    );
    expect(seen.map((r) => r.id)).toContain(toEveryone);
  });

  it('HIDES one addressed to somebody else', async () => {
    /*
     * The `visible_to_me` policy, which is the whole of "pick individual people". A
     * notice naming three people is usually ABOUT those three people, so this is not a
     * tidiness rule — it is the difference between a targeted notice and a public one.
     */
    const seen = await withContext(
      asEmployeeA(),
      async (c) => (await c.query('SELECT id FROM announcements')).rows,
    );
    expect(seen.map((r) => r.id)).not.toContain(toEmployeeTwo);
  });

  it('shows it to the person it names', async () => {
    const seen = await withContext(
      {
        companyId: companyA.id,
        userId: companyA.employee2,
        role: 'employee',
        today: '2026-07-29',
      },
      async (c) => (await c.query('SELECT id FROM announcements')).rows,
    );
    expect(seen.map((r) => r.id)).toContain(toEmployeeTwo);
  });

  it('does not let an employee post one', async () => {
    const code = await expectRejected(
      asEmployeeA(),
      `INSERT INTO announcements (company_id, title, body, audience, starts_on, ends_on, written_by)
       VALUES ($1, 'A day off for everyone', 'Signed, management.', 'everyone',
               '2026-07-29', '2026-07-30', $2)`,
      [companyA.id, companyA.employee1],
    );
    expect(code).toBe('42501');
  });

  it('does not let an employee edit or withdraw one', async () => {
    /*
     * ZERO ROWS, NOT AN ERROR — and the difference is worth stating, because both
     * shapes appear in this file and picking the wrong assertion writes a test that
     * passes for the wrong reason.
     *
     * A RESTRICTIVE policy's USING clause FILTERS: the statement runs, matches nothing,
     * and reports success having changed nothing. A missing PRIVILEGE raises 42501
     * before any row is considered — which is what `late_reasons` does, because 0017
     * revoked DELETE outright there.
     *
     * Here the guarantee is the policy, so the honest assertion is that nothing moved.
     */
    const edited = await withContext(
      asEmployeeA(),
      async (c) => (await c.query(`UPDATE announcements SET title = 'Cancelled'`)).rowCount,
    );
    expect(edited).toBe(0);

    const withdrawn = await withContext(
      asEmployeeA(),
      async (c) => (await c.query('DELETE FROM announcements')).rowCount,
    );
    expect(withdrawn, 'an employee must not be able to take a notice down').toBe(0);

    // And the notices are still there afterwards — a rowCount of 0 would also be what a
    // DELETE against an empty table reports.
    const survivors = await withContext(
      asOwnerA(),
      async (c) => Number((await c.query('SELECT count(*) AS count FROM announcements')).rows[0].count),
    );
    expect(survivors).toBeGreaterThan(0);
  });

  it('lets a reader record their OWN receipt', async () => {
    const n = await withContext(
      asEmployeeA(),
      async (c) =>
        (
          await c.query(
            `INSERT INTO announcement_reads (company_id, announcement_id, user_id)
             VALUES ($1, $2, $3)`,
            [companyA.id, toEveryone, companyA.employee1],
          )
        ).rowCount,
    );
    expect(n).toBe(1);
  });

  /**
   * THE ONE THAT MATTERS.
   *
   * An owner who could insert here could produce "seen by 12 of 12" for a notice nobody
   * opened, and then use it in the argument the receipts exist to settle. Everything
   * else in this feature is a convenience; this is the reason the number is worth
   * printing at all.
   */
  it('REFUSES AN OWNER WRITING A RECEIPT FOR SOMEBODY ELSE', async () => {
    const code = await expectRejected(
      asOwnerA(),
      `INSERT INTO announcement_reads (company_id, announcement_id, user_id)
       VALUES ($1, $2, $3)`,
      [companyA.id, toEveryone, companyA.employee2],
    );
    expect(code).toBe('42501');
  });

  it('refuses an employee writing one for a colleague', async () => {
    // The same rule from the other side: a receipt is a statement about the person
    // named on it, and only that person may make it.
    const code = await expectRejected(
      asEmployeeA(),
      `INSERT INTO announcement_reads (company_id, announcement_id, user_id)
       VALUES ($1, $2, $3)`,
      [companyA.id, toEveryone, companyA.employee2],
    );
    expect(code).toBe('42501');
  });

  it('lets the owner READ the receipts — that is what they are for', async () => {
    const seen = await withContext(
      asOwnerA(),
      async (c) => (await c.query('SELECT user_id FROM announcement_reads')).rows,
    );
    expect(seen.length).toBeGreaterThan(0);
  });

  it('shows an employee only their own receipts', async () => {
    const mine = await withContext(
      asEmployeeA(),
      async (c) => (await c.query('SELECT user_id FROM announcement_reads')).rows,
    );
    expect(mine.every((row) => row.user_id === companyA.employee1)).toBe(true);
  });

  it('lets the owner clear them — that is what an edit does', async () => {
    /*
     * The reset behind "editing resets the receipts". Owner-only: an employee who could
     * delete their own would be able to un-read a notice, and a receipt its subject can
     * withdraw is not evidence of anything.
     */
    const byEmployee = await withContext(
      asEmployeeA(),
      async (c) => (await c.query('DELETE FROM announcement_reads')).rowCount,
    );
    expect(byEmployee).toBe(0);

    const byOwner = await withContext(
      asOwnerA(),
      async (c) =>
        (await c.query('DELETE FROM announcement_reads WHERE announcement_id = $1', [toEveryone]))
          .rowCount,
    );
    expect(byOwner).toBeGreaterThan(0);
  });

  it('does not leak across companies', async () => {
    const seen = await withContext(
      { companyId: companyB.id, role: 'owner', today: '2026-07-29' },
      async (c) =>
        Number((await c.query('SELECT count(*) AS count FROM announcements')).rows[0].count),
    );
    // Company B has exactly its own one, and cannot see either of A's.
    expect(seen).toBe(1);
  });
});

describe('append-only guarantees', () => {
  it('cannot UPDATE or DELETE audit_log', async () => {
    expect(await expectRejected(asOwnerA(), 'UPDATE audit_log SET action = $1', ['x'])).toBe(
      '42501',
    );
    expect(await expectRejected(asOwnerA(), 'DELETE FROM audit_log')).toBe('42501');
  });

  it('cannot UPDATE a configured salary or DELETE compensation — a raise appends a row', async () => {
    /*
     * DELETE is still revoked outright: nothing in the product ever removes a pay
     * record, and §5.4's segment splitting reads the old rows.
     *
     * UPDATE is granted since 0010 but fenced by a RESTRICTIVE `monthly_salary IS NULL`
     * policy, so only the placeholder written at approval can be filled in — without
     * it an owner could not pay somebody on the day they hired them. A row that
     * already carries a salary is not visible to an UPDATE at all, so the statement
     * succeeds and changes nothing. That is the same guarantee, enforced one layer up.
     */
    expect(await expectRejected(asOwnerA(), 'DELETE FROM compensation')).toBe('42501');

    const touched = await withContext(
      asOwnerA(),
      async (c) =>
        (
          await c.query(
            'UPDATE compensation SET monthly_salary = 1 WHERE monthly_salary IS NOT NULL',
          )
        ).rowCount,
    );
    expect(touched, 'a configured salary must be untouchable').toBe(0);
  });

  it('refuses an employee inserting their own compensation', async () => {
    const code = await expectRejected(
      asEmployeeA(),
      `INSERT INTO compensation (company_id, user_id, monthly_salary, effective_from)
       VALUES ($1, $2, 999999, '2026-08-01')`,
      [companyA.id, companyA.employee1],
    );
    expect(code).toBe('42501');
  });
});

describe('malformed context fails closed', () => {
  it('treats an empty app.company_id as no context, not a cast error', async () => {
    // Without nullif() in app_company_id(), ''::uuid raises 22P02 and takes the
    // request down with a 500 instead of denying it with zero rows.
    const n = await withContext({ companyId: '' }, async (c) =>
      Number((await c.query('SELECT count(*) AS count FROM attendance')).rows[0].count),
    );
    expect(n).toBe(0);
  });

  it('treats an unset app.role as not-owner', async () => {
    const n = await withContext(
      { companyId: companyA.id, userId: companyA.employee1, today: '2026-07-29' },
      async (c) =>
        (await c.query(`UPDATE attendance SET worked_minutes = 1 WHERE work_date = '2026-07-29'`))
          .rowCount,
    );
    expect(n).toBe(0);
  });
});

describe('the developer console role', () => {
  it('cannot SELECT from attendance, punches or compensation', async () => {
    const ro = new Client({
      host: container.getHost(),
      port: container.getMappedPort(5432),
      database: 'liveattendance',
      user: 'liveattendance_ro',
      password: RO_PASSWORD,
    });
    await ro.connect();
    try {
      for (const t of ['attendance', 'punches', 'compensation']) {
        await expect(ro.query(`SELECT 1 FROM ${t} LIMIT 1`)).rejects.toMatchObject({
          code: '42501',
        });
      }
      // It must still be able to do its actual job: list tenants.
      await expect(ro.query('SELECT count(*) FROM companies')).resolves.toBeTruthy();
      await expect(ro.query('SELECT name, email FROM users LIMIT 1')).resolves.toBeTruthy();
    } finally {
      await ro.end();
    }
  });

  it('cannot read the password hash even though it can read users', async () => {
    const ro = new Client({
      host: container.getHost(),
      port: container.getMappedPort(5432),
      database: 'liveattendance',
      user: 'liveattendance_ro',
      password: RO_PASSWORD,
    });
    await ro.connect();
    try {
      await expect(ro.query('SELECT password_hash FROM users LIMIT 1')).rejects.toMatchObject({
        code: '42501',
      });
      await expect(ro.query('SELECT aadhaar_cipher FROM users LIMIT 1')).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await ro.end();
    }
  });
});

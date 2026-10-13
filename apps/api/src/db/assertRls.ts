import type { Pool } from 'pg';

/**
 * Boot guard (CLAUDE.md §2.4). Runs at server start and exits 1 on any failure.
 *
 * RLS is not a switch that stays on. A migration that adds a table and forgets a
 * policy, a role granted BYPASSRLS during a debugging session, an ALTER TABLE OWNER
 * during a restore — each silently turns a multi-tenant database into a single shared
 * one, and none of them raise an error at runtime. They surface as one company seeing
 * another's payroll.
 *
 * There is no partial pass. A process that boots with isolation broken is worse than
 * one that does not boot.
 */

export const TENANT_TABLES = [
  'users',
  'compensation',
  'attendance',
  'punches',
  'leave_requests',
  'attendance_rules',
  'holidays',
  'payroll_snapshots',
  'audit_log',
  'refresh_sessions',
  /*
   * Push subscriptions hold a handle on a named person's personal phone, and the policy
   * on them is NARROWER than anything above — not even the company owner may read the
   * list (0021). A missing FORCE or a dropped policy here would expose which devices
   * each employee carries and when each was last used, so it is checked at boot with
   * the rest.
   */
  'push_subscriptions',
  /*
   * Holds only per-company counts, and is checked here anyway. It is the one table the
   * developer console reads across every tenant, so it is exactly the table where a
   * dropped policy would be least likely to be noticed — the console is SUPPOSED to see
   * all of it, and only the app's own access would have quietly widened.
   */
  'activity_daily',
  /*
   * The two tables behind the shared-device alert (0032). `notifications` names
   * employees in its `data` and is readable only by its recipient; `suspicious_punches`
   * is the one table holding a named person's flagged attendance that the developer
   * console is also allowed to read — so, like activity_daily above, it is where the
   * app's own access widening would be least likely to be noticed.
   */
  'suspicious_punches',
  'notifications',
  /*
   * Subscriptions hold working logins to the company's own accounts — its domain, its
   * accounts package, its billing (0036). The password is encrypted, but the username,
   * the sign-in link and the renewal history are not, and a dropped policy here would
   * hand all of it to every role in the company.
   */
  'subscriptions',
  'subscription_renewals',
] as const;

export interface RlsCheckResult {
  ok: boolean;
  failures: string[];
}

export async function checkRls(pool: Pool): Promise<RlsCheckResult> {
  const failures: string[] = [];

  const { rows: roleRows } = await pool.query<{
    rolname: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
  }>(
    `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
  );
  const role = roleRows[0];
  if (!role) {
    failures.push('Could not resolve current_user in pg_roles.');
  } else {
    if (role.rolsuper) {
      failures.push(
        `Role "${role.rolname}" is a SUPERUSER. Superusers ignore every row-level ` +
          `security policy unconditionally. The API must connect as an unprivileged role.`,
      );
    }
    if (role.rolbypassrls) {
      failures.push(
        `Role "${role.rolname}" has BYPASSRLS. Policies are not applied to it at all.`,
      );
    }
  }

  // A table's owner bypasses its own policies unless FORCE is set. Checking
  // ownership as well as FORCE means either one alone still fails the boot.
  const { rows: ownedRows } = await pool.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename = ANY($1) AND tableowner = current_user`,
    [TENANT_TABLES],
  );
  if (ownedRows.length > 0) {
    failures.push(
      `The connected role owns tenant tables (${ownedRows.map((r) => r.tablename).join(', ')}). ` +
        `A table owner bypasses its own policies unless FORCE is set — do not rely on that. ` +
        `Run migrations as liveattendance_owner and connect as liveattendance_app.`,
    );
  }

  const { rows: securityRows } = await pool.query<{
    relname: string;
    relrowsecurity: boolean;
    relforcerowsecurity: boolean;
    policy_count: string;
  }>(
    `SELECT c.relname,
            c.relrowsecurity,
            c.relforcerowsecurity,
            (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policy_count
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY($1)`,
    [TENANT_TABLES],
  );

  const seen = new Map(securityRows.map((r) => [r.relname, r]));
  for (const table of TENANT_TABLES) {
    const row = seen.get(table);
    if (!row) {
      failures.push(`Tenant table "${table}" does not exist. Migrations have not been applied.`);
      continue;
    }
    if (!row.relrowsecurity) {
      failures.push(`Tenant table "${table}" does not have ROW LEVEL SECURITY enabled.`);
    }
    if (!row.relforcerowsecurity) {
      failures.push(
        `Tenant table "${table}" does not have FORCE ROW LEVEL SECURITY. Without FORCE, ` +
          `the table owner reads every tenant's rows.`,
      );
    }
    if (Number(row.policy_count) === 0) {
      failures.push(
        `Tenant table "${table}" has RLS enabled but no policy. That denies everything, ` +
          `which fails closed but is certainly not intended.`,
      );
    }
  }

  // Behavioural check. Everything above is metadata; this one asks the database what
  // it actually returns with no tenant context, which is the property that matters.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const table of TENANT_TABLES) {
      const { rows } = await client.query<{ count: string }>(
        `SELECT count(*) AS count FROM ${table}`,
      );
      const count = Number(rows[0]?.count ?? 0);
      if (count !== 0) {
        failures.push(
          `SELECT count(*) FROM ${table} returned ${count} with no app.company_id set. ` +
            `It must return 0 — isolation is not being applied.`,
        );
      }
    }
  } catch (e) {
    // A permission error here is a pass, not a failure: the role simply cannot read
    // the table at all, which is stricter than RLS.
    const code = (e as { code?: string }).code;
    if (code !== '42501') {
      failures.push(`RLS behavioural probe failed: ${(e as Error).message}`);
    }
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }

  return { ok: failures.length === 0, failures };
}

export async function assertRls(pool: Pool): Promise<void> {
  const result = await checkRls(pool);
  if (result.ok) return;

  process.stderr.write(
    `\nRow-Level Security assertions failed — refusing to start.\n\n` +
      result.failures.map((f) => `  * ${f}`).join('\n') +
      `\n\nThis is the isolation boundary between tenants (CLAUDE.md invariant 1).\n\n`,
  );
  process.exit(1);
}

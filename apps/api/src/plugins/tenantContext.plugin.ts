import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';

export interface TenantContext {
  companyId: string;
  userId: string;
  /**
   * 'viewer' is a DELEGATE — an account with no row in `users` that exists only to
   * read. It satisfies `app_sees_all_users()` so the company's rows are visible, and
   * never `app_is_owner()`, so every owner-gated write policy in the schema refuses it
   * without one of them being edited. See 0019.
   */
  role: 'owner' | 'employee' | 'viewer';
  /** The company's LOCAL date, derived from companies.timezone. Never hardcoded. */
  today: string;
  /** Console areas a delegate may read. Absent for a real user. */
  permissions?: readonly string[];
  /**
   * Set ONLY while a delegate's change runs with the owner's authority — `role` is then
   * 'owner' and `userId` the company owner, because every `*_by` column references
   * `users`. This is who actually made the change: it names them in the audit trail
   * (`app.delegate_id`, read by audit_log's default — see 0038) and keys their rate
   * limits. Absent on every other context, including a delegate's reads.
   */
  delegate?: { id: string; name: string };
}

declare module 'fastify' {
  interface FastifyInstance {
    withTenant<T>(ctx: TenantContext, fn: (client: PoolClient) => Promise<T>): Promise<T>;
    withCompany<T>(companyId: string, fn: (client: PoolClient) => Promise<T>): Promise<T>;
    withTenantFromRequest<T>(
      req: FastifyRequest,
      fn: (client: PoolClient) => Promise<T>,
    ): Promise<T>;
  }
  interface FastifyRequest {
    tenant?: TenantContext;
  }
}

interface Options {
  pool: Pool;
  statementTimeoutMs: number;
}

/**
 * Every authenticated database access goes through here.
 *
 * The third argument to set_config is `true`, which makes each setting
 * transaction-local — the function form of SET LOCAL. The value must die at COMMIT,
 * or a pooled connection carries one tenant's context into the next tenant's request.
 * That single boolean is the entire defence against the most dangerous bug class in
 * the design; a plain SET here would leak across every request that reuses the
 * connection, and nothing would raise an error.
 *
 * One round trip, not four. At 200 punches/second, four sequential SETs is 600
 * wasted round trips per second before any work happens.
 */
async function plugin(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { pool, statementTimeoutMs } = opts;

  async function withTenant<T>(
    ctx: TenantContext,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      /**
       * A DELEGATE'S TRANSACTION CANNOT WRITE — enforced by PostgreSQL, not by us.
       *
       * This is the layer that holds when the other two are wrong. The route guard
       * refuses any change a delegate was not given, and `app_is_owner()` being false
       * refuses them at every owner-gated policy; both are code and policy that a future
       * edit could get wrong. `SET TRANSACTION READ ONLY` is neither: any INSERT, UPDATE
       * or DELETE in this transaction fails with 25006 whatever the route intended.
       *
       * A change the guard HAS admitted never arrives here as 'viewer': it runs as the
       * owner, with `delegate` set (see requireOwner). So this still covers every read a
       * delegate makes, on every screen, whatever else they were granted.
       *
       * Issued immediately after BEGIN because it may only be set before the first
       * statement that takes a snapshot. `set_config(..., true)` below is fine inside
       * one — it changes a session variable, not data.
       */
      if (ctx.role === 'viewer') {
        await client.query('SET TRANSACTION READ ONLY');
      }

      await client.query(
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.user_id',    $2, true),
                set_config('app.role',       $3, true),
                set_config('app.today',      $4, true),
                set_config('statement_timeout', $5, true),
                set_config('app.delegate_id', $6, true)`,
        [
          ctx.companyId,
          ctx.userId,
          ctx.role,
          ctx.today,
          String(statementTimeoutMs),
          // Empty, not left unset, when nobody is acting for the owner: transaction-local
          // like the rest, so it cannot outlive this transaction on a pooled connection.
          ctx.delegate?.id ?? '',
        ],
      );
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      // Best-effort: if the connection itself died, ROLLBACK will throw too, and
      // that error must not mask the one that actually caused the failure.
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Company context only — no user, no role, no date.
   *
   * For work that is legitimately tenant-scoped but has no authenticated user behind
   * it: the employee join flow (the person does not have an account yet) and, in
   * Phase 4, the sync worker's replay.
   *
   * This is what makes the worker's per-company batching valid. Only app.company_id
   * is consulted on a write — tenant_isolation's WITH CHECK depends on company_id
   * alone, and the self-scoping policies are FOR SELECT — so 2,000 queued punches
   * drain as 20 transactions instead of 2,000. Using withTenant here instead would
   * force a per-user context and undo that.
   *
   * Deliberately separate from withTenant rather than a defaulted argument: a
   * missing user context should be a visible choice at the call site, not something
   * that happens when a variable is undefined.
   */
  async function withCompany<T>(
    companyId: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        // app.role = 'system' marks work with no authenticated user behind it. It is
        // unforgeable from a token — the user_role enum and AccessTokenClaims allow
        // only 'owner' and 'employee' — and it does not widen tenancy, only which
        // users within the one company are visible. See 0006_sync_context.sql.
        `SELECT set_config('app.company_id', $1, true),
                set_config('app.role', 'system', true),
                set_config('statement_timeout', $2, true)`,
        [companyId, String(statementTimeoutMs)],
      );
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  fastify.decorate('withTenant', withTenant);
  fastify.decorate('withCompany', withCompany);

  fastify.decorate(
    'withTenantFromRequest',
    async function <T>(req: FastifyRequest, fn: (client: PoolClient) => Promise<T>): Promise<T> {
      if (!req.tenant) {
        // Reaching here means an authenticated route ran without the auth plugin
        // populating req.tenant. Failing loudly beats running with no context, which
        // RLS would answer with an empty result set rather than an error.
        throw new Error(
          'withTenantFromRequest called without req.tenant. The route is missing its auth preHandler.',
        );
      }
      return withTenant(req.tenant, fn);
    },
  );
}

export const tenantContextPlugin = fp(plugin, {
  name: 'tenant-context',
  fastify: '5.x',
});

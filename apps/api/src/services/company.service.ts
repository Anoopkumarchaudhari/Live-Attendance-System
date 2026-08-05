import { LRUCache } from 'lru-cache';
import type { Pool } from 'pg';
import { formatInTimeZone } from 'date-fns-tz';

/**
 * Company lookup, cached.
 *
 * INVARIANT 10: this is an LRU keyed by company_id, never a module-level singleton.
 * A singleton here would serve company B the row it loaded for company A — including
 * the timezone, which decides which calendar day every punch lands on. That bug
 * raises no error. It surfaces a month later as attendance on the wrong dates and
 * salaries computed from them.
 *
 * The cache is created per server instance and handed in, so it cannot be reached
 * from module scope at all.
 */

export interface CompanyContext {
  id: string;
  name: string;
  companyCode: string;
  /**
   * The company's own logo in storage, or null.
   *
   * The KEY, never a URL. The bucket is private, so what a screen needs is a signed
   * link — and one signed here would be cached for the LRU's five minutes while the
   * link itself expires in five, handing out dead URLs for as long as the row is warm.
   * Signing is the caller's job, at the moment of use.
   */
  logoKey: string | null;
  /** IANA zone. The single source for every local-date derivation in the system. */
  timezone: string;
  status: 'active' | 'inactive' | 'deleted';
}

export type CompanyCache = LRUCache<string, CompanyContext>;

export function createCompanyCache(): CompanyCache {
  return new LRUCache<string, CompanyContext>({
    max: 500,
    // Five minutes. A deactivated company must stop working "within one request"
    // per the Phase 10 DoD, so status is re-read on the request path rather than
    // trusted from here — see loadCompany's `skipCache` flag.
    ttl: 300_000,
  });
}

const SELECT = `SELECT id, name, company_code, logo_key, timezone, status FROM companies`;

function toContext(row: {
  id: string;
  name: string;
  company_code: string;
  logo_key: string | null;
  timezone: string;
  status: CompanyContext['status'];
}): CompanyContext {
  return {
    id: row.id,
    name: row.name,
    companyCode: row.company_code,
    logoKey: row.logo_key,
    timezone: row.timezone,
    status: row.status,
  };
}

/**
 * `companies` is deliberately outside RLS — it is what the policy predicate resolves
 * against — so this is a plain pool query rather than a withTenant one. That is the
 * one legitimate exception to "every authenticated DB access goes through
 * withTenant", and it is why this lives in a service rather than a route.
 */
export async function loadCompany(
  pool: Pool,
  cache: CompanyCache,
  companyId: string,
  opts: {
    skipCache?: boolean;
    /** Called when a live read failed and a cached row was served instead. */
    onStale?: (err: unknown) => void;
  } = {},
): Promise<CompanyContext | null> {
  if (!opts.skipCache) {
    const hit = cache.get(companyId);
    if (hit) return hit;
  }

  let rows;
  try {
    ({ rows } = await pool.query(`${SELECT} WHERE id = $1`, [companyId]));
  } catch (err) {
    // PostgreSQL is unreachable.
    //
    // Without this fallback the whole product stops during an outage: auth re-reads
    // company status on every request, so a database that is down means nothing
    // authenticates, and the offline outbox — the entire point of which is to absorb
    // exactly this — never gets reached. A punch cannot be queued by a request that
    // 500s before it starts.
    //
    // The trade is explicit and narrow: for the length of an outage, a company
    // deactivated within the last cache TTL keeps working. That is a far smaller
    // problem than every company being unable to record attendance, and the Phase 10
    // "breaks within one request" guarantee still holds whenever the database is up,
    // which is when deactivation is actually performed.
    const stale = cache.get(companyId);
    if (stale) {
      opts.onStale?.(err);
      return stale;
    }
    throw err;
  }

  const row = rows[0];
  if (!row) return null;

  const context = toContext(row);
  cache.set(companyId, context);
  return context;
}

/** Used by employee login and the join flow, which carry a code rather than an id. */
export async function loadCompanyByCode(
  pool: Pool,
  cache: CompanyCache,
  companyCode: string,
): Promise<CompanyContext | null> {
  const { rows } = await pool.query(`${SELECT} WHERE company_code = $1`, [companyCode]);
  const row = rows[0];
  if (!row) return null;

  const context = toContext(row);
  cache.set(context.id, context);
  return context;
}

export function invalidateCompany(cache: CompanyCache, companyId: string): void {
  cache.delete(companyId);
}

/**
 * The company's LOCAL calendar date, which becomes app.today.
 *
 * This exists so that no policy and no job hardcodes a zone. A punch at 00:30 IST
 * belongs to that IST date, not the previous UTC one — and a company outside IST must
 * not be judged against an Indian calendar day.
 */
export function localDateFor(timezone: string, instant: Date = new Date()): string {
  return formatInTimeZone(instant, timezone, 'yyyy-MM-dd');
}

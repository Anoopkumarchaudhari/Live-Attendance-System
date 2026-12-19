import { LRUCache } from 'lru-cache';
import type { Pool, PoolClient } from 'pg';
import { formatInTimeZone } from 'date-fns-tz';
import { localBus, type CacheBus } from './cacheBus.js';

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

export interface CompanyAddress {
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
}

/**
 * The company's address, for the letterhead of a salary slip.
 *
 * READ FRESH, not carried on CompanyContext: that row is loaded on every request in the
 * system and an address is wanted by a handful of them. `companies` has no row-level
 * policy, so the id here is the whole of the tenant check — pass the caller's own.
 */
export async function fetchCompanyAddress(
  client: PoolClient,
  companyId: string,
): Promise<CompanyAddress> {
  const { rows } = await client.query<CompanyAddress>(
    `SELECT address_line1 AS line1, address_line2 AS line2, address_city AS city,
            address_state AS state, address_pincode AS pincode
       FROM companies WHERE id = $1`,
    [companyId],
  );
  return rows[0] ?? { line1: null, line2: null, city: null, state: null, pincode: null };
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

export function invalidateCompany(
  cache: CompanyCache,
  companyId: string,
  /**
   * The other API instances, when there are any.
   *
   * Defaulted to `localBus` so a single-process deployment and every existing call
   * site are unchanged. Passed explicitly rather than reached through a module
   * singleton: the caches are already threaded through route options for the reason
   * invariant 10 gives, and a hidden global would be the one thing here that is not
   * visible at the call site.
   */
  bus: CacheBus = localBus,
): void {
  cache.delete(companyId);
  /*
   * After the local eviction, never instead of it: this instance is correct the
   * moment the line above runs, whatever Redis does next.
   *
   * SWALLOWED, because of what the caller is in the middle of. Every call site is a
   * route that has already COMMITTED a change — new rules, a new geofence, a company
   * switched off. Letting a failed announcement throw would turn a successful write
   * into a 500 the owner reads as 'it did not save', and they would do it again. The
   * cost of losing the message is that other instances keep a stale entry until their
   * five-minute TTL expires, which is exactly where this deployment was before Redis.
   */
  try {
    bus.publish({ kind: 'company', companyId });
  } catch {
    // Nothing to do and nowhere useful to report it: the write stands either way.
  }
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

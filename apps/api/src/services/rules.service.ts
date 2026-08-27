import { LRUCache } from 'lru-cache';
import type { PoolClient } from 'pg';
import type { DerivationRules } from './attendance.service.js';
import type { GeofenceRules } from './geo.service.js';
import { localBus, type CacheBus } from './cacheBus.js';

/**
 * The rules cache (§6.7).
 *
 * ```ts
 * // CATASTROPHIC — company B judged by company A's cutoff, silently
 * let cachedRules: Rules | null = null;
 *
 * // CORRECT
 * const rulesCache = new LRUCache<string, Rules>({ max: 500, ttl: 300_000 });
 * ```
 *
 * This bug raises no error. It produces wrong attendance and wrong salaries,
 * discovered a month later — and it is one of only three bugs in the whole design
 * that appear exclusively with multiple tenants (§12.5).
 *
 * Two structural defences beyond the LRU itself:
 *
 *   1. The cache is created per server instance and passed in, so no module in
 *      services/ can reach one. The ESLint rule banning module-scope `let` here
 *      catches the singleton form directly.
 *   2. Every entry stores its own company_id, and reading one for a different
 *      company throws rather than returning the wrong row. A key collision would
 *      otherwise be indistinguishable from a cache hit.
 */

export interface CompanyRules extends DerivationRules {
  companyId: string;
  workdayStart: string;
  /**
   * Optional on DerivationRules — a rules_snapshot written before 0025 has none — but
   * always present on a live rules row, which is what makes them safe to read without
   * a fallback anywhere the company's CURRENT rules are in hand (the night job, the
   * reminder, the settings screen).
   */
  nightCutoff: string;
  overtimeAfterMinutes: number;
  overtimeCapMinutes: number;
  overtimeNeedsApproval: boolean;
  checkoutReminderMinutes: number;
  /** §6.3 — a punch must carry a face check. Off until the owner turns it on. */
  requireFacePunch: boolean;
  geofence: GeofenceRules & { label: string | null };
  empIdPrefix: string;
  empIdStart: number;
  empIdNext: number;
  defaultPfPercent: string;
  defaultAllowance: string;
  paidLeavePerMonth: number;
  autoAbsentHour: number;
}

export type RulesCache = LRUCache<string, CompanyRules>;

export function createRulesCache(): RulesCache {
  return new LRUCache<string, CompanyRules>({
    max: 500,
    ttl: 300_000,
    // Stale entries are KEPT rather than dropped at expiry, so that when PostgreSQL
    // is unreachable there is still something to punch against. They are never
    // served on the ordinary path — loadRules gates that on has(), which is
    // TTL-aware — only on the explicit offline fallback.
    allowStale: true,
    noDeleteOnStaleGet: true,
  });
}

interface RulesRow {
  company_id: string;
  week_off_days: number[];
  workday_start: string;
  half_day_after: string;
  absent_after: string;
  min_full_day_minutes: number;
  min_half_day_minutes: number;
  geofence_label: string | null;
  geofence_lat: string | null;
  geofence_lng: string | null;
  geofence_radius_m: number;
  geofence_strict: boolean;
  require_face_punch: boolean;
  emp_id_prefix: string;
  emp_id_start: number;
  emp_id_next: number;
  default_pf_percent: string;
  default_allowance: string;
  paid_leave_per_month: string;
  auto_absent_hour: number;
  night_cutoff: string;
  overtime_after_minutes: number;
  overtime_cap_minutes: number;
  overtime_needs_approval: boolean;
  checkout_reminder_minutes: number;
}

function toRules(row: RulesRow, timezone: string): CompanyRules {
  return {
    companyId: row.company_id,
    weekOffDays: row.week_off_days,
    // `time` comes back as 'HH:MM:SS'; every comparison works in 'HH:MM'.
    workdayStart: row.workday_start.slice(0, 5),
    halfDayAfter: row.half_day_after.slice(0, 5),
    absentAfter: row.absent_after.slice(0, 5),
    minFullDayMinutes: row.min_full_day_minutes,
    minHalfDayMinutes: row.min_half_day_minutes,
    timezone,
    geofence: {
      label: row.geofence_label,
      // numeric arrives as a string (the pool's type parser keeps money exact);
      // coordinates are genuinely numeric, so convert here and only here.
      lat: row.geofence_lat === null ? null : Number(row.geofence_lat),
      lng: row.geofence_lng === null ? null : Number(row.geofence_lng),
      radiusM: row.geofence_radius_m,
      strict: row.geofence_strict,
    },
    requireFacePunch: row.require_face_punch,
    empIdPrefix: row.emp_id_prefix,
    empIdStart: row.emp_id_start,
    empIdNext: row.emp_id_next,
    defaultPfPercent: row.default_pf_percent,
    defaultAllowance: row.default_allowance,
    paidLeavePerMonth: Number(row.paid_leave_per_month),
    autoAbsentHour: row.auto_absent_hour,
    // `time` comes back as 'HH:MM:SS' here too; every comparison works in 'HH:MM'.
    nightCutoff: row.night_cutoff.slice(0, 5),
    overtimeAfterMinutes: row.overtime_after_minutes,
    overtimeCapMinutes: row.overtime_cap_minutes,
    overtimeNeedsApproval: row.overtime_needs_approval,
    checkoutReminderMinutes: row.checkout_reminder_minutes,
  };
}

/**
 * Reads a company's rules, through the cache.
 *
 * The client must already carry the tenant context — RLS supplies the company
 * predicate, which is why the query has no `WHERE company_id`.
 */
export async function loadRules(
  client: PoolClient,
  cache: RulesCache,
  companyId: string,
  timezone: string,
  opts: { onStale?: (err: unknown) => void } = {},
): Promise<CompanyRules | null> {
  // has() is TTL-aware, so this is a genuinely fresh hit. get() alone would return
  // stale entries, because the cache retains them for the offline path below.
  const cached = cache.has(companyId) ? cache.get(companyId) : undefined;
  if (cached) {
    if (cached.companyId !== companyId) {
      // Cannot happen with a correct key, which is exactly why it is asserted: this
      // is the failure mode that otherwise stays silent for a month.
      throw new Error(
        `Rules cache returned company ${cached.companyId} for key ${companyId}. ` +
          `Refusing to judge one company by another's rules.`,
      );
    }
    return cached;
  }

  let rows: RulesRow[];
  try {
    ({ rows } = await client.query<RulesRow>(
      `SELECT company_id, week_off_days, workday_start::text, half_day_after::text,
              absent_after::text, min_full_day_minutes, min_half_day_minutes,
              geofence_label, geofence_lat, geofence_lng, geofence_radius_m,
              geofence_strict, require_face_punch, emp_id_prefix, emp_id_start, emp_id_next,
              default_pf_percent, default_allowance, paid_leave_per_month, auto_absent_hour,
              night_cutoff::text, overtime_after_minutes, overtime_cap_minutes,
              overtime_needs_approval, checkout_reminder_minutes
         FROM attendance_rules`,
    ));
  } catch (err) {
    // PostgreSQL is unreachable. The punch path reads rules on every punch, so
    // without this the whole offline outbox is unreachable: the request 500s before
    // it can queue anything, which defeats invariant 3.
    //
    // The stale entry is still THIS company's — the key is company_id and the
    // identity check below applies to it too, so §6.7's failure mode is not
    // reintroduced. The only thing conceded is freshness: a cutoff changed in the
    // last few minutes of an outage may not apply, which is a far smaller problem
    // than nobody being able to record attendance.
    const stale = cache.get(companyId, { allowStale: true });
    if (stale && stale.companyId === companyId) {
      opts.onStale?.(err);
      return stale;
    }
    throw err;
  }

  const row = rows[0];
  if (!row) return null;

  if (row.company_id !== companyId) {
    // RLS should make this impossible. If it ever happens, the tenant context is
    // wrong and continuing would write one company's data under another's id.
    throw new Error(
      `attendance_rules returned company ${row.company_id} under context ${companyId}.`,
    );
  }

  const rules = toRules(row, timezone);
  cache.set(companyId, rules);
  return rules;
}

/**
 * The last-known rules for a company, expired or not.
 *
 * For the case loadRules' own try/catch cannot reach: withTenant calls
 * pool.connect() before the callback runs, so when PostgreSQL is down the failure
 * happens outside loadRules entirely. Callers on the punch path fall back to this.
 *
 * Still checks the identity, so an outage cannot become the §6.7 bug.
 */
export function staleRules(cache: RulesCache, companyId: string): CompanyRules | undefined {
  const stale = cache.get(companyId, { allowStale: true });
  return stale && stale.companyId === companyId ? stale : undefined;
}

/** Called whenever the owner saves the rules screen (§8.7). Prospective only. */
export function invalidateRules(
  cache: RulesCache,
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
    bus.publish({ kind: 'rules', companyId });
  } catch {
    // Nothing to do and nowhere useful to report it: the write stands either way.
  }
}


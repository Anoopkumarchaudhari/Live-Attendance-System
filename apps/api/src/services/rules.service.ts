import { LRUCache } from 'lru-cache';
import type { PoolClient } from 'pg';
import {
  MAX_OFFICE_NETWORKS,
  RULE_SECTIONS,
  WIFI_TRUST_AFTER_PEOPLE,
  type RuleSection,
} from '@liveattendance/shared';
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
 *
 * SINCE 0039 AN ENTRY IS THE COMPANY'S WHOLE RULE SET: the default row AND every
 * per-group variant with its members. Resolving one person's rules is then a pure
 * in-memory step (`rulesForUser`), which is what lets the punch path — cached, and
 * served stale during an outage — gain a per-person rule without gaining a query.
 */

/** The values a variant of each Rules card carries. Mirrors the CHECK in 0039. */
export interface RuleSectionValues {
  week: { weekOffDays: number[] };
  cutoffs: { workdayStart: string; halfDayAfter: string; absentAfter: string };
  hours: { minFullDayMinutes: number; minHalfDayMinutes: number };
  check: {
    requireFacePunch: boolean;
    requireLocationPunch: boolean;
    requireQrPunch: boolean;
    phoneWithCard: boolean;
  };
  area: { geofence: GeofenceRules & { label: string | null } };
  leave: { paidLeavePerMonth: number };
  overtime: {
    nightCutoff: string;
    overtimeAfterMinutes: number;
    overtimeCapMinutes: number;
    overtimeNeedsApproval: boolean;
    checkoutReminderMinutes: number;
  };
}

/** One variant of one card, and who it applies to. */
export type RuleOverride = {
  [S in RuleSection]: {
    id: string;
    section: S;
    label: string | null;
    position: number;
    values: RuleSectionValues[S];
    /**
     * A Set rather than an array because the resolver asks "is this person in it" once
     * per section per punch, and a company of a hundred thousand people may legitimately
     * put half of them in one variant.
     */
    members: ReadonlySet<string>;
  };
}[RuleSection];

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
  /** 0040 — whether the office area is applied at all. On for every company so far. */
  requireLocationPunch: boolean;
  /** 0040 — attendance is recorded by scanning the ID card at the gate, not by the employee. */
  requireQrPunch: boolean;
  /**
   * 0044 — with Card scan, the employee's own Check In works too: the card OR the phone.
   * Off (card only) unless the owner chooses it.
   */
  phoneWithCard: boolean;
  /** 0046 — office Wi-Fi counts as being at the office; the app checks in by itself on it. */
  wifiPunch: boolean;
  /** 0046 — the office area is checked at check-out too. On unless the owner turns it off. */
  checkoutLocation: boolean;
  /** 0047 — a late arrival is asked for a reason and reminded. The check-in is recorded either way. */
  lateReasonRequired: boolean;
  /**
   * 0046 — the office's Wi-Fi names and the access points trusted on them. Loaded only
   * while `wifiPunch` is on (empty otherwise), so a company that does not use it pays
   * nothing for it. Company-wide: groups do not have their own Wi-Fi.
   */
  officeWifi: OfficeWifi;
  geofence: GeofenceRules & { label: string | null };
  empIdPrefix: string;
  empIdStart: number;
  empIdNext: number;
  defaultPfPercent: string;
  defaultAllowance: string;
  paidLeavePerMonth: number;
  autoAbsentHour: number;
  /**
   * The per-group variants (0039), in display order. The fields above are the COMPANY
   * DEFAULT — what anybody named in no variant is judged by. Anything that judges a
   * particular person must go through `rulesForUser` rather than read these directly.
   */
  overrides: RuleOverride[];
}

/**
 * One person's rules: the company default with their variants applied, section by
 * section. Structurally a `CompanyRules` minus the variant list, so every function that
 * took the company's rules takes these unchanged.
 */
export interface EffectiveRules extends Omit<CompanyRules, 'overrides'> {
  /** The sections whose values came from a variant rather than the default. */
  customised: RuleSection[];
}

/**
 * Plain arrays, not Maps: an office has a handful of names and routers, and a cache
 * entry that is plain data can be logged, compared and copied without surprises.
 */
export interface OfficeWifi {
  networks: { id: string; ssid: string; label: string | null }[];
  /** Access points trusted (0046): added by the owner, or seen with enough people. */
  trusted: { networkId: string; bssid: string }[];
}

export const NO_OFFICE_WIFI: OfficeWifi = { networks: [], trusted: [] };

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
  require_location_punch: boolean;
  require_qr_punch: boolean;
  phone_with_card: boolean;
  wifi_punch: boolean;
  checkout_location: boolean;
  late_reason_required: boolean;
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

/** A rule_overrides row. Every value column nullable; the section says which are filled. */
export interface OverrideRow {
  id: string;
  company_id: string;
  section: RuleSection;
  label: string | null;
  position: number;
  week_off_days: number[] | null;
  workday_start: string | null;
  half_day_after: string | null;
  absent_after: string | null;
  min_full_day_minutes: number | null;
  min_half_day_minutes: number | null;
  require_face_punch: boolean | null;
  require_location_punch: boolean | null;
  require_qr_punch: boolean | null;
  phone_with_card: boolean | null;
  geofence_label: string | null;
  geofence_lat: string | null;
  geofence_lng: string | null;
  geofence_radius_m: number | null;
  geofence_strict: boolean | null;
  paid_leave_per_month: string | null;
  night_cutoff: string | null;
  overtime_after_minutes: number | null;
  overtime_cap_minutes: number | null;
  overtime_needs_approval: boolean | null;
  checkout_reminder_minutes: number | null;
}

export const OVERRIDE_COLUMNS = `id, company_id, section, label, position, week_off_days,
          workday_start::text, half_day_after::text, absent_after::text,
          min_full_day_minutes, min_half_day_minutes, require_face_punch,
  require_location_punch, require_qr_punch, phone_with_card,
          geofence_label, geofence_lat, geofence_lng, geofence_radius_m, geofence_strict,
          paid_leave_per_month, night_cutoff::text, overtime_after_minutes,
          overtime_cap_minutes, overtime_needs_approval, checkout_reminder_minutes`;

/** 'HH:MM:SS' from a `time` column, read as the 'HH:MM' every comparison uses. */
const hhmm = (value: string): string => value.slice(0, 5);

/**
 * A row's value group, as the section says it should be read.
 *
 * The CHECK in 0039 guarantees the section's columns are present, so the `?? ` fallbacks
 * below cannot fire on a row the database accepted. They are there so a row this code
 * has not yet been taught about fails to a safe value rather than to `undefined`
 * reaching the derivation.
 */
export function overrideValues<S extends RuleSection>(
  row: OverrideRow & { section: S },
): RuleSectionValues[S];
export function overrideValues(row: OverrideRow): RuleSectionValues[RuleSection] {
  switch (row.section) {
    case 'week':
      return { weekOffDays: row.week_off_days ?? [] };
    case 'cutoffs':
      return {
        workdayStart: hhmm(row.workday_start ?? '09:00'),
        halfDayAfter: hhmm(row.half_day_after ?? '09:15'),
        absentAfter: hhmm(row.absent_after ?? '13:00'),
      };
    case 'hours':
      return {
        minFullDayMinutes: row.min_full_day_minutes ?? 480,
        minHalfDayMinutes: row.min_half_day_minutes ?? 240,
      };
    case 'check':
      return {
        requireFacePunch: row.require_face_punch ?? false,
        requireLocationPunch: row.require_location_punch ?? true,
        requireQrPunch: row.require_qr_punch ?? false,
        phoneWithCard: row.phone_with_card ?? false,
      };
    case 'area':
      return {
        geofence: {
          label: row.geofence_label,
          lat: row.geofence_lat === null ? null : Number(row.geofence_lat),
          lng: row.geofence_lng === null ? null : Number(row.geofence_lng),
          radiusM: row.geofence_radius_m ?? 50,
          strict: row.geofence_strict ?? false,
        },
      };
    case 'leave':
      return { paidLeavePerMonth: Number(row.paid_leave_per_month ?? 0) };
    case 'overtime':
      return {
        nightCutoff: hhmm(row.night_cutoff ?? '04:00'),
        overtimeAfterMinutes: row.overtime_after_minutes ?? 510,
        overtimeCapMinutes: row.overtime_cap_minutes ?? 240,
        overtimeNeedsApproval: row.overtime_needs_approval ?? true,
        checkoutReminderMinutes: row.checkout_reminder_minutes ?? 30,
      };
  }
}

function toRules(
  row: RulesRow,
  timezone: string,
  overrides: RuleOverride[],
  officeWifi: OfficeWifi,
): CompanyRules {
  return {
    companyId: row.company_id,
    weekOffDays: row.week_off_days,
    // `time` comes back as 'HH:MM:SS'; every comparison works in 'HH:MM'.
    workdayStart: hhmm(row.workday_start),
    halfDayAfter: hhmm(row.half_day_after),
    absentAfter: hhmm(row.absent_after),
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
    requireLocationPunch: row.require_location_punch,
    requireQrPunch: row.require_qr_punch,
    phoneWithCard: row.phone_with_card,
    wifiPunch: row.wifi_punch,
    checkoutLocation: row.checkout_location,
    lateReasonRequired: row.late_reason_required,
    officeWifi,
    empIdPrefix: row.emp_id_prefix,
    empIdStart: row.emp_id_start,
    empIdNext: row.emp_id_next,
    defaultPfPercent: row.default_pf_percent,
    defaultAllowance: row.default_allowance,
    paidLeavePerMonth: Number(row.paid_leave_per_month),
    autoAbsentHour: row.auto_absent_hour,
    // `time` comes back as 'HH:MM:SS' here too; every comparison works in 'HH:MM'.
    nightCutoff: hhmm(row.night_cutoff),
    overtimeAfterMinutes: row.overtime_after_minutes,
    overtimeCapMinutes: row.overtime_cap_minutes,
    overtimeNeedsApproval: row.overtime_needs_approval,
    checkoutReminderMinutes: row.checkout_reminder_minutes,
    overrides,
  };
}

/**
 * The company's rules, read fresh — the default row, every variant, every membership.
 *
 * The client must already carry a tenant or system context: RLS supplies the company
 * predicate, which is why no query here has a `WHERE company_id`. Exported for the one
 * caller that must not go through the cache at all — the payroll snapshot job, which
 * freezes a month and has to do so from what the database says this minute.
 */
export async function queryRules(
  client: PoolClient,
  companyId: string,
  timezone: string,
): Promise<CompanyRules | null> {
  const { rows } = await client.query<RulesRow>(
    `SELECT company_id, week_off_days, workday_start::text, half_day_after::text,
            absent_after::text, min_full_day_minutes, min_half_day_minutes,
            geofence_label, geofence_lat, geofence_lng, geofence_radius_m,
            geofence_strict, require_face_punch, require_location_punch, require_qr_punch,
            phone_with_card, wifi_punch, checkout_location, late_reason_required,
            emp_id_prefix, emp_id_start, emp_id_next,
            default_pf_percent, default_allowance, paid_leave_per_month, auto_absent_hour,
            night_cutoff::text, overtime_after_minutes, overtime_cap_minutes,
            overtime_needs_approval, checkout_reminder_minutes
       FROM attendance_rules`,
  );

  const row = rows[0];
  if (!row) return null;

  if (row.company_id !== companyId) {
    // RLS should make this impossible. If it ever happens, the tenant context is
    // wrong and continuing would write one company's data under another's id.
    throw new Error(
      `attendance_rules returned company ${row.company_id} under context ${companyId}.`,
    );
  }

  /*
   * THE VARIANTS AND THEIR MEMBERS, in two statements rather than a join: a variant with
   * five thousand members would otherwise arrive as five thousand copies of its values.
   * Ordered as the owner arranged them, so the screen and the resolver agree on which is
   * "first" — not that order decides anything, since a person is in at most one per
   * section (UNIQUE in 0039).
   */
  const { rows: overrideRows } = await client.query<OverrideRow>(
    `SELECT ${OVERRIDE_COLUMNS}
       FROM rule_overrides
      ORDER BY section, position, created_at`,
  );
  const { rows: memberRows } = await client.query<{ override_id: string; user_id: string }>(
    `SELECT override_id, user_id FROM rule_override_members`,
  );

  const members = new Map<string, Set<string>>();
  for (const member of memberRows) {
    const set = members.get(member.override_id);
    if (set) set.add(member.user_id);
    else members.set(member.override_id, new Set([member.user_id]));
  }

  const overrides: RuleOverride[] = overrideRows.map((override) => {
    if (override.company_id !== companyId) {
      throw new Error(
        `rule_overrides returned company ${override.company_id} under context ${companyId}.`,
      );
    }
    return toOverride(override, members.get(override.id) ?? new Set());
  });

  return toRules(
    row,
    timezone,
    overrides,
    row.wifi_punch ? await queryOfficeWifi(client, companyId) : NO_OFFICE_WIFI,
  );
}

/**
 * The office Wi-Fi names and the access points trusted on them (0046). Trusted is: added
 * by the owner, or sighted with WIFI_TRUST_AFTER_PEOPLE different people. Counted here,
 * at cache fill, so the punch path only looks a value up.
 */
async function queryOfficeWifi(client: PoolClient, companyId: string): Promise<OfficeWifi> {
  const { rows: networks } = await client.query<{
    id: string;
    company_id: string;
    ssid: string;
    label: string | null;
  }>(
    `SELECT id, company_id, ssid, label FROM office_networks ORDER BY created_at LIMIT $1`,
    [MAX_OFFICE_NETWORKS],
  );
  for (const network of networks) {
    if (network.company_id !== companyId) {
      throw new Error(
        `office_networks returned company ${network.company_id} under context ${companyId}.`,
      );
    }
  }
  if (networks.length === 0) return NO_OFFICE_WIFI;

  const { rows: trusted } = await client.query<{ network_id: string; bssid: string }>(
    `SELECT network_id, bssid FROM office_wifi_bssids
     UNION
     SELECT network_id, bssid FROM office_wifi_sightings
      GROUP BY network_id, bssid
     HAVING count(*) >= $1`,
    [WIFI_TRUST_AFTER_PEOPLE],
  );

  const known = new Set(networks.map((network) => network.id));
  return {
    networks: networks.map(({ id, ssid, label }) => ({ id, ssid, label })),
    trusted: trusted
      .filter((row) => known.has(row.network_id))
      .map((row) => ({ networkId: row.network_id, bssid: row.bssid })),
  };
}

/** One row plus its member set, as the resolver holds it. */
export function toOverride(row: OverrideRow, members: ReadonlySet<string>): RuleOverride {
  const base = { id: row.id, label: row.label, position: row.position, members };
  // Written out per section so TypeScript ties each `values` to its `section` — a
  // single `{ ...base, section: row.section, values: overrideValues(row) }` loses the
  // pairing and the resolver's switch stops being checked.
  switch (row.section) {
    case 'week':
      return { ...base, section: 'week', values: overrideValues({ ...row, section: 'week' }) };
    case 'cutoffs':
      return {
        ...base,
        section: 'cutoffs',
        values: overrideValues({ ...row, section: 'cutoffs' }),
      };
    case 'hours':
      return {
        ...base,
        section: 'hours',
        values: overrideValues({ ...row, section: 'hours' }),
      };
    case 'check':
      return {
        ...base,
        section: 'check',
        values: overrideValues({ ...row, section: 'check' }),
      };
    case 'area':
      return { ...base, section: 'area', values: overrideValues({ ...row, section: 'area' }) };
    case 'leave':
      return {
        ...base,
        section: 'leave',
        values: overrideValues({ ...row, section: 'leave' }),
      };
    case 'overtime':
      return {
        ...base,
        section: 'overtime',
        values: overrideValues({ ...row, section: 'overtime' }),
      };
  }
}

/**
 * ONE PERSON'S RULES — the company default with every variant they belong to laid over
 * it, a whole card at a time.
 *
 * Pure and synchronous, deliberately. It runs on the punch path, where the rules may be
 * a stale cache entry served during an outage, and anything here that needed the
 * database would make a per-person rule the thing that stops people clocking in.
 *
 * `userId` may be anyone's: the owner's, who can be in a group like anybody else; a
 * leaver's, whose old days are still re-derived by corrections; or an id in no variant,
 * which is the common case and simply returns the default.
 */
export function rulesForUser(rules: CompanyRules, userId: string): EffectiveRules {
  const { overrides, ...defaults } = rules;
  const effective: EffectiveRules = { ...defaults, customised: [] };

  for (const override of overrides) {
    if (!override.members.has(userId)) continue;
    effective.customised.push(override.section);
    switch (override.section) {
      case 'week':
        effective.weekOffDays = override.values.weekOffDays;
        break;
      case 'cutoffs':
        effective.workdayStart = override.values.workdayStart;
        effective.halfDayAfter = override.values.halfDayAfter;
        effective.absentAfter = override.values.absentAfter;
        break;
      case 'hours':
        effective.minFullDayMinutes = override.values.minFullDayMinutes;
        effective.minHalfDayMinutes = override.values.minHalfDayMinutes;
        break;
      case 'check':
        effective.requireFacePunch = override.values.requireFacePunch;
        effective.requireLocationPunch = override.values.requireLocationPunch;
        effective.requireQrPunch = override.values.requireQrPunch;
        effective.phoneWithCard = override.values.phoneWithCard;
        break;
      case 'area':
        effective.geofence = override.values.geofence;
        break;
      case 'leave':
        effective.paidLeavePerMonth = override.values.paidLeavePerMonth;
        break;
      case 'overtime':
        effective.nightCutoff = override.values.nightCutoff;
        effective.overtimeAfterMinutes = override.values.overtimeAfterMinutes;
        effective.overtimeCapMinutes = override.values.overtimeCapMinutes;
        effective.overtimeNeedsApproval = override.values.overtimeNeedsApproval;
        effective.checkoutReminderMinutes = override.values.checkoutReminderMinutes;
        break;
    }
  }

  // In the order the Rules screen draws the cards, not the order the rows loaded in —
  // so "set for your group" reads top to bottom wherever it is shown.
  effective.customised.sort((a, b) => RULE_SECTIONS.indexOf(a) - RULE_SECTIONS.indexOf(b));

  return effective;
}

/**
 * The people whose rules are NOT the company default — everybody named in any variant.
 *
 * For the jobs that sweep a whole company: the default can be applied to "everyone not
 * in this set" in one statement, and only these need resolving one by one.
 */
export function customisedUserIds(rules: CompanyRules): Set<string> {
  const ids = new Set<string>();
  for (const override of rules.overrides) {
    for (const id of override.members) ids.add(id);
  }
  return ids;
}

/**
 * Reads a company's rules, through the cache.
 *
 * The client must already carry the tenant context — RLS supplies the company
 * predicate, which is why the queries have no `WHERE company_id`.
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

  let rules: CompanyRules | null;
  try {
    rules = await queryRules(client, companyId, timezone);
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

  if (!rules) return null;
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

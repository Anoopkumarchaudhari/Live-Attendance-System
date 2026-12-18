import type { PoolClient } from 'pg';
import type { RuleSection, RuleVariant } from '@liveattendance/shared';
import {
  OVERRIDE_COLUMNS,
  overrideValues,
  type OverrideRow,
  type RuleSectionValues,
} from '../../services/rules.service.js';

/**
 * Per-group rule variants (0039) — the writes, and the read the audit trail needs.
 *
 * No `WHERE company_id` anywhere — RLS supplies it. Within the tenant, what keeps the
 * rows honest is here: a member must be on this roster, a section's list is replaced
 * whole, and the one-variant-per-person rule is re-established from scratch on every
 * save rather than patched.
 */

/** A variant as the screen and the audit log see it: values plus a flat member list. */
export interface OverrideSnapshot {
  id: string;
  section: RuleSection;
  label: string | null;
  values: RuleSectionValues[RuleSection];
  memberIds: string[];
}

/**
 * Every variant, with members, in display order — or one section's.
 *
 * Reads the tables rather than the rules cache so the audit entry's "before" is what the
 * database held a moment ago, not what some instance cached five minutes back.
 */
export async function fetchOverrideSnapshot(
  client: PoolClient,
  section?: RuleSection,
): Promise<OverrideSnapshot[]> {
  const { rows } = await client.query<OverrideRow>(
    `SELECT ${OVERRIDE_COLUMNS}
       FROM rule_overrides
      WHERE $1::text IS NULL OR section = $1
      ORDER BY section, position, created_at`,
    [section ?? null],
  );
  const { rows: members } = await client.query<{ override_id: string; user_id: string }>(
    `SELECT m.override_id, m.user_id
       FROM rule_override_members m
       JOIN users u ON u.id = m.user_id
      WHERE $1::text IS NULL OR m.section = $1
      -- Roster order, so two reads of the same group list it the same way round.
      ORDER BY u.employee_code NULLS LAST, u.name`,
    [section ?? null],
  );

  const byOverride = new Map<string, string[]>();
  for (const member of members) {
    const list = byOverride.get(member.override_id);
    if (list) list.push(member.user_id);
    else byOverride.set(member.override_id, [member.user_id]);
  }

  return rows.map((row) => ({
    id: row.id,
    section: row.section,
    label: row.label,
    values: overrideValues(row),
    memberIds: byOverride.get(row.id) ?? [],
  }));
}

/** A member id that is not somebody on this roster. */
export class UnknownMemberError extends Error {
  constructor(public readonly ids: string[]) {
    super('Some of the chosen employees are not on this roster.');
    this.name = 'UnknownMemberError';
  }
}

/**
 * The value columns, in one fixed order, so INSERT and UPDATE are written once each
 * and a section fills the ones it owns while the rest are written as NULL. The CHECK in
 * 0039 is what refuses a row whose section's group is incomplete.
 */
const VALUE_COLUMNS = [
  'week_off_days',
  'workday_start',
  'half_day_after',
  'absent_after',
  'min_full_day_minutes',
  'min_half_day_minutes',
  'require_face_punch',
  'require_location_punch',
  'require_qr_punch',
  'phone_with_card',
  'geofence_label',
  'geofence_lat',
  'geofence_lng',
  'geofence_radius_m',
  'geofence_strict',
  'paid_leave_per_month',
  'night_cutoff',
  'overtime_after_minutes',
  'overtime_cap_minutes',
  'overtime_needs_approval',
  'checkout_reminder_minutes',
] as const;

type ValueColumn = (typeof VALUE_COLUMNS)[number];

/** The `time` columns need a cast from their 'HH:MM' text; nothing else does. */
const TIME_COLUMNS: ReadonlySet<ValueColumn> = new Set([
  'workday_start',
  'half_day_after',
  'absent_after',
  'night_cutoff',
]);

function columnValues(variant: RuleVariant): Record<ValueColumn, unknown> {
  const columns = Object.fromEntries(VALUE_COLUMNS.map((c) => [c, null])) as Record<
    ValueColumn,
    unknown
  >;
  switch (variant.section) {
    case 'week':
      columns.week_off_days = variant.values.weekOffDays;
      break;
    case 'cutoffs':
      columns.workday_start = variant.values.workdayStart;
      columns.half_day_after = variant.values.halfDayAfter;
      columns.absent_after = variant.values.absentAfter;
      break;
    case 'hours':
      columns.min_full_day_minutes = variant.values.minFullDayMinutes;
      columns.min_half_day_minutes = variant.values.minHalfDayMinutes;
      break;
    case 'check':
      columns.require_face_punch = variant.values.requireFacePunch;
      columns.require_location_punch = variant.values.requireLocationPunch;
      columns.require_qr_punch = variant.values.requireQrPunch;
      // Only with Card scan (0044) — the CHECK refuses it on its own.
      columns.phone_with_card =
        variant.values.requireQrPunch && variant.values.phoneWithCard === true;
      break;
    case 'area':
      columns.geofence_label = variant.values.geofence.label;
      columns.geofence_lat = variant.values.geofence.lat;
      columns.geofence_lng = variant.values.geofence.lng;
      columns.geofence_radius_m = variant.values.geofence.radiusM;
      columns.geofence_strict = variant.values.geofence.strict;
      break;
    case 'leave':
      columns.paid_leave_per_month = variant.values.paidLeavePerMonth;
      break;
    case 'overtime':
      columns.night_cutoff = variant.values.nightCutoff;
      columns.overtime_after_minutes = variant.values.overtimeAfterMinutes;
      columns.overtime_cap_minutes = variant.values.overtimeCapMinutes;
      columns.overtime_needs_approval = variant.values.overtimeNeedsApproval;
      columns.checkout_reminder_minutes = variant.values.checkoutReminderMinutes;
      break;
  }
  return columns;
}

/** `$n` or `$n::time`, numbered from `offset + 1`, one per value column. */
function placeholders(offset: number): string[] {
  return VALUE_COLUMNS.map(
    (column, index) => `$${offset + index + 1}${TIME_COLUMNS.has(column) ? '::time' : ''}`,
  );
}

/**
 * REPLACES one section's variants with the list given — the list sent is the list that
 * stands afterwards.
 *
 * Replace-whole rather than diff, because the screen edits a section as one thing and
 * the invariant that matters (one variant per person per section) is a property of the
 * whole list. So: every membership in the section is cleared, each variant is kept by
 * id or created, and memberships are written back from scratch. An employee moved from
 * one group to another therefore never collides with their own old row.
 *
 * Ids the client sends for variants that no longer exist are not an error: the variant is
 * created afresh. Two owners editing at once is the only way it happens, and the second
 * save should win rather than fail.
 *
 * Runs inside the caller's transaction — this must land with the defaults it was saved
 * beside, or not at all.
 */
export async function replaceSectionOverrides(
  client: PoolClient,
  input: {
    companyId: string;
    section: RuleSection;
    variants: RuleVariant[];
    actorId: string;
  },
): Promise<void> {
  /*
   * EVERY MEMBER MUST BE ON THIS ROSTER. RLS scopes the lookup to the company, so an id
   * from another tenant simply fails to come back — the same shape as an id that was
   * never anybody's. Pending joiners and removed people are out too: a group is a rule
   * about staff, and neither is staff today. Deactivated people stay eligible so a
   * reactivation finds them in the group they left.
   */
  const wanted = [...new Set(input.variants.flatMap((v) => v.memberIds))];
  if (wanted.length > 0) {
    const { rows: known } = await client.query<{ id: string }>(
      `SELECT id FROM users
        WHERE id = ANY($1::uuid[]) AND status IN ('approved', 'inactive')`,
      [wanted],
    );
    const found = new Set(known.map((row) => row.id));
    const missing = wanted.filter((id) => !found.has(id));
    if (missing.length > 0) throw new UnknownMemberError(missing);
  }

  // Memberships first, for the reason in the header: a person who moves groups must not
  // collide with the row they are leaving.
  await client.query(`DELETE FROM rule_override_members WHERE section = $1`, [input.section]);

  const keptIds = input.variants.flatMap((v) => (v.id ? [v.id] : []));
  await client.query(
    `DELETE FROM rule_overrides
      WHERE section = $1 AND NOT (id = ANY($2::uuid[]))`,
    [input.section, keptIds],
  );

  for (const [position, variant] of input.variants.entries()) {
    const columns = columnValues(variant);
    const values = VALUE_COLUMNS.map((column) => columns[column]);
    const label = variant.label?.trim() || null;

    let id: string | undefined;
    if (variant.id) {
      const { rows } = await client.query<{ id: string }>(
        `UPDATE rule_overrides
            SET label = $3, position = $4, updated_at = now(),
                ${VALUE_COLUMNS.map((column, i) => `${column} = ${placeholders(4)[i]}`).join(', ')}
          WHERE id = $1 AND section = $2
          RETURNING id`,
        [variant.id, input.section, label, position, ...values],
      );
      id = rows[0]?.id;
    }

    if (!id) {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO rule_overrides
           (company_id, section, label, position, created_by, ${VALUE_COLUMNS.join(', ')})
         VALUES ($1, $2, $3, $4, $5, ${placeholders(5).join(', ')})
         RETURNING id`,
        [input.companyId, input.section, label, position, input.actorId, ...values],
      );
      id = rows[0]?.id;
      if (!id) throw new Error('rule_overrides insert returned no id');
    }

    await client.query(
      `INSERT INTO rule_override_members (override_id, section, company_id, user_id)
       SELECT $1, $2, $3, unnest($4::uuid[])`,
      [id, input.section, input.companyId, variant.memberIds],
    );
  }
}

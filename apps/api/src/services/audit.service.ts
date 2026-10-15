import type { PoolClient } from 'pg';

/**
 * Every mutating route writes an audit_log entry (coding conventions).
 *
 * UPDATE and DELETE on audit_log are revoked from the app role in 0002, so this can
 * only ever append — the application cannot rewrite history even with a bug. That is
 * what makes the owner's change-history drawer trustworthy rather than merely
 * intended.
 *
 * Takes a PoolClient rather than a Pool on purpose: the entry must be written inside
 * the same transaction as the change it describes. A separate connection could commit
 * the audit row for a change that then rolls back, or lose the audit row for a change
 * that commits.
 */

export interface AuditEntry {
  actorId: string | null;
  actorName: string | null;
  /**
   * 'viewer' is a delegate's session role. A delegate's CHANGE is recorded as 'owner' —
   * it ran with the owner's authority — with their name in `actorName` and their id in
   * audit_log.delegate_id, which the table fills itself from the transaction (0038).
   */
  actorRole: 'owner' | 'employee' | 'viewer' | null;
  /** Dotted and past-tense-ish: 'company.create', 'employee.approve', 'rules.update'. */
  action: string;
  entity: string;
  entityId: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  userAgent?: string | null;
}

export async function writeAudit(
  client: PoolClient,
  companyId: string,
  entry: AuditEntry,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log
       (company_id, actor_id, actor_name, actor_role, action, entity, entity_id,
        before, after, ip, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      companyId,
      entry.actorId,
      entry.actorName,
      entry.actorRole,
      entry.action,
      entry.entity,
      entry.entityId,
      entry.before === undefined ? null : JSON.stringify(entry.before),
      entry.after === undefined ? null : JSON.stringify(entry.after),
      entry.ip ?? null,
      entry.userAgent ?? null,
    ],
  );
}

/**
 * Field-level diff for the change-history drawer, which shows field / old / new.
 *
 * Redaction happens here rather than at each call site, because the audit row is the
 * one place a secret would be written down permanently and then displayed in a UI —
 * and audit_log rows cannot be deleted to clean up afterwards.
 */
const NEVER_AUDITED = new Set([
  'password',
  'passwordHash',
  'password_hash',
  'confirmPassword',
  'aadhaar',
  'aadhaar_cipher',
  'aadhaarCipher',
  'code',
  'otp',
]);

export function diff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const changedBefore: Record<string, unknown> = {};
  const changedAfter: Record<string, unknown> = {};

  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (NEVER_AUDITED.has(key)) continue;
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
    changedBefore[key] = before[key] ?? null;
    changedAfter[key] = after[key] ?? null;
  }

  return { before: changedBefore, after: changedAfter };
}

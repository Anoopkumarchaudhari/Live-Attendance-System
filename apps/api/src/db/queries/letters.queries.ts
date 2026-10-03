import type { PoolClient } from 'pg';
import type {
  LetterKind,
  LetterLetterhead,
  LetterPage,
  LetterTemplateRequest,
} from '@liveattendance/shared';

/**
 * Offer and leaving letters (0029).
 *
 * Nothing here names a company in a WHERE clause: every caller is inside `withTenant`, and
 * the policies on both tables supply it. The INSERTs carry `company_id` because WITH CHECK
 * needs a value to compare, not because the predicate is being written by hand.
 */

export interface LetterTemplate {
  design: number;
  letterhead: LetterLetterhead;
  pages: LetterPage[];
  updatedAt: string;
}

export interface LetterSigning {
  signatureKey: string | null;
  stampKey: string | null;
  signatoryName: string | null;
  signatoryTitle: string | null;
}

const NO_SIGNING: LetterSigning = {
  signatureKey: null,
  stampKey: null,
  signatoryName: null,
  signatoryTitle: null,
};

/** The saved wording for one kind of letter, or null when it has never been designed. */
export async function fetchLetterTemplate(
  client: PoolClient,
  kind: LetterKind,
): Promise<LetterTemplate | null> {
  const { rows } = await client.query(
    `SELECT design, letterhead, pages, updated_at FROM letter_templates WHERE kind = $1`,
    [kind],
  );
  const row = rows[0];
  if (!row) return null;

  return {
    design: Number(row.design),
    letterhead: row.letterhead as LetterLetterhead,
    pages: row.pages as LetterPage[],
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/**
 * Saves the wording, creating the row the first time.
 *
 * ONE STATEMENT, so "is there a template yet" is never a question a second request can
 * answer differently between the read and the write. `xmax = 0` is true only for a row
 * this statement inserted, which is how the caller learns whether to record a create or
 * an update without asking again.
 */
export async function saveLetterTemplate(
  client: PoolClient,
  input: { companyId: string; kind: LetterKind; userId: string; body: LetterTemplateRequest },
): Promise<{ created: boolean }> {
  const { rows } = await client.query<{ created: boolean }>(
    `INSERT INTO letter_templates (company_id, kind, design, letterhead, pages, updated_by)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
     ON CONFLICT (company_id, kind) DO UPDATE
       SET design     = EXCLUDED.design,
           letterhead = EXCLUDED.letterhead,
           pages      = EXCLUDED.pages,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()
     RETURNING (xmax = 0) AS created`,
    [
      input.companyId,
      input.kind,
      input.body.design,
      JSON.stringify(input.body.letterhead),
      JSON.stringify(input.body.pages),
      input.userId,
    ],
  );
  return { created: rows[0]?.created ?? false };
}

/**
 * Points an existing template at another of the ten designs.
 *
 * Returns the design it REPLACED, or null when there is no template to point — a design
 * with no wording under it is nothing a letter could be made from, so the caller refuses
 * rather than inventing a row.
 */
export async function setLetterDesign(
  client: PoolClient,
  input: { kind: LetterKind; design: number; userId: string },
): Promise<{ previous: number } | null> {
  const { rows } = await client.query<{ design: number }>(
    `SELECT design FROM letter_templates WHERE kind = $1 FOR UPDATE`,
    [input.kind],
  );
  const current = rows[0];
  if (!current) return null;

  await client.query(
    `UPDATE letter_templates
        SET design = $2, updated_by = $3, updated_at = now()
      WHERE kind = $1`,
    [input.kind, input.design, input.userId],
  );
  return { previous: Number(current.design) };
}

/** The signature, the stamp and the name under them. All null until something is set. */
export async function fetchLetterSigning(client: PoolClient): Promise<LetterSigning> {
  const { rows } = await client.query(
    `SELECT signature_key, stamp_key, signatory_name, signatory_title FROM letter_signing`,
  );
  const row = rows[0];
  if (!row) return NO_SIGNING;

  return {
    signatureKey: row.signature_key as string | null,
    stampKey: row.stamp_key as string | null,
    signatoryName: row.signatory_name as string | null,
    signatoryTitle: row.signatory_title as string | null,
  };
}

/** Writes the whole signing row. The caller merges; this only stores what it is given. */
export async function saveLetterSigning(
  client: PoolClient,
  companyId: string,
  next: LetterSigning,
): Promise<void> {
  await client.query(
    `INSERT INTO letter_signing
       (company_id, signature_key, stamp_key, signatory_name, signatory_title)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (company_id) DO UPDATE
       SET signature_key   = EXCLUDED.signature_key,
           stamp_key       = EXCLUDED.stamp_key,
           signatory_name  = EXCLUDED.signatory_name,
           signatory_title = EXCLUDED.signatory_title,
           updated_at      = now()`,
    [companyId, next.signatureKey, next.stampKey, next.signatoryName, next.signatoryTitle],
  );
}

/**
 * One person's record, as a letter needs it.
 *
 * NOT THE ROSTER ROW. The roster carries a photo and a face-enrolment flag and no address;
 * a letter wants the address and the pay in force, and has no use for the rest.
 *
 * `monthly_salary` is the compensation row in force on `asOf` and stays NULL when none is
 * set — the same rule as the roster, so a letter cannot print a salary of zero for
 * somebody whose pay was simply never entered.
 *
 * REMOVED PEOPLE ARE INCLUDED, which the roster's default is not. A leaving letter is
 * written for exactly the person who has just been taken off it. Their `email` column
 * holds a tombstone (0024), so `deleted_email` is what must be shown.
 */
export async function fetchLetterRecipient(client: PoolClient, userId: string, asOf: string) {
  const { rows } = await client.query(
    `SELECT u.id, u.name, u.employee_code,
            COALESCE(u.deleted_email, u.email) AS email,
            u.phone, u.department, u.joining_date, u.status,
            u.address_full, u.address_district, u.address_state,
            c.monthly_salary, c.allowance
       FROM users u
       LEFT JOIN LATERAL (
              SELECT monthly_salary, allowance
                FROM compensation
               WHERE user_id = u.id AND effective_from <= $2
               ORDER BY effective_from DESC
               LIMIT 1
            ) c ON true
      WHERE u.id = $1 AND u.status IN ('approved', 'inactive', 'deleted')`,
    [userId, asOf],
  );
  const row = rows[0];
  if (!row) return null;

  return {
    id: row.id as string,
    name: row.name as string,
    employeeCode: row.employee_code as string | null,
    email: String(row.email),
    phone: row.phone as string | null,
    department: row.department as string | null,
    joiningDate: row.joining_date as string | null,
    status: row.status as string,
    address: {
      full: row.address_full as string | null,
      district: row.address_district as string | null,
      state: row.address_state as string | null,
    },
    monthlySalary: row.monthly_salary as string | null,
    allowance: row.allowance as string | null,
  };
}

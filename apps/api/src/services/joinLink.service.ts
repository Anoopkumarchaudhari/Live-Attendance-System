import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

/**
 * The company's QR join link (0042) — `/join/<token>`.
 *
 * The token is 18 random bytes as base64url: 24 characters, 144 bits. Unguessable, so
 * the public routes that take it need no company-code style enumeration defence, and
 * short enough to keep the QR small and easy to scan from across a room.
 */

export interface JoinLink {
  token: string;
  createdAt: Date;
}

export function newJoinToken(): string {
  return randomBytes(18).toString('base64url');
}

/**
 * The company's link, created on first ask. Two tabs asking at once both end up reading
 * the same row: the second INSERT is a no-op, and the SELECT after it sees the winner.
 */
export async function joinLinkFor(client: PoolClient, companyId: string): Promise<JoinLink> {
  const read = () =>
    client.query<{ token: string; created_at: Date }>(
      `SELECT token, created_at FROM company_join_links WHERE company_id = $1`,
      [companyId],
    );
  let { rows } = await read();
  if (!rows[0]) {
    await client.query(
      `INSERT INTO company_join_links (company_id, token) VALUES ($1, $2)
       ON CONFLICT (company_id) DO NOTHING`,
      [companyId, newJoinToken()],
    );
    ({ rows } = await read());
  }
  const row = rows[0];
  if (!row) throw new Error('join link vanished between insert and select');
  return { token: row.token, createdAt: row.created_at };
}

/** A new token for the company. The old one stops working the moment this commits. */
export async function rotateJoinLink(client: PoolClient, companyId: string): Promise<JoinLink> {
  const { rows } = await client.query<{ token: string; created_at: Date }>(
    `INSERT INTO company_join_links (company_id, token) VALUES ($1, $2)
     ON CONFLICT (company_id) DO UPDATE SET token = EXCLUDED.token, created_at = now()
     RETURNING token, created_at`,
    [companyId, newJoinToken()],
  );
  const row = rows[0];
  if (!row) throw new Error('join link rotation returned nothing');
  return { token: row.token, createdAt: row.created_at };
}

/**
 * Which company a scanned token belongs to — ACTIVE companies only, so a switched-off
 * company's posters stop working with it. Null for anything else, and the caller says
 * the same thing for every null: a wrong token and an inactive company must not be
 * distinguishable from outside.
 */
export async function companyForJoinToken(
  pool: Pool,
  token: string,
): Promise<{ id: string; name: string; ownerEmail: string | null } | null> {
  const { rows } = await pool.query<{ id: string; name: string; owner_email: string | null }>(
    `SELECT c.id, c.name, od.email AS owner_email
       FROM company_join_links l
       JOIN companies c ON c.id = l.company_id
       LEFT JOIN owner_directory od ON od.company_id = c.id
      WHERE l.token = $1 AND c.status = 'active'`,
    [token],
  );
  const row = rows[0];
  return row ? { id: row.id, name: row.name, ownerEmail: row.owner_email } : null;
}

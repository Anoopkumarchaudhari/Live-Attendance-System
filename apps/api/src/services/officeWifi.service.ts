import type { PoolClient } from 'pg';
import {
  MAX_OFFICE_NETWORKS,
  WIFI_TRUST_AFTER_PEOPLE,
  type OfficeNetwork,
  type WifiEvidence,
} from '@liveattendance/shared';
import type { OfficeWifi } from './rules.service.js';

/**
 * Office Wi-Fi (migration 0046): how a punch's Wi-Fi is judged, how access points are
 * learned, and the owner's list. The migration explains the model; in short, the NAME is
 * the owner's, the access points are trusted when the owner added them or when enough
 * different people have been seen on them inside the office area.
 */

export type WifiJudgement =
  /** A trusted access point of one of the office's names: the person is at the office. */
  | { kind: 'trusted'; networkId: string; name: string }
  /** The office's name, an access point not trusted yet: proves nothing, may be learned. */
  | { kind: 'named'; networkId: string }
  | { kind: 'unknown' };

/**
 * Pure, and in memory: the office's Wi-Fi comes from the rules cache, so this adds no
 * query to a punch and works while the database is down (invariant 3).
 *
 * THE ACCESS POINT MUST BELONG TO THE NAME. A trusted router reported under another
 * name is not a match: the pair is what was learned.
 */
export function judgeWifi(office: OfficeWifi, evidence: WifiEvidence): WifiJudgement {
  const network = office.networks.find((n) => n.ssid === evidence.ssid);
  if (!network) return { kind: 'unknown' };
  const trusted = office.trusted.some(
    (ap) => ap.networkId === network.id && ap.bssid === evidence.bssid,
  );
  return trusted
    ? { kind: 'trusted', networkId: network.id, name: network.label ?? network.ssid }
    : { kind: 'named', networkId: network.id };
}

/**
 * Untrusted access points a name may collect from punches. A real office has tens; the
 * bound keeps a name being sprayed with made-up addresses from growing without end.
 */
const MAX_LEARNING_PER_NETWORK = 200;

/**
 * "This person punched on this access point, inside the office area."
 *
 * Runs in the EMPLOYEE'S context: the own_sighting policy lets a person record only
 * themselves, so nobody can make up the three. Idempotent (one row per access point per
 * person). Returns true when the access point is now trusted after this new sighting, so
 * the caller can drop the cached rules and the next punch sees it.
 */
export async function recordSighting(
  client: PoolClient,
  input: { companyId: string; networkId: string; bssid: string; userId: string },
): Promise<boolean> {
  const { rowCount } = await client.query(
    `INSERT INTO office_wifi_sightings (network_id, company_id, bssid, user_id)
     SELECT $1, $2, $3, $4
      WHERE EXISTS (SELECT 1 FROM office_wifi_sightings
                     WHERE network_id = $1 AND bssid = $3)
         OR (SELECT count(DISTINCT bssid) FROM office_wifi_sightings
              WHERE network_id = $1) < $5
     ON CONFLICT DO NOTHING`,
    [input.networkId, input.companyId, input.bssid, input.userId, MAX_LEARNING_PER_NETWORK],
  );
  if (!rowCount) return false;

  const { rows } = await client.query<{ people: string }>(
    `SELECT count(*)::text AS people FROM office_wifi_sightings
      WHERE network_id = $1 AND bssid = $2`,
    [input.networkId, input.bssid],
  );
  // At or past the line, not only exactly on it: two people crossing it at once each see
  // the other's row or not, and a needless cache drop is cheaper than a missed one.
  return Number(rows[0]?.people ?? 0) >= WIFI_TRUST_AFTER_PEOPLE;
}

// ---------------------------------------------------------------------------
// The owner's list
// ---------------------------------------------------------------------------

export async function fetchOfficeNetworks(client: PoolClient): Promise<OfficeNetwork[]> {
  const { rows: networks } = await client.query<{
    id: string;
    ssid: string;
    label: string | null;
    created_at: Date;
  }>(`SELECT id, ssid, label, created_at FROM office_networks ORDER BY created_at`);

  const { rows: points } = await client.query<{
    network_id: string;
    bssid: string;
    by_owner: boolean;
    people: number;
    since: Date;
  }>(
    `SELECT network_id, bssid, bool_or(by_owner) AS by_owner,
            count(user_id)::int AS people, min(since) AS since
       FROM (SELECT network_id, bssid, true AS by_owner, NULL::uuid AS user_id,
                    added_at AS since
               FROM office_wifi_bssids
             UNION ALL
             SELECT network_id, bssid, false, user_id, first_seen_at
               FROM office_wifi_sightings) AS seen
      GROUP BY network_id, bssid
      ORDER BY min(since)`,
  );

  return networks.map((network) => ({
    id: network.id,
    ssid: network.ssid,
    label: network.label,
    createdAt: network.created_at.toISOString(),
    accessPoints: points
      .filter((point) => point.network_id === network.id)
      .map((point) => ({
        bssid: point.bssid,
        addedBy: point.by_owner ? ('owner' as const) : ('learned' as const),
        people: point.people,
        trusted: point.by_owner || point.people >= WIFI_TRUST_AFTER_PEOPLE,
        since: point.since.toISOString(),
      })),
  }));
}

export type AddNetworkResult = { ok: true; id: string } | { ok: false; code: 'DUPLICATE' | 'TOO_MANY' };

export async function addOfficeNetwork(
  client: PoolClient,
  input: { companyId: string; ssid: string; label: string | null; createdBy: string | null },
): Promise<AddNetworkResult> {
  const { rows: count } = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM office_networks`,
  );
  if ((count[0]?.n ?? 0) >= MAX_OFFICE_NETWORKS) return { ok: false, code: 'TOO_MANY' };

  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO office_networks (company_id, ssid, label, created_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (company_id, ssid) DO NOTHING
     RETURNING id`,
    [input.companyId, input.ssid, input.label, input.createdBy],
  );
  const id = rows[0]?.id;
  return id ? { ok: true, id } : { ok: false, code: 'DUPLICATE' };
}

/** The name and everything learned under it (ON DELETE CASCADE). */
export async function deleteOfficeNetwork(
  client: PoolClient,
  id: string,
): Promise<{ ssid: string } | null> {
  const { rows } = await client.query<{ ssid: string }>(
    `DELETE FROM office_networks WHERE id = $1 RETURNING ssid`,
    [id],
  );
  return rows[0] ?? null;
}

export async function addAccessPoint(
  client: PoolClient,
  input: { companyId: string; networkId: string; bssid: string; addedBy: string | null },
): Promise<boolean> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM office_networks WHERE id = $1`,
    [input.networkId],
  );
  if (!rows[0]) return false;
  await client.query(
    `INSERT INTO office_wifi_bssids (network_id, company_id, bssid, added_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING`,
    [input.networkId, input.companyId, input.bssid, input.addedBy],
  );
  return true;
}

/**
 * Forgets an access point: the owner's entry and every sighting. A router that is still
 * on the wall is learned again from the next punches; a hotspot is not.
 */
export async function removeAccessPoint(
  client: PoolClient,
  networkId: string,
  bssid: string,
): Promise<boolean> {
  const owner = await client.query(
    `DELETE FROM office_wifi_bssids WHERE network_id = $1 AND bssid = $2`,
    [networkId, bssid],
  );
  const seen = await client.query(
    `DELETE FROM office_wifi_sightings WHERE network_id = $1 AND bssid = $2`,
    [networkId, bssid],
  );
  return Boolean(owner.rowCount) || Boolean(seen.rowCount);
}

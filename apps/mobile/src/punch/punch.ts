import * as Crypto from 'expo-crypto';
import type { Coordinates, PunchRequest, WifiEvidence } from '@liveattendance/shared';
import { api } from '../api/client';

export interface PunchResponse {
  accepted: boolean;
  workDate: string;
  punchType: 'in' | 'out';
  queued: boolean;
  duplicate: boolean;
  geofence: { flagged: boolean; distance: number | null; radius: number };
  /** The office Wi-Fi that vouched for the place (0046), by the owner's name for it. */
  wifi?: { network: string } | null;
}

/** One punch, as it was at the tap. */
export interface Punch {
  direction: 'in' | 'out';
  /** The idempotency key: made once, at the tap, and never made again. */
  clientEventId: string;
  /** The moment the button was pressed. The server dates the punch by it. */
  punchedAt: string;
  coords: Coordinates;
  lateReason?: string;
  /** The Wi-Fi the phone was on at the tap (0046). Read once, like the position. */
  wifi?: WifiEvidence;
}

/**
 * A new punch. The id and the time are fixed HERE, at the tap, and never change
 * (DEVELOPMENT.md, rule 3). `client_event_id` is unique in the database, so a punch that
 * arrives twice (sent, the reply lost, sent again from the queue) is stored once.
 */
export function newPunch(
  direction: 'in' | 'out',
  coords: Coordinates,
  wifi: WifiEvidence | null = null,
): Punch {
  return {
    direction,
    clientEventId: Crypto.randomUUID(),
    punchedAt: new Date().toISOString(),
    coords,
    ...(wifi ? { wifi } : {}),
  };
}

/**
 * Sends one punch. The same call sends it the first time, again with a late reason
 * added, and from the queue later: always with its own id and time.
 *
 * `photoKey: null` because the app takes no photo. A company with face check-in is sent
 * to the website before it gets here (see punchMode).
 */
export function sendPunch(punch: Punch): Promise<PunchResponse> {
  const body: PunchRequest = {
    photoKey: null,
    coords: punch.coords,
    clientEventId: punch.clientEventId,
    punchedAt: punch.punchedAt,
    ...(punch.lateReason ? { lateReason: punch.lateReason } : {}),
    ...(punch.wifi ? { wifi: punch.wifi } : {}),
  };
  return api<PunchResponse>(`/attendance/check-${punch.direction}`, { method: 'POST', body });
}

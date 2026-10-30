/**
 * The card scan's one decision: given what has already been recorded for this person
 * today, is the next scan a check-in, a check-out, or nothing at all?
 *
 * Pure, so it can be tested against a clock it is handed. The route feeds it the day's
 * punches from PostgreSQL merged with the ones still in this process's outbox — see the
 * route for why both are needed.
 */

export interface ScannedPunch {
  punchType: 'in' | 'out';
  /** ISO instant. */
  punchedAt: string;
}

/**
 * Two reads of the same card inside this window are one presentation of it.
 *
 * A gate scanner sees a card for as long as it is held up, and a reader that fired on
 * every frame would check somebody in and straight back out again. Two minutes is well
 * past any fumble at the door and well short of the shortest shift anybody records.
 */
export const SCAN_MIN_GAP_MS = 2 * 60 * 1000;

export type ScanDecision =
  | { ok: true; punchType: 'in' | 'out' }
  | { ok: false; code: 'SCANNED_JUST_NOW' | 'DAY_COMPLETE'; lastAt: string };

export function nextScanDirection(punches: readonly ScannedPunch[], now: Date): ScanDecision {
  const ordered = [...punches].sort(
    (a, b) => new Date(a.punchedAt).getTime() - new Date(b.punchedAt).getTime(),
  );
  const last = ordered[ordered.length - 1];

  if (last && now.getTime() - new Date(last.punchedAt).getTime() < SCAN_MIN_GAP_MS) {
    return { ok: false, code: 'SCANNED_JUST_NOW', lastAt: last.punchedAt };
  }

  /*
   * The same shape the day derives to: the first 'in' opens it, the last 'out' closes
   * it, and a closed day takes nothing more — the client state machine offers nothing
   * after check-out for the same reason, and the gate should not be a way round it.
   */
  const hasIn = ordered.some((p) => p.punchType === 'in');
  if (!hasIn) return { ok: true, punchType: 'in' };

  const hasOut = ordered.some((p) => p.punchType === 'out');
  if (hasOut && last) return { ok: false, code: 'DAY_COMPLETE', lastAt: last.punchedAt };

  return { ok: true, punchType: 'out' };
}

/** The union of two punch lists, one row per client event id. */
export function mergePunches(
  ...lists: readonly (readonly (ScannedPunch & { clientEventId: string })[])[]
): ScannedPunch[] {
  const seen = new Map<string, ScannedPunch>();
  for (const list of lists) {
    for (const punch of list) {
      if (!seen.has(punch.clientEventId)) {
        seen.set(punch.clientEventId, { punchType: punch.punchType, punchedAt: punch.punchedAt });
      }
    }
  }
  return [...seen.values()];
}

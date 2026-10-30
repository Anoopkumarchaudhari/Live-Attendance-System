/**
 * The card scanner's pure parts: what a QR code has to say to be one of ours, and how
 * the outcome of a scan is worded.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The employee id inside a card's QR code, or null when the code is something else.
 *
 * A card's QR is the console link for that person (lib/employeeCard.ts): any origin,
 * the employees path, and the id in the `employee` query parameter. The origin is not
 * checked — a card printed from the office's local address still belongs to the same
 * roster, and the server decides whether the id is on it. A bare id is accepted too, so
 * a code that was retyped or printed by another tool still scans.
 */
export function employeeIdFromCard(text: string): string | null {
  const trimmed = text.trim();
  if (UUID.test(trimmed)) return trimmed.toLowerCase();
  try {
    const url = new URL(trimmed);
    if (!url.pathname.endsWith('/owner/employees')) return null;
    const id = url.searchParams.get('employee');
    return id && UUID.test(id) ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

export interface ScanOutcome {
  tone: 'success' | 'error' | 'info';
  title: string;
  detail: string;
  /** The server's code on a refusal, so the screen can offer the fix for one of them. */
  code?: string;
  /** Who, when the server could name them. */
  employee?: { id: string; name: string; employeeCode: string | null; photoUrl: string | null };
  at: number;
}

/** "09:01 AM" in the company's zone — the same shape every time column in the app uses. */
export function scanClock(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: timezone,
  }).format(new Date(iso));
}

export interface ScanRecorded {
  employee: { id: string; name: string; employeeCode: string | null; photoUrl: string | null };
  punchType: 'in' | 'out';
  punchedAt: string;
  duplicate?: boolean;
  late: { halfDayAfter: string; lateByMinutes: number } | null;
  geofence: { flagged: boolean; distance: number | null };
}

/** What a recorded scan says — one line the gate can read at arm's length. */
export function recordedOutcome(result: ScanRecorded, timezone: string, now = Date.now()): ScanOutcome {
  const when = scanClock(result.punchedAt, timezone);
  const verb = result.punchType === 'in' ? 'Checked in' : 'Checked out';
  const notes: string[] = [];
  if (result.late) notes.push('after the half-day cutoff, so today counts as a half day');
  if (result.geofence.flagged && result.geofence.distance !== null) {
    notes.push(`the scanner was about ${result.geofence.distance} m from the office`);
  }
  return {
    tone: 'success',
    title: `${verb} ${when}`,
    detail: notes.length
      ? `Recorded, ${notes.join(', and ')}.`
      : `${result.employee.name}'s ${result.punchType === 'in' ? 'arrival' : 'departure'} is recorded.`,
    employee: result.employee,
    at: now,
  };
}

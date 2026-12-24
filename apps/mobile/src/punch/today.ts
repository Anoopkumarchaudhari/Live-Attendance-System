import { localClock } from '../auto/window';

/**
 * Today's state, derived from GET /me/attendance. The same rules as the website's
 * punch state machine (apps/web/components/attendance/punchState.ts): one check-in and
 * one check-out a day, and never both buttons tappable at once. The server enforces
 * the same rules; this only decides what the screen offers.
 */

export interface AttendanceRow {
  id: string;
  workDate: string;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  dayStatus: string | null;
  liveStatus: 'not_started' | 'live' | 'checked_out' | 'leave';
  isLate: boolean;
  lateByMinutes: number | null;
  /** What they said about arriving late. `editable` is true for today only. */
  lateReason: { text: string; at: string; editable: boolean } | null;
}

export interface AttendanceResponse {
  today: string;
  timezone: string;
  period: { from: string; to: string };
  /** A shift still open: today's, or last night's when it runs past midnight. */
  openShift: { id: string; workDate: string; firstIn: string; workedMinutes: number } | null;
  rows: AttendanceRow[];
}

/** The subset of GET /me/rules the punch screen reads. */
export interface MyRules {
  requireFacePunch: boolean;
  requireLocationPunch: boolean;
  requireQrPunch: boolean;
  phoneWithCard: boolean;
  geofence: { label: string | null; lat: number | null; lng: number | null; radiusM: number; strict: boolean };
  timezone: string;
  /** 0 = Sunday. */
  weekOffDays: number[];
  /** 'HH:MM', the company's local time. */
  workdayStart: string;
  /** 'HH:MM': arriving after it is late. Absent from rules kept by an older version. */
  halfDayAfter?: string;
  absentAfter: string;
  minFullDayMinutes: number;
  /** 'HH:MM': until then a check-out still ends last night's shift. Absent from an older API. */
  nightCutoff?: string;
  /** Absent from an older API. */
  checkoutReminderMinutes?: number;
  /** 0046: office Wi-Fi counts, and the names to look for. Absent from an older API. */
  wifiPunch?: boolean;
  officeWifiNames?: string[];
  /** 0046: whether check-out must be inside the area. Absent from an older API: true. */
  checkoutLocation?: boolean;
  /** 0047: a late arrival is asked why, after the check-in is recorded. Absent from an older API. */
  lateReasonRequired?: boolean;
}

/**
 * `onPhone` marks a state that includes a punch still queued on the phone (outbox.ts):
 * recorded at the tap, not yet on the server.
 */
export type TodayState =
  | { kind: 'not_started' }
  | { kind: 'live'; firstIn: string; workDate: string; overnight: boolean; onPhone?: boolean }
  | {
      kind: 'checked_out';
      firstIn: string;
      lastOut: string;
      workedMinutes: number;
      onPhone?: boolean;
    }
  | { kind: 'leave' };

/** A queued punch, as far as the day's state needs it. */
export interface QueuedForToday {
  direction: 'in' | 'out';
  punchedAt: string;
  /** Its date in the company's zone (localDateOf). */
  workDate: string;
}

/**
 * The server's day with the phone's queued punches laid over it, oldest first. Without
 * this, a check-in made offline would leave CHECK IN on screen, and the person would
 * tap it again; with it, they see they are checked in and can check out, offline too.
 *
 * `lastNight` (beforeNightCutoff): a check-in queued yesterday is still running.
 */
export function todayState(
  data: AttendanceResponse,
  queued: QueuedForToday[] = [],
  lastNight = false,
): TodayState {
  let state = serverState(data);
  for (const punch of queued) {
    const overnight = lastNight && punch.workDate === dayBefore(data.today);
    if (punch.direction === 'in' && state.kind === 'not_started' && (overnight || punch.workDate === data.today)) {
      state = { kind: 'live', firstIn: punch.punchedAt, workDate: punch.workDate, overnight, onPhone: true };
    } else if (punch.direction === 'out' && state.kind === 'live' && state.overnight) {
      // That ended YESTERDAY's shift: today is as the server has it, open for tonight.
      state = serverState({ ...data, openShift: null });
    } else if (punch.direction === 'out' && state.kind === 'live') {
      state = {
        kind: 'checked_out',
        firstIn: state.firstIn,
        lastOut: punch.punchedAt,
        workedMinutes:
          (new Date(punch.punchedAt).getTime() - new Date(state.firstIn).getTime()) / 60_000,
        onPhone: true,
      };
    }
  }
  return state;
}

/** '2026-12-24' → '2026-12-23'. */
export function dayBefore(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/**
 * Whether a shift from yesterday can still be running: before the company's night cut-off,
 * the server's isBeforeNightCutoff with its default. After it the server closes the shift.
 */
export function beforeNightCutoff(
  now: Date,
  rules: { timezone: string; nightCutoff?: string | undefined },
): boolean {
  const [h, m] = (rules.nightCutoff ?? '04:00').split(':').map(Number);
  return localClock(now, rules.timezone).minutes < (h ?? 0) * 60 + (m ?? 0);
}

function serverState(data: AttendanceResponse): TodayState {
  if (data.openShift) {
    return {
      kind: 'live',
      firstIn: data.openShift.firstIn,
      workDate: data.openShift.workDate,
      overnight: data.openShift.workDate !== data.today,
    };
  }
  const row = data.rows.find((r) => r.workDate === data.today);
  if (row?.liveStatus === 'leave') return { kind: 'leave' };
  if (row?.firstIn && row.lastOut) {
    return {
      kind: 'checked_out',
      firstIn: row.firstIn,
      lastOut: row.lastOut,
      workedMinutes: row.workedMinutes,
    };
  }
  if (row?.firstIn) {
    return { kind: 'live', firstIn: row.firstIn, workDate: row.workDate, overnight: false };
  }
  return { kind: 'not_started' };
}

/**
 * Sixty seconds between a check-in and the check-out, as on the website. A slow
 * connection makes people tap twice, and the second tap must not end the day it
 * just started.
 */
export const OPPOSITE_PUNCH_COOLDOWN_MS = 60_000;

export function checkoutAvailableIn(state: TodayState, now: number): number {
  if (state.kind !== 'live') return 0;
  return Math.max(0, new Date(state.firstIn).getTime() + OPPOSITE_PUNCH_COOLDOWN_MS - now);
}

/**
 * How the company wants this person to punch.
 *
 *   phone:     the Check in / Check out buttons
 *   scan_only: the card is scanned at the gate; the app only shows the day
 *   face:      a face check is required, which the app can't do yet (phase 3b)
 */
export function punchMode(rules: MyRules): 'phone' | 'scan_only' | 'face' {
  if (rules.requireQrPunch && !rules.phoneWithCard) return 'scan_only';
  if (rules.requireFacePunch) return 'face';
  return 'phone';
}

interface Asked {
  data: unknown;
  error: unknown;
}

/**
 * Whether Live has everything to show: the day, the rules, and where the phone is when the
 * company has an office area. A failure counts as an answer, so it is shown and not waited on.
 */
export function liveLoaded(
  day: Asked,
  rules: Asked,
  place: { needed: boolean; fix: unknown; problem: unknown },
): boolean {
  const answered = (asked: Asked) => asked.data !== null || asked.error !== null;
  return answered(day) && answered(rules) && (!place.needed || place.fix !== null || place.problem !== null);
}

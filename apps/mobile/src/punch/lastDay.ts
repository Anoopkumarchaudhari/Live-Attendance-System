import * as FileSystem from 'expo-file-system/legacy';
import { dayBefore, type AttendanceResponse } from './today';

/**
 * The last good GET /me/attendance, kept on the phone (beside the outbox), so a launch
 * with no signal still shows the day and its Check in / Check out tiles (VIS-001).
 */
function pathOf(userId: string): string {
  return `${FileSystem.documentDirectory ?? ''}last-day-${userId}.json`;
}

export async function saveLastDay(userId: string, data: AttendanceResponse): Promise<void> {
  try {
    await FileSystem.writeAsStringAsync(pathOf(userId), JSON.stringify(data));
  } catch {
    // Only a copy for the next offline launch: losing it costs nothing now.
  }
}

export async function readLastDay(userId: string): Promise<AttendanceResponse | null> {
  try {
    return JSON.parse(await FileSystem.readAsStringAsync(pathOf(userId))) as AttendanceResponse;
  } catch {
    return null;
  }
}

/**
 * The day to draw when the server can't be reached: the kept copy if it is today's,
 * otherwise a day with nothing recorded yet. The server decides every punch anyway, and
 * punches made now are laid over this by todayState().
 *
 * Yesterday's open shift stays open until the night cut-off (`lastNight`), so a night
 * worker can check out. After it the server has closed that shift, and so does this.
 */
export function offlineDay(
  kept: AttendanceResponse | null,
  localToday: string,
  timezone: string,
  lastNight: boolean,
): AttendanceResponse {
  const open = kept?.openShift;
  const running = open && (open.workDate === localToday || (lastNight && open.workDate === dayBefore(localToday)));
  const openShift = running ? open : null;
  if (kept && kept.today === localToday) return { ...kept, openShift };
  return {
    today: localToday,
    timezone,
    period: { from: localToday, to: localToday },
    openShift,
    rows: [],
  };
}

/**
 * HOW A DATE IS WRITTEN IN THIS PRODUCT: dd-mm-yyyy.
 *
 * One format, on every screen either console shows, because the two audiences read them
 * against each other — an owner correcting a row is looking at the same day the employee
 * is querying. The app used to mix three: the ISO '2026-08-05' straight from the API on
 * the attendance tables, '05 Aug 2026' on the requests queue, and whatever
 * `toLocaleDateString()` produced for the visitor's own locale on the profile screens.
 * That last one is the worst of the three: an en-US browser renders 08-05-2026 for the
 * fifth of August, which is a real date in the same month and reads as correct.
 *
 * There is NO NO-DIRECTIVE ACCIDENT here — this file deliberately has no 'use client'.
 * These are pure functions with no state, imported by server and client components alike,
 * and putting them in lib/useApi.ts (which is a client module) would make a server
 * component importing one get a client reference it cannot call.
 */

/** A calendar day as the API sends it: 'YYYY-MM-DD', with or without a time after it. */
const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * dd-mm-yyyy.
 *
 * @param value A calendar day ('2026-08-05') or an instant ('2026-08-05T09:12:30Z').
 * @param timezone Applied to INSTANTS only. A calendar day is not a moment in time —
 *   '2026-08-05' is the fifth of August in every zone — so converting one would be a
 *   category error, and one that silently shifts a whole month's rows by a day for any
 *   company west of UTC. Instants genuinely need it: 00:30 IST is still the previous
 *   date in UTC, so a punch photo taken just after midnight is filed a day early
 *   without it.
 */
export function formatDate(
  value: string | null | undefined,
  timezone?: string,
): string {
  // The em dash means "no value", never a placeholder date. Same rule as formatMoney.
  if (!value) return '—';

  const day = CALENDAR_DAY.exec(value);
  if (day) return `${day[3]}-${day[2]}-${day[1]}`;

  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return value;

  /*
   * en-GB, not en-IN. Both are day-first, but en-IN's separator has moved between ICU
   * versions and Node builds — it renders 05/08/2026 in some and 5/8/2026 in others,
   * and the unpadded form breaks the tabular alignment every one of these columns is
   * built on. en-GB is 2-digit and stable, and the parts are reassembled below anyway.
   */
  const parts = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...(timezone ? { timeZone: timezone } : {}),
  }).formatToParts(instant);

  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('day')}-${pick('month')}-${pick('year')}`;
}

/** dd-mm-yyyy HH:mm, 24-hour — for audit trails, where the time is half the fact. */
export function formatDateTime(
  value: string | null | undefined,
  timezone?: string,
): string {
  if (!value) return '—';
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return value;

  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(timezone ? { timeZone: timezone } : {}),
  }).format(instant);

  return `${formatDate(value, timezone)} ${time}`;
}

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/**
 * Which day of the week a calendar date fell on.
 *
 * Computed in UTC from the date parts, not by parsing and formatting in the host zone.
 * `new Date('2026-08-02')` is midnight UTC, which is still the 1st in Mumbai — a browser
 * anywhere west of Greenwich would label every cell with the previous day's name.
 */
export function weekdayOf(calendarDate: string): number {
  const day = CALENDAR_DAY.exec(calendarDate);
  if (!day) return new Date(calendarDate).getUTCDay();
  return new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]))).getUTCDay();
}

export function weekdayName(calendarDate: string): string {
  return WEEKDAYS[weekdayOf(calendarDate)] ?? '';
}

/** 'Sun', 'Mon' — the calendar column headings and the tight cells under them. */
export function weekdayShort(calendarDate: string): string {
  return weekdayName(calendarDate).slice(0, 3);
}

export const WEEKDAY_NAMES = WEEKDAYS;

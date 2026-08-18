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
 * Formatters, built once per (locale, zone) instead of once per call.
 *
 * `new Intl.DateTimeFormat(...)` is one of the most expensive things in the standard
 * library — it resolves a locale and compiles a pattern — while formatting through an
 * existing one is cheap. lib/useApi.ts hoists its two for exactly this reason and says
 * so; this file was still constructing one on every call that reached an instant, and
 * the calls that do are per-ROW: the audit trail on the profile screen, the read
 * receipts beside each name on a notice.
 *
 * Keyed by zone because the zone is the only option that varies — everything else about
 * each formatter is fixed above. One entry in practice, since a session belongs to one
 * company, but keyed properly so a screen showing two does not thrash a single slot.
 */
const DAY_BY_ZONE = new Map<string, Intl.DateTimeFormat>();
const CLOCK_BY_ZONE = new Map<string, Intl.DateTimeFormat>();

function formatterFor(
  cache: Map<string, Intl.DateTimeFormat>,
  locale: string,
  options: Intl.DateTimeFormatOptions,
  timezone: string | undefined,
): Intl.DateTimeFormat {
  // '' is the "no zone given" key — distinct from any real IANA name, and it keeps the
  // map one level deep rather than needing a nullable key.
  const key = timezone ?? '';
  let formatter = cache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      ...options,
      ...(timezone ? { timeZone: timezone } : {}),
    });
    cache.set(key, formatter);
  }
  return formatter;
}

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
  const parts = formatterFor(
    DAY_BY_ZONE,
    'en-GB',
    { day: '2-digit', month: '2-digit', year: 'numeric' },
    timezone,
  ).formatToParts(instant);

  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('day')}-${pick('month')}-${pick('year')}`;
}

/**
 * dd-mm-yyyy hh:mm AM/PM — for audit trails, where the time is half the fact.
 *
 * 12-hour like every other time the product shows. It was 24-hour on the reasoning
 * that an audit trail is for careful reading, but that argument cuts the other way:
 * the one screen where somebody is reconciling a timestamp against their memory of the
 * afternoon is the worst place to make them subtract twelve, and a product that writes
 * the same instant two ways depending on the screen invites exactly the misreading the
 * header of this file exists to prevent.
 */
export function formatDateTime(
  value: string | null | undefined,
  timezone?: string,
): string {
  if (!value) return '—';
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return value;

  const time = formatterFor(
    CLOCK_BY_ZONE,
    'en-US',
    { hour: '2-digit', minute: '2-digit', hour12: true },
    timezone,
  ).format(instant);

  return `${formatDate(value, timezone)} ${time}`;
}

/**
 * A wall-clock rule time — 'HH:MM' as the API stores it — written the way people say it.
 *
 * 12-HOUR WITH A SUFFIX, because these are read by staff rather than by operators. The
 * rules screen printed "Absent if you arrive after 16:15", and somebody who has never
 * had to subtract twelve reads that as a quarter past four in the morning or gives up.
 * "4:15 PM" is the same fact and needs no arithmetic.
 *
 * Not an Intl call, deliberately: these strings are already wall-clock in the company's
 * zone, so handing them to a formatter would mean inventing a date to attach them to and
 * then converting it back out of whatever zone that landed in.
 */
const HH_MM = /^(\d{1,2}):(\d{2})/;

export function formatHhMm(value: string | null | undefined): string {
  if (!value) return '—';
  const parts = HH_MM.exec(value);
  if (!parts) return value;

  const hour = Number(parts[1]);
  if (!Number.isFinite(hour) || hour > 23) return value;

  // Midnight and noon are the two that catch a naive `hour % 12`: both land on 0, and
  // "0:00 AM" is not a time anybody writes.
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${parts[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

/**
 * Worked time as hh:mm — "08:05", never "8.1".
 *
 * WHY NOT DECIMAL HOURS, which is what every one of these columns used to print. 8.7
 * is not a length of time anybody has ever worked; it is 8 hours and 42 minutes wearing
 * a disguise, and the conversion is a two-step division somebody does in their head
 * wrongly. This is the figure an employee checks their day against and an owner reads a
 * month of, and both of them think in hours and minutes.
 *
 * ZERO-PADDED HOURS, so the colons line up down a `.tnum` column: 08:05 above 12:30
 * above 164:30. Unpadded, every row starts in a different place and the column stops
 * being scannable, which is the only reason to have a column rather than a sentence.
 *
 * NOT `formatHhMm`, which is next door and does a different job: that one prints a
 * wall-clock RULE time ('09:15' -> '9:15 AM') and its whole purpose is the AM/PM
 * suffix. A duration has no meridiem — "8:05 AM of work" is nonsense — so the two
 * cannot share an implementation however similar the strings look.
 */
export function formatWorkedHours(minutes: number): string {
  // Clamped rather than trusted: a negative total can only come from a bug upstream,
  // and "-1:-30" would be a second bug printed on top of the first.
  const safe = Math.max(0, Math.round(minutes));
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}

/**
 * `formatWorkedHours` backwards: 'H:MM' typed by a person, back to minutes.
 *
 * FOR AN EDITABLE DURATION — the working-hours rules, which an owner types rather than
 * reads. The pair has to round-trip, so the parser lives beside the formatter instead of
 * inside the one screen that needs it today.
 *
 * NULL RATHER THAN A GUESS, and this is the whole design. It runs on every keystroke, so
 * half-typed input — '', '7', '7:' — is the NORMAL state of a box somebody is editing, not
 * an error to report or a value to coerce. Returning null lets the caller keep the last
 * good number and leave the text alone; anything else corrects the field under the cursor
 * while it is being typed in.
 *
 * Bare hours are accepted because it is what people type when the answer is round: '8' is
 * eight hours, not eight minutes. Minutes are capped at 59 by the pattern — '7:75' is a
 * typo, not seven and a quarter hours — and the total at 1440, which is the ceiling
 * `RulesUpdateRequest` enforces and the longest a day can be.
 */
export function parseWorkedHours(text: string): number | null {
  const parts = /^(\d{1,3})(?::([0-5]?\d))?$/.exec(text.trim());
  if (!parts) return null;
  const total = Number(parts[1]) * 60 + Number(parts[2] ?? 0);
  return total > 1440 ? null : total;
}

/**
 * The same duration with its units spelled on it — '8h 52m'.
 *
 * WHY BOTH EXIST, and it is not a style preference. `formatWorkedHours` above is for a
 * COLUMN, under a heading that says "Hrs (h:m)": the heading carries the unit and the
 * padding is what lets the colons line up down the page.
 *
 * A phone row has no heading to carry it. There, the worked total sits on the same line
 * as the two clock times it was calculated from — `09:12 – 18:04 · 08:52` — and in that
 * sentence the third number is indistinguishable from a third time of day. Somebody
 * reading it fast sees a shift that ended at eight in the morning. The 'h' and the 'm'
 * are what make it a length rather than an instant, which is the one thing the reader
 * has to get right.
 *
 * MINUTES STAY ZERO-PADDED and hours do not: '8h 05m' is a duration, '8h 5m' reads like
 * a typo, and nothing here is being lined up in a column so leading '0h' would only be
 * noise.
 */
export function formatWorkedDuration(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  return `${Math.floor(safe / 60)}h ${String(safe % 60).padStart(2, '0')}m`;
}

/**
 * How far ahead of UTC `timezone` runs at `at`, in milliseconds.
 *
 * Via `toLocaleString`, which is the only way to ask this without shipping a timezone
 * database: format the same instant in the target zone and in UTC, parse both back as
 * if they were local, and take the difference.
 */
function zoneOffsetMs(at: Date, timezone: string): number {
  const inZone = new Date(at.toLocaleString('en-US', { timeZone: timezone }));
  const inUtc = new Date(at.toLocaleString('en-US', { timeZone: 'UTC' }));
  return inZone.getTime() - inUtc.getTime();
}

/**
 * The 'HH:MM' an instant reads as in the company's zone — the value a `<input type=
 * "time">` wants.
 *
 * en-GB because it is 24-hour and zero-padded, which is the format the control parses.
 * What the OWNER sees in that box is the browser's own rendering of it, which follows
 * their locale and shows AM/PM where that is the convention.
 */
export function timeInZone(
  value: string | null | undefined,
  timezone: string,
): string {
  if (!value) return '';
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return '';

  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: timezone,
  }).format(instant);
}

/**
 * The instant at which `calendarDate` reads `hhmm` in `timezone`.
 *
 * The inverse of `timeInZone`, and what turns "make it 12:14" into something storable.
 * THE DATE IS NOT NEGOTIABLE — it comes from the row being corrected, never from the
 * control, which is the whole reason the correction input is a time and not a
 * datetime: an owner fixing a typo in the minutes must not be able to move a punch to
 * another day, and `edit_today_only` would refuse it as a confusing 403 if they did.
 *
 * Two passes over the offset. The first is measured at a guessed instant, which is
 * wrong by an hour if the zone changes offset between the guess and the answer — near a
 * DST boundary, in the zones that have one. Re-measuring at the corrected instant fixes
 * every case except a time that does not exist at all, where it converges on the
 * boundary itself.
 */
export function instantFromLocalTime(
  calendarDate: string,
  hhmm: string,
  timezone: string,
): string {
  const guess = new Date(`${calendarDate}T${hhmm}:00Z`);
  if (Number.isNaN(guess.getTime())) return '';

  const first = new Date(guess.getTime() - zoneOffsetMs(guess, timezone));
  return new Date(guess.getTime() - zoneOffsetMs(first, timezone)).toISOString();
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

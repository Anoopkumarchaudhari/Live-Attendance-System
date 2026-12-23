/**
 * Times are shown in the COMPANY's timezone, which the server sends with the account.
 * A phone set to another zone, or travelling, still sees the times the owner sees.
 */
export function formatTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone,
  }).format(new Date(iso));
}

/** '2026-12-22' → 'Tue, 22 Dec'. A calendar date, so it's read as one, with no zone shift. */
export function formatWorkDate(workDate: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${workDate}T00:00:00Z`));
}

/** '2026-12-23' → 'Wednesday, 23 December 2026'. A calendar date, no zone shift. */
export function formatLongDate(date: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
}

/** 'YYYY-MM-DD' of an instant in the company's zone, to tell which day a punch is for. */
export function localDateOf(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** 545 → '9h 05m'. */
export function formatMinutes(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

export const DAY_STATUS_LABEL: Record<string, string> = {
  present: 'Present',
  half_day: 'Half day',
  absent: 'Absent',
  leave: 'Leave',
  holiday: 'Holiday',
  weekend: 'Week off',
};

const MONEY = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 2,
});

/** '45000.00' → '₹45,000'. Null means "not set", shown as a dash, never as zero. */
export function formatMoney(value: string | null): string {
  if (value === null) return '—';
  return MONEY.format(Number(value));
}

/** A rule's '09:30' (company time, 24-hour) → '9:30 AM'. */
export function formatHhMm(value: string | null | undefined): string {
  if (!value) return '—';
  const match = /^(\d{1,2}):(\d{2})/.exec(value);
  if (!match) return value;
  const hour = Number(match[1]);
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** 442 → '07:22', the website's hours-and-minutes figure. */
export function formatClock(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}


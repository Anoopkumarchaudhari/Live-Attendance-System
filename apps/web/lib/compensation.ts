/**
 * Pure helpers behind the owner's pay dialog — kept out of the page so they can be
 * tested, and because a Next.js page module may export nothing but its page.
 */

/**
 * The pay record IN FORCE on a day: the latest row whose start is on or before it.
 *
 * The history arrives newest-first, so that is the first such row. A record whose only
 * row is dated in the future falls back to that row rather than to nothing — the owner
 * has set something, and the dialog should open on it rather than on blanks.
 */
export function compensationInForce<T extends { effectiveFrom: string }>(
  history: readonly T[],
  today: string,
): T | null {
  return history.find((row) => row.effectiveFrom <= today) ?? history[0] ?? null;
}

/**
 * The "by salary" overtime rate for the month `today` falls in, as a decimal string, or
 * null while there is no salary to derive it from.
 *
 * AN ESTIMATE, AND SAID TO BE ONE. The engine prices each overtime day by the length of a
 * full day on that date and the days in that month; this uses the company's current
 * month and its current full-day length, which is what the owner is looking at while
 * they decide. A payslip never reads this figure.
 *
 * `today` is the COMPANY's date, not the browser's: between midnight and 05:30 IST a
 * phone's UTC month can still be last month, and on the 1st that changes the divisor.
 */
export function hourlyBySalary(
  salary: string,
  fullDayMinutes: number,
  today: string,
): string | null {
  const monthly = Number(salary);
  if (salary.trim() === '' || !Number.isFinite(monthly) || monthly <= 0) return null;
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return null;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const hours = (fullDayMinutes > 0 ? fullDayMinutes : 480) / 60;
  return (monthly / daysInMonth / hours).toFixed(2);
}

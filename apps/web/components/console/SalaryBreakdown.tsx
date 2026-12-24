"use client";

import { Card } from "../ui/primitives";
import { formatMoney } from "../../lib/useApi";
import { formatDate, formatWorkedDuration } from "../../lib/dates";
import type { CardAddress } from "../../lib/employeeCard";

/**
 * The salary summary, shared by the employee's own screen and the owner's drill-down.
 *
 * ONE COMPONENT, because the two must never disagree. If an employee and their
 * employer read different figures off the same month, the argument that follows is not
 * settled by a screenshot — so both sides render the same numbers from the same
 * response shape, through the one `SalaryOverview` below.
 *
 * THE ANSWER, NOT THE ARITHMETIC. This screen used to write the sum out line by line —
 * the daily rate, the full-day count, each step down to the payable. The reasoning was
 * that a figure somebody can check is one they can trust. In practice the people
 * reading it are staff looking up what they will be paid, on a phone, and a column of
 * formulas between them and that number made the screen harder to read rather than
 * easier to believe.
 *
 * So it now says what was counted and what it comes to: the days, the allowance, the
 * PF, the total. The slip this screen downloads (PayslipDocument) sets the same figures
 * out as earnings against deductions. The daily rate and the full-day count are in the
 * response (`unitSalary`, `fullDays`) and printed on neither.
 * Nothing here recomputes anything either way; every figure is the server's.
 */

const DAY_KIND = {
  present: "Present",
  half_day: "Half day",
  paid_leave: "Paid leave",
  week_off: "Week off",
  holiday: "Holiday",
} as const;

export interface SalaryMonth {
  period: string;
  from: string;
  to: string;
  daysInMonth: number;
  presentDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  paidLeaveDays: number;
  weekOffDays: number;
  holidayDays: number;
  monthlySalary: string | null;
  pfPercent: string;
  allowance: string;
  /**
   * Approved overtime this month and what it paid. `overtimeRate` is the price per hour
   * on the pay record, or null for "by salary" — the daily rate spread over a full day.
   */
  overtimeMinutes: number;
  overtimePay: string;
  overtimeRate: string | null;
  unitSalary: string;
  fullDays: string;
  grossEarned: string;
  pfAmount: string;
  payable: string | null;
  warningFlags: string[];
  /** What each day earned, up to today. Absent from an older API, empty on a register. */
  days?: { date: string; kind: keyof typeof DAY_KIND | null; amount: string | null }[];
}

export interface SalaryTotals {
  presentDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  paidLeaveDays: number;
  weekOffDays: number;
  holidayDays: number;
  overtimeMinutes: number;
  overtimePay: string;
  grossEarned: string;
  pfAmount: string;
  allowance: string;
  payable: string | null;
}

export interface SalaryPayload {
  employee: {
    id: string;
    name: string;
    employeeCode: string | null;
    department: string | null;
    joiningDate: string | null;
  };
  company: {
    name: string;
    companyCode: string;
    timezone: string;
    /** A short-lived signed link, or null when the company has set no logo. */
    logoUrl: string | null;
    /** Absent from an API older than this bundle, and from a response cached before it. */
    address?: CardAddress;
  };
  from: string;
  to: string;
  months: SalaryMonth[];
  totals: SalaryTotals;
}

/** "October 2026". A MONTH, not a date, so it is named rather than written dd-mm-yyyy. */
function monthName(period: string): string {
  return new Date(`${period}-01T00:00:00Z`).toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

const WARNING_TEXT: Record<string, string> = {
  NO_SALARY_CONFIGURED:
    "No salary has been set for this period, so there is no figure to report. Ask your employer to set one.",
  SALARY_STARTS_LATER:
    "No salary was set for some days, so they are not in this figure. Setting the salary from an earlier date includes them.",
  NEGATIVE_PAYABLE_CLAMPED:
    "Deductions came to more than the earnings, so the payable was held at zero rather than going negative.",
  ATTENDANCE_EXCEEDS_MONTH:
    "The recorded days add up to more than the month is long. The attendance needs correcting before this figure can be trusted.",
  HALF_DAYS_EXCEED_PRESENT:
    "More half days were recorded than present days, which should not be possible. The counts need checking.",
};

/**
 * Everything the salary screen shows for one person over one period.
 *
 * The single entry point, so the employee's page and the owner's drill-down cannot be
 * composed differently — which is the same rule as the file's, applied to layout.
 *
 * In reading order: anything that qualifies the figures, what was counted, the months
 * one by one when there is more than one, and the total last, where a slip puts it.
 */
export function SalaryOverview({ data }: { data: Pick<SalaryPayload, "months" | "totals"> }) {
  const { months, totals } = data;

  return (
    <div className="space-y-6">
      <SalaryNotices months={months} />
      <SalarySummary totals={totals} />
      {totals.overtimeMinutes > 0 && <OvertimeLine totals={totals} months={months} />}
      {months.length > 1 && <SalaryByMonth months={months} />}
      {/* No total over no months: a dash under "nothing to show" is a second empty state. */}
      {months.length > 0 && <SalaryTotal totals={totals} months={months} />}
      {months.length === 1 && months[0] && <EarnedByDay month={months[0]} />}
    </div>
  );
}

/**
 * What has to be read BEFORE the figures, because it changes what they mean.
 *
 * These were inside each month's card, above its arithmetic. The cards are gone and the
 * warnings must not go with them: "no salary has been set" is the entire explanation
 * for a total that reads as a dash.
 *
 * ONE LINE PER PROBLEM, not per month. A year with no salary configured was twelve
 * identical alerts; it is now one, naming the months it applies to.
 *
 * `monthlySalary === null` is treated as the flag even where the server did not send
 * it — the old card checked the field itself, and a month with no salary and no
 * explanation is the one case this must never produce.
 */
function SalaryNotices({ months }: { months: SalaryMonth[] }) {
  const byFlag = new Map<string, string[]>();
  for (const month of months) {
    const flags = new Set(month.warningFlags);
    if (month.monthlySalary === null) flags.add("NO_SALARY_CONFIGURED");
    for (const flag of flags) {
      byFlag.set(flag, [...(byFlag.get(flag) ?? []), monthName(month.period)]);
    }
  }

  if (byFlag.size === 0) return null;

  return (
    <ul className="space-y-2">
      {[...byFlag].map(([flag, names]) => (
        <li
          key={flag}
          role="alert"
          className="border-l-4 border-warn bg-warn-soft/18 px-4 py-2 text-body text-warn"
        >
          {WARNING_TEXT[flag] ?? flag}
          {/* Which months, only when the period covers more than one. */}
          {months.length > 1 && <span className="mt-1 block text-label">{names.join(", ")}</span>}
        </li>
      ))}
    </ul>
  );
}

function SalarySummary({ totals }: { totals: SalaryTotals }) {
  /*
   * EIGHT, so the joined grid below is two full rows of four from lg up and four full
   * rows of two on a phone. A ninth cell would leave a row with a hole in it, drawn in
   * the hairline colour.
   *
   * That is why paid leave is a note on Leave rather than a cell of its own: it is a
   * part of that number, and the cell it used to hold is where PF now is.
   */

  /*
   * The server sends `payable` as NULL only when NO month in the period had a salary
   * set, and in that case its allowance and PF are zeros that mean "not configured",
   * not "nothing". They are drawn as a dash for the reason the total is (§5.5): ₹0.00
   * beside a warning that no salary exists reads as a deduction that came to nothing.
   */
  const configured = totals.payable !== null;

  const cells: { label: string; value: string | number; ink?: string; note?: string }[] = [
    // `presentDays` counts every day the person came in, half days included — which is
    // what "working days" means to the person reading it.
    { label: "Working days", value: totals.presentDays, ink: "text-present" },
    { label: "Half day", value: totals.halfDays, ink: "text-half" },
    { label: "Absent", value: totals.absentDays, ink: "text-absent" },
    {
      label: "Leave",
      value: totals.leaveDays,
      ink: "text-leave",
      ...(totals.leaveDays > 0 ? { note: `${totals.paidLeaveDays} paid` } : {}),
    },
    { label: "Week offs", value: totals.weekOffDays },
    { label: "Holidays", value: totals.holidayDays },
    { label: "Allowance", value: configured ? formatMoney(totals.allowance) : "—" },
    {
      label: "PF",
      value: configured ? formatMoney(totals.pfAmount) : "—",
      ...(configured ? { note: "Deducted" } : {}),
    },
  ];

  return (
    /*
     * THE SHEET IS ROUNDED, THE CELLS INSIDE IT ARE NOT — and that is the rule for every
     * joined grid in the console. From lg up these cells lose their own borders and butt
     * together over a `gap-px` of line colour; giving each one a radius would notch the
     * hairlines and leave four bites out of the sheet's corners. The container carries
     * the shape and clips them instead.
     */
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:gap-px lg:overflow-hidden lg:rounded-card lg:border lg:border-line lg:bg-line/60">
      {cells.map((cell) => (
        <li
          key={cell.label}
          className="rounded-card border border-line/60 bg-surface p-4 lg:rounded-none lg:border-0"
        >
          <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
            {cell.label}
          </span>
          <span className={`tnum mt-2 block text-h1 font-semibold ${cell.ink ?? "text-ink"}`}>
            {cell.value}
          </span>
          {cell.note && <span className="mt-1 block text-label text-ink3">{cell.note}</span>}
        </li>
      ))}
    </ul>
  );
}

/**
 * Approved overtime, as hours and as money — drawn only when there is some.
 *
 * NOT A NINTH CELL in the grid above: that grid is two full rows of four from lg up, and
 * a ninth cell leaves a hole drawn in the hairline colour. A line of its own also lets it
 * say how the figure was priced, which a cell has no room for — and "by salary" versus a
 * flat rate is exactly the thing somebody checking their slip wants to know.
 */
function OvertimeLine({ totals, months }: { totals: SalaryTotals; months: SalaryMonth[] }) {
  // The rate in force at the end of the period: the month the owner most recently set.
  const latest = months[months.length - 1];
  const configured = totals.payable !== null;
  const how =
    latest?.overtimeRate === null || latest?.overtimeRate === undefined
      ? "by salary — the daily rate spread over a full day"
      : `at ${formatMoney(latest.overtimeRate)} an hour`;

  return (
    <div className="flex flex-wrap items-baseline justify-between gap-3 rounded-ctl border border-line bg-surface px-5 py-3">
      <div>
        <span className="font-display text-body font-semibold uppercase tracking-wide text-ink">
          Overtime
        </span>
        <span className="block text-label text-ink3">
          {formatWorkedDuration(totals.overtimeMinutes)} approved · {how}
        </span>
      </div>
      <span className="tnum text-h1 font-semibold text-ink">
        {configured ? `+ ${formatMoney(totals.overtimePay)}` : "—"}
      </span>
    </div>
  );
}

/**
 * The same four figures, month by month, for a period that covers several.
 *
 * A TABLE, where there used to be a card of workings per month. A year was twelve
 * screens of arithmetic to scroll through to compare March with April; it is now twelve
 * rows, and the comparison is the thing the eye does without being asked.
 *
 * ON A PHONE IT IS THREE COLUMNS: the month, the days, the total. Five do not fit in
 * 390 pixels, and the one that fell off the right-hand edge was the total — the figure
 * the row exists for, behind a sideways scroll nobody knows is there. Allowance and PF
 * come back from `sm` up; on a phone they are in the grid above for the whole period,
 * and month by month on the slip.
 */
function SalaryByMonth({ months }: { months: SalaryMonth[] }) {
  return (
    <Card title="By month" meta={`${months.length} months`}>
      {/* Scrolls inside its own container so the page body never does — and `min-w` is
          what makes it scroll rather than wrap every money figure mid-number. Only from
          `sm`, where all five columns are drawn; the three a phone gets fit as they are. */}
      <div className="-mx-5 overflow-x-auto px-5">
        <table className="w-full text-body sm:min-w-[34rem]">
          <thead className="bg-raised text-left font-mono text-label uppercase tracking-[0.08em] text-ink3">
            <tr>
              <th scope="col" className="px-4 py-2.5">
                Month
              </th>
              <th scope="col" className="px-4 py-2.5 text-right">
                Working days
              </th>
              <th scope="col" className="hidden px-4 py-2.5 text-right sm:table-cell">
                Allowance
              </th>
              <th scope="col" className="hidden px-4 py-2.5 text-right sm:table-cell">
                Overtime
              </th>
              <th scope="col" className="hidden px-4 py-2.5 text-right sm:table-cell">
                PF
              </th>
              <th scope="col" className="px-4 py-2.5 text-right">
                Total salary
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {months.map((month) => {
              // NULL is "not configured" and renders as a dash, never ₹0.00 — and with no
              // salary set there is no allowance or PF to speak of either.
              const set = month.monthlySalary !== null;
              return (
                <tr key={month.period}>
                  <th scope="row" className="px-4 py-3 text-left font-medium text-ink">
                    {monthName(month.period)}
                  </th>
                  <td className="tnum px-4 py-3 text-right text-ink2">{month.presentDays}</td>
                  <td className="tnum hidden px-4 py-3 text-right text-ink2 sm:table-cell">
                    {set ? formatMoney(month.allowance) : "—"}
                  </td>
                  <td className="tnum hidden px-4 py-3 text-right text-ink2 sm:table-cell">
                    {set && month.overtimeMinutes > 0 ? formatMoney(month.overtimePay) : "—"}
                  </td>
                  <td className="tnum hidden px-4 py-3 text-right text-ink2 sm:table-cell">
                    {set ? formatMoney(month.pfAmount) : "—"}
                  </td>
                  <td className="tnum px-4 py-3 text-right font-medium text-ink">
                    {formatMoney(month.payable)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/**
 * What each day added, newest first, so the month can be seen growing day by day. Before
 * the allowance and PF, which are monthly.
 */
function EarnedByDay({ month }: { month: SalaryMonth }) {
  const days = [...(month.days ?? [])].reverse();
  if (days.length === 0 || month.monthlySalary === null) return null;
  return (
    <Card title="Day by day" meta={`${formatMoney(month.unitSalary)} a day`}>
      <ul className="divide-y divide-line text-body">
        {days.map((day) => (
          <li key={day.date} className="flex items-baseline justify-between gap-4 py-2.5">
            <span className="text-ink">
              {formatDate(day.date)}
              <span className="ml-3 text-ink3">{day.kind ? DAY_KIND[day.kind] : "Overtime"}</span>
            </span>
            <span className="tnum font-medium text-ink">{formatMoney(day.amount)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/**
 * The one figure the screen is for.
 *
 * ALWAYS SHOWN now, not only across several months: with the monthly card gone, this is
 * where a single month's total lives too.
 *
 * The line under the label says what kind of number it is — what is left after the
 * allowance is added and the PF taken — in words rather than as the sum it used to
 * print there.
 */
function SalaryTotal({ totals, months }: { totals: SalaryTotals; months: SalaryMonth[] }) {
  const only = months.length === 1 ? months[0] : undefined;

  return (
    <div className="flex flex-wrap items-baseline justify-between gap-3 rounded-ctl border border-line bg-raised px-5 py-4">
      <div>
        <span className="font-display text-body font-semibold uppercase tracking-wide text-ink">
          Total salary
        </span>
        <span className="block text-label text-ink3">
          {only ? monthName(only.period) : `Across ${months.length} months`} · after allowance
          {totals.overtimeMinutes > 0 ? ", overtime" : ""} and PF
        </span>
      </div>
      {/* `formatMoney` draws NULL as a dash: not configured is not ₹0.00. */}
      <span className="tnum text-kpi text-ink">{formatMoney(totals.payable)}</span>
    </div>
  );
}

"use client";

import { Card } from "../ui/primitives";
import { formatMoney } from "../../lib/useApi";

/**
 * The salary workings, shared by the employee's own screen and the owner's drill-down.
 *
 * ONE COMPONENT, because the two must never disagree. If an employee and their
 * employer read different figures off the same month, the argument that follows is not
 * settled by a screenshot — so both sides render the same numbers from the same
 * response shape.
 *
 * It SHOWS THE ARITHMETIC rather than only the answer. "You are owed ₹1,612.90" is
 * unarguable and unverifiable; the same figure with the day counts, the daily rate and
 * each step of the sum can be checked by the person being paid, which is the point of
 * putting it in front of them at all.
 */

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
  unitSalary: string;
  fullDays: string;
  grossEarned: string;
  pfAmount: string;
  payable: string | null;
  warningFlags: string[];
}

export interface SalaryTotals {
  presentDays: number;
  halfDays: number;
  absentDays: number;
  leaveDays: number;
  paidLeaveDays: number;
  weekOffDays: number;
  holidayDays: number;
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
  };
  from: string;
  to: string;
  months: SalaryMonth[];
  totals: SalaryTotals;
}

/** Two decimals, so a rate reads as money rather than as 967.741935483871. */
function money2(value: string): string {
  const n = Number(value);
  return Number.isFinite(n) ? formatMoney(n.toFixed(2)) : "—";
}

const WARNING_TEXT: Record<string, string> = {
  NO_SALARY_CONFIGURED:
    "No salary has been set for this period, so there is no figure to report. Ask your employer to set one.",
  NEGATIVE_PAYABLE_CLAMPED:
    "Deductions came to more than the earnings, so the payable was held at zero rather than going negative.",
  ATTENDANCE_EXCEEDS_MONTH:
    "The recorded days add up to more than the month is long. The attendance needs correcting before this figure can be trusted.",
  HALF_DAYS_EXCEED_PRESENT:
    "More half days were recorded than present days, which should not be possible. The counts need checking.",
};

export function SalarySummary({ totals }: { totals: SalaryTotals }) {
  const cells: { label: string; value: string | number; ink?: string }[] = [
    { label: "Present", value: totals.presentDays, ink: "text-present" },
    { label: "Half day", value: totals.halfDays, ink: "text-half" },
    { label: "Absent", value: totals.absentDays, ink: "text-absent" },
    { label: "Leave", value: totals.leaveDays, ink: "text-leave" },
    { label: "Paid leave", value: totals.paidLeaveDays },
    { label: "Week offs", value: totals.weekOffDays },
    { label: "Holidays", value: totals.holidayDays },
    { label: "Allowance", value: formatMoney(totals.allowance) },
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
        </li>
      ))}
    </ul>
  );
}

/** One month's arithmetic, written out line by line. */
export function SalaryMonthCard({ month }: { month: SalaryMonth }) {
  const notConfigured = month.monthlySalary === null;

  return (
    <Card
      title={new Date(`${month.period}-01T00:00:00Z`).toLocaleDateString("en-IN", {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      })}
      meta={`${month.daysInMonth} days`}
    >
      {month.warningFlags.length > 0 && (
        <ul className="mb-4 space-y-2">
          {month.warningFlags.map((flag) => (
            <li
              key={flag}
              role="alert"
              className="border-l-4 border-warn bg-warn-soft/18 px-4 py-2 text-body text-warn"
            >
              {WARNING_TEXT[flag] ?? flag}
            </li>
          ))}
        </ul>
      )}

      {notConfigured ? (
        <p className="text-body text-ink2">
          No salary is set for this month, so there is nothing to calculate. The
          attendance above is still recorded.
        </p>
      ) : (
        <>
          {/* The inputs. */}
          <dl className="divide-y divide-line overflow-hidden rounded-ctl border border-line">
            <Row label="Monthly salary" value={formatMoney(month.monthlySalary ?? "0")} />
            <Row
              label={`Daily rate — salary ÷ ${month.daysInMonth} days`}
              value={money2(month.unitSalary)}
              hint="Divided by the real length of this month, never a flat 30."
            />
            <Row
              label="Full days — present − half day + paid leave + week offs + holidays"
              value={`${month.fullDays}`}
              hint={`${month.presentDays} − ${month.halfDays} + ${month.paidLeaveDays} + ${month.weekOffDays} + ${month.holidayDays}`}
            />
          </dl>

          {/* What the non-working days are worth, called out separately: they are the
              part of a monthly salary people most often assume has been deducted. */}
          {(month.weekOffDays > 0 || month.holidayDays > 0) && (
            <dl className="mt-4 divide-y divide-line overflow-hidden rounded-ctl border border-line">
              {month.weekOffDays > 0 && (
                <Row
                  label={`Week offs — ${month.weekOffDays} day${month.weekOffDays === 1 ? "" : "s"}`}
                  value={money2(String(month.weekOffDays * Number(month.unitSalary)))}
                  hint="Paid. A monthly salary already covers the days you are not asked to work."
                />
              )}
              {month.holidayDays > 0 && (
                <Row
                  label={`Holidays — ${month.holidayDays} day${month.holidayDays === 1 ? "" : "s"}`}
                  value={money2(String(month.holidayDays * Number(month.unitSalary)))}
                  hint="Paid, on the same basis as week offs."
                />
              )}
            </dl>
          )}

          {/* The sum, in the order it is calculated. */}
          <dl className="mt-4 divide-y divide-line overflow-hidden rounded-ctl border border-line">
            <Row
              label={`Full days × daily rate`}
              value={money2(
                String(Number(month.fullDays) * Number(month.unitSalary)),
              )}
            />
            <Row
              label={`Half days × daily rate ÷ 2`}
              value={money2(
                String((month.halfDays * Number(month.unitSalary)) / 2),
              )}
              hint={`${month.halfDays} half day${month.halfDays === 1 ? "" : "s"} at half rate`}
            />
            <Row label="Earned" value={formatMoney(month.grossEarned)} strong />
            <Row label="+ Allowance" value={formatMoney(month.allowance)} />
            <Row
              label={`− PF at ${month.pfPercent}% of earned`}
              value={`− ${formatMoney(month.pfAmount)}`}
              hint="Deducted as an amount, calculated from what was earned."
            />
          </dl>

          <div className="mt-4 flex flex-wrap items-baseline justify-between gap-3 rounded-ctl border border-line bg-raised px-4 py-3">
            <span className="font-display text-body font-semibold uppercase tracking-wide text-ink">
              Payable
            </span>
            <span className="tnum text-kpi text-ink">
              {month.payable === null ? "—" : formatMoney(month.payable)}
            </span>
          </div>
        </>
      )}
    </Card>
  );
}

function Row({
  label,
  value,
  hint,
  strong,
}: {
  label: string;
  value: string;
  hint?: string;
  strong?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5">
      <dt className={`text-body ${strong ? "font-medium text-ink" : "text-ink2"}`}>
        {label}
        {hint && <span className="block text-label text-ink3">{hint}</span>}
      </dt>
      <dd className={`tnum text-body ${strong ? "font-semibold text-ink" : "text-ink"}`}>
        {value}
      </dd>
    </div>
  );
}

/** The one figure everything above adds up to, for a range covering several months. */
export function SalaryTotal({ totals, months }: { totals: SalaryTotals; months: number }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-3 rounded-ctl border border-line bg-raised px-5 py-4">
      <div>
        <span className="font-display text-body font-semibold uppercase tracking-wide text-ink">
          Total payable
        </span>
        <span className="block text-label text-ink3">
          {months === 1 ? "For this month" : `Across ${months} months`} · earned{" "}
          {formatMoney(totals.grossEarned)} + allowance {formatMoney(totals.allowance)} −
          PF {formatMoney(totals.pfAmount)}
        </span>
      </div>
      <span className="tnum text-kpi text-ink">
        {totals.payable === null ? "—" : formatMoney(totals.payable)}
      </span>
    </div>
  );
}

"use client";

import { formatMoney } from "../../lib/useApi";
import { formatDate, formatWorkedDuration } from "../../lib/dates";
import type { SalaryPayload } from "./SalaryBreakdown";

/**
 * The downloadable payslip.
 *
 * PRINTED, NOT GENERATED. The browser's own "Save as PDF" is the download path, so
 * there is no PDF library in the bundle, no server-side renderer to keep in step with
 * this markup, and no second copy of the figures that could disagree with the screen.
 * It costs one extra step in the print dialog and buys a document that always matches
 * what the person just read.
 *
 * ONE PERSON PER INSTANCE, and it carries no id — <PayrollRegisterDocument> renders one
 * of these per employee into a single download, so anything unique-by-definition here
 * would be duplicated thirty times over. The print rules key off `.payslip` instead.
 *
 * THE WATERMARK is the company's own name, repeated diagonally across the page and
 * printed rather than screened out — `print-color-adjust: exact` is what stops a
 * browser helpfully dropping backgrounds. It marks the sheet as this company's record
 * without obscuring a single figure, which is why it is set at low opacity behind the
 * content rather than over it.
 */

function today(): string {
  return formatDate(new Date().toISOString());
}

/** A MONTH, not a date, so it is named rather than written dd-mm-yyyy. */
function monthName(period: string): string {
  return new Date(`${period}-01T00:00:00Z`).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function PayslipDocument({ data }: { data: SalaryPayload }) {
  const single = data.months.length === 1;
  const heading =
    single && data.months[0]
      ? monthName(data.months[0].period)
      : `${formatDate(data.from)} to ${formatDate(data.to)}`;

  return (
    <div className="payslip relative overflow-hidden bg-white p-10 text-[#101920]">
      {/*
       * The diagonal watermark. aria-hidden and pointer-events-none: it is decoration
       * on a document whose content is already fully readable without it.
       */}
      <div
        aria-hidden="true"
        className="payslip-watermark pointer-events-none absolute inset-0 select-none"
      >
        {Array.from({ length: 7 }, (_, row) => (
          <div key={row} className="payslip-watermark-row">
            {Array.from({ length: 3 }, (_, col) => (
              <span key={col}>{data.company.name}</span>
            ))}
          </div>
        ))}
      </div>

      <div className="relative">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-[#101920] pb-4">
          <div className="flex items-start gap-3">
            {/*
             * The company's own logo on its own document, when it has one.
             *
             * `print-color-adjust: exact` is inherited from `.payslip` — without it a
             * browser drops backgrounds on print, and a logo with light artwork would
             * come out of the printer as a blank square. Fixed height, auto width and
             * object-contain: a wordmark and a round badge both have to sit on this line
             * without either being stretched.
             */}
            {data.company.logoUrl && (
              <img
                src={data.company.logoUrl}
                alt=""
                className="h-12 w-auto max-w-[140px] shrink-0 object-contain"
              />
            )}
            <div>
              <h1 className="text-2xl font-bold uppercase tracking-wide">
                {data.company.name}
              </h1>
              <p className="mt-1 text-sm text-[#4a5a66]">
                Company code {data.company.companyCode}
              </p>
            </div>
          </div>
          <div className="text-right">
            <p className="text-lg font-semibold uppercase tracking-wide">Salary slip</p>
            <p className="text-sm text-[#4a5a66]">{heading}</p>
            <p className="text-sm text-[#4a5a66]">Issued {today()}</p>
          </div>
        </header>

        <section className="mt-5 grid grid-cols-2 gap-x-8 gap-y-1 text-sm">
          <Line label="Employee" value={data.employee.name} />
          <Line label="Employee ID" value={data.employee.employeeCode ?? "—"} />
          <Line label="Department" value={data.employee.department ?? "—"} />
          <Line label="Joined" value={data.employee.joiningDate ?? "—"} />
        </section>

        <section className="mt-6">
          <h2 className="border-b border-[#c9d2d8] pb-1 text-sm font-semibold uppercase tracking-wide">
            Attendance
          </h2>
          <div className="mt-2 grid grid-cols-4 gap-3 text-sm">
            <Stat label="Present" value={data.totals.presentDays} />
            <Stat label="Half day" value={data.totals.halfDays} />
            <Stat label="Absent" value={data.totals.absentDays} />
            <Stat label="Leave" value={data.totals.leaveDays} />
            <Stat label="Paid leave" value={data.totals.paidLeaveDays} />
            <Stat label="Week offs" value={data.totals.weekOffDays} />
            <Stat label="Holidays" value={data.totals.holidayDays} />
            {/* Hours, not days: overtime is the one attendance figure measured by the
                clock, and it is here because the money for it is in the table below. */}
            <Stat label="Overtime" value={formatWorkedDuration(data.totals.overtimeMinutes)} />
          </div>
        </section>

        {data.months.map((month) => (
          <section key={month.period} className="mt-6">
            <h2 className="border-b border-[#c9d2d8] pb-1 text-sm font-semibold uppercase tracking-wide">
              {monthName(month.period)} — how it is calculated
            </h2>

            {month.monthlySalary === null ? (
              <p className="mt-2 text-sm">No salary was configured for this month.</p>
            ) : (
              <table className="mt-2 w-full text-sm">
                <tbody>
                  <Cell
                    label={`Monthly salary`}
                    value={formatMoney(month.monthlySalary)}
                  />
                  <Cell
                    label={`Daily rate (salary ÷ ${month.daysInMonth} days)`}
                    value={formatMoney(Number(month.unitSalary).toFixed(2))}
                  />
                  <Cell
                    label={`Full days (${month.presentDays} present − ${month.halfDays} half + ${month.paidLeaveDays} paid leave + ${month.weekOffDays} week off + ${month.holidayDays} holiday)`}
                    value={month.fullDays}
                  />
                  {month.weekOffDays > 0 && (
                    <Cell
                      label={`  of which week offs (${month.weekOffDays} days, paid)`}
                      value={formatMoney(
                        (month.weekOffDays * Number(month.unitSalary)).toFixed(2),
                      )}
                    />
                  )}
                  {month.holidayDays > 0 && (
                    <Cell
                      label={`  of which holidays (${month.holidayDays} days, paid)`}
                      value={formatMoney(
                        (month.holidayDays * Number(month.unitSalary)).toFixed(2),
                      )}
                    />
                  )}
                  <Cell label="Earned" value={formatMoney(month.grossEarned)} />
                  <Cell label="Allowance" value={`+ ${formatMoney(month.allowance)}`} />
                  {/*
                   * How the overtime was priced is on the slip, because it is the line
                   * most likely to be asked about: "by salary" is the daily rate spread
                   * over a full day's hours, and a flat rate is the figure on the pay
                   * record. Omitted entirely on a month with none, rather than a zero.
                   */}
                  {month.overtimeMinutes > 0 && (
                    <Cell
                      label={`Overtime (${formatWorkedDuration(month.overtimeMinutes)}${
                        month.overtimeRate === null
                          ? ", by salary"
                          : ` at ${formatMoney(month.overtimeRate)}/hour`
                      })`}
                      value={`+ ${formatMoney(month.overtimePay)}`}
                    />
                  )}
                  <Cell
                    label={`PF (${month.pfPercent}% of earned)`}
                    value={`− ${formatMoney(month.pfAmount)}`}
                  />
                  <tr className="border-t-2 border-[#101920]">
                    <td className="py-2 font-semibold uppercase tracking-wide">Payable</td>
                    <td className="py-2 text-right text-lg font-bold">
                      {month.payable === null ? "—" : formatMoney(month.payable)}
                    </td>
                  </tr>
                </tbody>
              </table>
            )}
          </section>
        ))}

        {!single && (
          <section className="mt-6 flex items-baseline justify-between border-t-2 border-[#101920] pt-3">
            <span className="font-semibold uppercase tracking-wide">Total payable</span>
            <span className="text-xl font-bold">
              {data.totals.payable === null ? "—" : formatMoney(data.totals.payable)}
            </span>
          </section>
        )}

        <SignatureBlock company={data.company.name} employee={data.employee.name} />

        <footer className="mt-6 border-t border-[#c9d2d8] pt-3 text-xs text-[#4a5a66]">
          {/*
           * THE WORDING CHANGED WITH THE LINES ABOVE IT. This read "no signature is
           * required", which is now contradicted by two ruled lines on the same page —
           * and a document that tells the reader to ignore its own signature block is
           * worse than one with neither.
           *
           * What is still true is the part that matters: the FIGURES are computed from
           * recorded attendance, not typed by anyone, so a signature attests to receipt
           * rather than to arithmetic. Saying so is what stops a missing signature being
           * read as a missing authorisation.
           */}
          <p>
            Figures are computed from recorded attendance between{" "}
            {formatDate(data.from)} and {formatDate(data.to)}. Signatures below
            acknowledge receipt of this statement; they do not alter the figures.
          </p>
        </footer>
      </div>
    </div>
  );
}

/**
 * Two ruled lines to be signed by hand, once the sheet is on paper.
 *
 * NOTHING IS STORED AND NOTHING IS CAPTURED. These are rules on a printed document, in
 * the place a payslip has carried them for as long as payslips have existed — the
 * employer on the left because they issue it, the employee on the right because they
 * receive it.
 *
 * NAMED UNDER EACH RULE. A bare line labelled "Employee" leaves the reader of a filed
 * copy to work out which employee, and the whole worth of a signed slip is that it is
 * evidence months later. The names come from the same payload the figures do, so they
 * cannot disagree with the header of the page they are on.
 *
 * IT IS A <section>, and that is load-bearing rather than semantic tidiness: the print
 * rules already carry `.payslip section { break-inside: avoid }`, so being one is what
 * stops a rule landing on one sheet and the name it belongs to on the next. A <div>
 * here would print correctly right up until a slip grew long enough to break.
 *
 * NO DATE FIELD BESIDE THEM. The sheet already carries its issue date in the header and
 * the period it covers in the footer; a third date, hand-written, is one more thing to
 * disagree with the other two.
 */
function SignatureBlock({
  company,
  employee,
}: {
  company: string;
  employee: string;
}) {
  return (
    <section className="mt-10 grid grid-cols-2 gap-12">
      <SignatureLine role="For the employer" name={company} />
      <SignatureLine role="Received by" name={employee} />
    </section>
  );
}

/**
 * One ruled line with its role and name under it.
 *
 * EXPORTED, because the payroll register signs off too — "Checked by" over the company —
 * and two documents printed from the same screen with signature blocks built to
 * different measurements is the kind of difference nobody notices until both are on a
 * desk side by side. One recipe, so the rule length, the space above it and the label
 * sizing can only ever change together.
 */
export function SignatureLine({ role, name }: { role: string; name: string }) {
  return (
    <div>
      {/*
       * The gap ABOVE the rule is the part that matters — 2.5rem is roughly what a
       * signature needs at print size. A block that leaves no room to sign is a block
       * nobody can use, however correctly it is labelled.
       */}
      <div className="h-10" />
      <div className="border-t border-[#101920]" />
      <p className="mt-1 text-xs font-semibold uppercase tracking-wide">{role}</p>
      <p className="text-xs text-[#4a5a66]">{name}</p>
    </div>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <p>
      <span className="text-[#4a5a66]">{label}: </span>
      <span className="font-medium">{value}</span>
    </p>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="border border-[#c9d2d8] px-2 py-1.5">
      <span className="block text-[10px] uppercase tracking-wide text-[#4a5a66]">
        {label}
      </span>
      <span className="text-base font-semibold">{value}</span>
    </div>
  );
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <tr className="border-b border-[#e3e9ed]">
      <td className="py-1.5">{label}</td>
      <td className="py-1.5 text-right font-medium">{value}</td>
    </tr>
  );
}

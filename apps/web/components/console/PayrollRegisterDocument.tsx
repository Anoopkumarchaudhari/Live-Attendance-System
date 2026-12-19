"use client";

import { formatMoney } from "../../lib/useApi";
import { formatDate, weekdayShort } from "../../lib/dates";
import type { SalaryPayload, SalaryTotals } from "./SalaryBreakdown";

/**
 * The whole roster's pay, as one downloadable document.
 *
 * ONE REGISTER, NOT A STACK OF SLIPS. Every employee gets a row, the rows add up to a
 * grand total, and behind that is a dated list of every day that cost somebody money.
 * Individual payslips are deliberately NOT part of this download: one person's slip is
 * a document you hand to that person, and thirty of them stapled together is a sheaf
 * where every employee can read every colleague's salary. Individual slips are their
 * own download — one at a time from the drill-down, or as a stack from the same menu
 * as this (PayslipStackDocument), four to a sheet and cut apart to be handed out.
 *
 * THE EXCEPTIONS TABLE is what makes the register answerable. "4 half days" satisfies
 * an accountant and nobody else; four dates, each with a line saying why, is what an
 * owner can still account for when the question comes a month later.
 *
 * PRINTED, NOT GENERATED, on the same grounds as the single payslip: the browser's own
 * "Save as PDF" is the download path, so there is no PDF library in the bundle and no
 * server-side renderer to keep in step with this markup.
 */

/** A day that was not a plain working day — and, if anyone wrote one, why. */
export interface PayrollException {
  date: string;
  status: string;
  reason: string | null;
  /** 'employee' for a leave request's own words, 'owner' for the note on the day. */
  source: string | null;
}

export interface PayrollEmployee {
  employee: SalaryPayload["employee"];
  /** The configured monthly figure, as distinct from what the period earned. */
  monthlySalary: string | null;
  exceptions: PayrollException[];
  from: string;
  to: string;
  totals: SalaryTotals;
}

export interface PayrollExport {
  period: { from: string; to: string };
  company: SalaryPayload["company"];
  employees: PayrollEmployee[];
  totals: {
    headcount: number;
    /** How many people on the roster have no salary configured at all. */
    unconfigured: number;
    /** How many listed days nobody has explained yet. */
    unexplained: number;
    grossEarned: string;
    pfAmount: string;
    allowance: string;
    /** Approved overtime paid across the roster. */
    overtimePay: string;
    payable: string | null;
  };
}

const STATUS_LABEL: Record<string, string> = {
  half_day: "Half day",
  absent: "Absent",
  leave: "Leave",
};

function today(): string {
  return formatDate(new Date().toISOString());
}

function monthName(period: string): string {
  return new Date(`${period}-01T00:00:00Z`).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function lastDayOf(period: string): string {
  const [year = "2000", month = "01"] = period.split("-");
  const last = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return `${period}-${String(last).padStart(2, "0")}`;
}

/**
 * What the period is CALLED, rather than what it spans.
 *
 * The filter offers month, year and custom, and a document headed "01-08-2026 to
 * 31-08-2026" makes the reader do the arithmetic to work out that it is August. A whole
 * month is named, a whole year is a year, and only a genuinely custom range is written
 * out as two dates — which is exactly the case where the two dates are the information.
 */
export function periodHeading(from: string, to: string): string {
  const month = from.slice(0, 7);
  if (from.endsWith("-01") && to === lastDayOf(month)) return monthName(month);

  const year = from.slice(0, 4);
  if (from === `${year}-01-01` && to === `${year}-12-31`) return `Year ${year}`;

  return `${formatDate(from)} to ${formatDate(to)}`;
}

export function PayrollRegisterDocument({ data }: { data: PayrollExport }) {
  const heading = periodHeading(data.period.from, data.period.to);
  // Anyone with a clean period is simply absent from the section below rather than
  // listed under an empty heading — a page of names each followed by nothing is a page
  // the reader has to scan to learn there was nothing to read.
  const withExceptions = data.employees.filter((row) => row.exceptions.length > 0);

  return (
    <div>
      {/*
       * NO WATERMARK ON THIS SHEET, and no `overflow-hidden` — which is the same
       * decision twice. The payslip clips a rotated mark to its box because it is one
       * page; a register is however many pages the roster needs, and both halves of
       * that treatment fight pagination. An absolutely-positioned mark is painted on
       * the page it starts on and never reaches page two, and a clipped container is
       * exactly how a long table comes out of the printer with its tail cut off.
       *
       * The letterhead does the marking instead: the logo, the company name and the
       * company code, at the top of the document it belongs to.
       */}
      <div className="payroll-register payslip bg-white p-10 text-[#101920]">
        <div>
          <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-[#101920] pb-4">
            <div className="flex items-start gap-3">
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
              <p className="text-lg font-semibold uppercase tracking-wide">
                Payroll register
              </p>
              <p className="text-sm text-[#4a5a66]">{heading}</p>
              <p className="text-sm text-[#4a5a66]">Issued {today()}</p>
            </div>
          </header>

          <section className="mt-5 grid grid-cols-3 gap-3 text-sm">
            <Summary label="On the roster" value={String(data.totals.headcount)} />
            <Summary label="Total earned" value={formatMoney(data.totals.grossEarned)} />
            <Summary
              label="Total payable"
              value={data.totals.payable === null ? "—" : formatMoney(data.totals.payable)}
              strong
            />
          </section>

          {/*
           * Stated, not implied. The grand total below excludes these people entirely,
           * and a dash in a row three pages up is easy to read past — so the omission is
           * written on the face of the document instead of being left to be noticed.
           */}
          {data.totals.unconfigured > 0 && (
            <p className="mt-3 border-l-4 border-[#101920] bg-[#f1f4f6] px-3 py-2 text-xs">
              <strong>
                {data.totals.unconfigured} of {data.totals.headcount}
              </strong>{" "}
              {data.totals.unconfigured === 1 ? "person has" : "people have"} no salary
              configured for this period and {data.totals.unconfigured === 1 ? "is" : "are"}{" "}
              not counted in the totals. Their attendance is still recorded below.
            </p>
          )}

          {/*
           * The same principle as the banner above: an omission stated on the face of
           * the document rather than left to be spotted. An owner who sees this before
           * printing can go and write the three missing reasons; one who sees it after
           * handing the sheet over is having the conversation instead.
           */}
          {data.totals.unexplained > 0 && (
            <p className="mt-2 border-l-4 border-[#101920] bg-[#f1f4f6] px-3 py-2 text-xs">
              <strong>{data.totals.unexplained}</strong>{" "}
              {data.totals.unexplained === 1 ? "day has" : "days have"} no reason
              recorded. Add one against the day on the Attendance screen and it appears
              here.
            </p>
          )}

          {/* `payroll-rows` is what tells print this section MAY break — every other
              section on a payslip must not, and this one has to. */}
          <section className="payroll-rows mt-6">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="border-b-2 border-[#101920] text-left uppercase tracking-wide">
                  <th scope="col" className="py-1.5 pr-2 font-semibold">
                    ID
                  </th>
                  <th scope="col" className="py-1.5 pr-2 font-semibold">
                    Name
                  </th>
                  <th scope="col" className="py-1.5 pr-2 font-semibold">
                    Department
                  </th>
                  {/* The four counts share one column: ten money columns and four day
                      columns do not both fit across a sheet, and the days are read as a
                      group anyway. The legend is in the footer. */}
                  <th scope="col" className="py-1.5 pr-2 text-center font-semibold">
                    P · H · A · L
                  </th>
                  <th scope="col" className="py-1.5 pr-2 text-right font-semibold">
                    Set salary
                  </th>
                  <th scope="col" className="py-1.5 pr-2 text-right font-semibold">
                    Earned
                  </th>
                  <th scope="col" className="py-1.5 pr-2 text-right font-semibold">
                    Allowance
                  </th>
                  <th scope="col" className="py-1.5 pr-2 text-right font-semibold">
                    Overtime
                  </th>
                  <th scope="col" className="py-1.5 pr-2 text-right font-semibold">
                    PF
                  </th>
                  <th scope="col" className="py-1.5 text-right font-semibold">
                    Payable
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.employees.map((row) => (
                  <tr key={row.employee.id} className="border-b border-[#e3e9ed]">
                    <td className="py-1.5 pr-2">{row.employee.employeeCode ?? "—"}</td>
                    <td className="py-1.5 pr-2 font-medium">{row.employee.name}</td>
                    <td className="py-1.5 pr-2">{row.employee.department ?? "—"}</td>
                    <td className="py-1.5 pr-2 text-center">
                      {row.totals.presentDays} · {row.totals.halfDays} ·{" "}
                      {row.totals.absentDays} · {row.totals.leaveDays}
                    </td>
                    {/* NULL is "not configured" and stays a dash, never ₹0.00 (§5.5). */}
                    <td className="py-1.5 pr-2 text-right">
                      {row.monthlySalary === null ? "—" : formatMoney(row.monthlySalary)}
                    </td>
                    <td className="py-1.5 pr-2 text-right">
                      {formatMoney(row.totals.grossEarned)}
                    </td>
                    <td className="py-1.5 pr-2 text-right">
                      {formatMoney(row.totals.allowance)}
                    </td>
                    <td className="py-1.5 pr-2 text-right">
                      {row.totals.overtimeMinutes > 0 ? formatMoney(row.totals.overtimePay) : "—"}
                    </td>
                    <td className="py-1.5 pr-2 text-right">
                      − {formatMoney(row.totals.pfAmount)}
                    </td>
                    <td className="py-1.5 text-right font-semibold">
                      {row.totals.payable === null ? "—" : formatMoney(row.totals.payable)}
                    </td>
                  </tr>
                ))}

                {data.employees.length === 0 && (
                  <tr>
                    <td colSpan={10} className="py-4 text-center">
                      Nobody is on the roster for this period.
                    </td>
                  </tr>
                )}
              </tbody>

              {data.employees.length > 0 && (
                <tfoot>
                  <tr className="border-t-2 border-[#101920]">
                    <td colSpan={5} className="py-2 font-semibold uppercase tracking-wide">
                      Total — {data.totals.headcount}{" "}
                      {data.totals.headcount === 1 ? "employee" : "employees"}
                    </td>
                    <td className="py-2 pr-2 text-right font-semibold">
                      {formatMoney(data.totals.grossEarned)}
                    </td>
                    <td className="py-2 pr-2 text-right font-semibold">
                      {formatMoney(data.totals.allowance)}
                    </td>
                    <td className="py-2 pr-2 text-right font-semibold">
                      {formatMoney(data.totals.overtimePay)}
                    </td>
                    <td className="py-2 pr-2 text-right font-semibold">
                      − {formatMoney(data.totals.pfAmount)}
                    </td>
                    <td className="py-2 text-right text-base font-bold">
                      {data.totals.payable === null
                        ? "—"
                        : formatMoney(data.totals.payable)}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </section>

          {withExceptions.length > 0 && (
            <section className="payroll-rows mt-8">
              <h2 className="border-b-2 border-[#101920] pb-1 text-sm font-semibold uppercase tracking-wide">
                Half days, absences and leave
              </h2>
              <p className="mt-1 text-[10px] text-[#4a5a66]">
                Every day in this period that was not a full working day, and what was
                recorded against it. Leave shows the employee&rsquo;s own words from
                their request; everything else shows what the company noted on the day.
              </p>

              {/*
               * GROUPED UNDER EACH NAME, not one flat list sorted by date. The question
               * this answers is "why is Anoop's figure what it is", and a chronological
               * list of the whole company forces the reader to filter it by eye.
               */}
              {withExceptions.map((row) => (
                <div key={row.employee.id} className="mt-4">
                  <h3 className="bg-[#f1f4f6] px-2 py-1 text-[11px] font-semibold">
                    {row.employee.name}
                    <span className="font-normal text-[#4a5a66]">
                      {row.employee.employeeCode ? ` · ${row.employee.employeeCode}` : ""}
                      {" · "}
                      {row.exceptions.length}{" "}
                      {row.exceptions.length === 1 ? "day" : "days"}
                    </span>
                  </h3>

                  <table className="w-full text-[11px]">
                    <thead>
                      <tr className="border-b border-[#c9d2d8] text-left uppercase tracking-wide text-[#4a5a66]">
                        <th scope="col" className="w-[7.5rem] py-1 pr-2 font-medium">
                          Date
                        </th>
                        <th scope="col" className="w-[5rem] py-1 pr-2 font-medium">
                          Day
                        </th>
                        <th scope="col" className="py-1 font-medium">
                          Reason
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {row.exceptions.map((day) => (
                        <tr
                          key={`${day.date}-${day.status}`}
                          className="border-b border-[#e3e9ed]"
                        >
                          <td className="py-1 pr-2 align-top">
                            {formatDate(day.date)}
                            <span className="text-[#4a5a66]">
                              {" "}
                              {weekdayShort(day.date)}
                            </span>
                          </td>
                          <td className="py-1 pr-2 align-top">
                            {STATUS_LABEL[day.status] ?? day.status}
                          </td>
                          <td className="py-1 align-top">
                            {day.reason ? (
                              <>
                                {day.reason}
                                {/*
                                 * Whose words these are. "Sick — hospital appointment"
                                 * signed by the employee is a claim; the same sentence
                                 * signed by the company is a finding, and a payroll
                                 * document must not blur the two.
                                 */}
                                <span className="text-[#4a5a66]">
                                  {day.source === "employee"
                                    ? " (employee's request)"
                                    : " (recorded by the company)"}
                                </span>
                              </>
                            ) : (
                              // Never blank. A blank cell reads as "nothing to say
                              // here"; this says nobody has said it yet, which is a
                              // job on somebody's list.
                              <span className="text-[#4a5a66]">
                                No reason recorded.
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </section>
          )}

          {/*
           * THE SIGN-OFF — one line, not the payslip's two.
           *
           * A payslip is issued to somebody and has two parties: the employer who issues
           * it and the employee who receives it. This register is issued to nobody. It is
           * the company's own working document — every employee's month on one sheet —
           * and the only signature it can carry is the one saying somebody at the company
           * read it before it was filed or paid against. "Checked by" says that; "For the
           * employer" would be signing a document over to its own author.
           *
           * A THIRD OF THE WIDTH, left. The payslip's pair splits the page because there
           * are two of them; a lone line stretched across a landscape roster would be
           * about four inches of rule for a two-inch signature.
           */}
          <section className="mt-10 grid grid-cols-3 gap-12">
            <SignatureLine role="Checked by" name={data.company.name} />
          </section>

          <footer className="mt-6 border-t border-[#c9d2d8] pt-3 text-xs text-[#4a5a66]">
            {/*
             * "No signature is required" is gone for the same reason it went from the
             * payslip: there is now a rule above this sentence contradicting it. What
             * stays true is that nobody typed the figures.
             */}
            <p>
              P present · H half day · A absent · L leave. Figures are computed from
              recorded attendance between {formatDate(data.period.from)} and{" "}
              {formatDate(data.period.to)}. The signature above records that this register
              was checked; it does not alter the figures.
            </p>
          </footer>
        </div>
      </div>
    </div>
  );
}

function Summary({
  label,
  value,
  strong,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className={`border px-3 py-2 ${strong ? "border-[#101920]" : "border-[#c9d2d8]"}`}>
      <span className="block text-[10px] uppercase tracking-wide text-[#4a5a66]">
        {label}
      </span>
      <span className={`block ${strong ? "text-lg font-bold" : "text-base font-semibold"}`}>
        {value}
      </span>
    </div>
  );
}

/**
 * One ruled line with its role and name under it.
 *
 * The salary slips carried a pair of these too, until they were redrawn to fit four to a
 * page; the register is the document that is still signed by hand.
 */
function SignatureLine({ role, name }: { role: string; name: string }) {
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

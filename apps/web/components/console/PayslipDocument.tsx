'use client';

import { formatMoney } from '../../lib/useApi';
import { formatDate, formatWorkedDuration } from '../../lib/dates';
import { addressLinesOf } from '../../lib/employeeCard';
import { amountInWords, slipFigures } from '../../lib/payslip';
import { LetterPrintPage } from '../letters/LetterPrintPage';
import { periodHeading } from './PayrollRegisterDocument';
import type { SalaryPayload } from './SalaryBreakdown';

/**
 * One person's salary slip.
 *
 * PRINTED, NOT GENERATED. The browser's own "Save as PDF" is the download path, so
 * there is no PDF library in the bundle, no server-side renderer to keep in step with
 * this markup, and no second copy of the figures that could disagree with the screen.
 *
 * THE SAME SLIP AT EVERY SIZE. It is drawn in `em` (`.slip` in globals.css) and the sheet
 * around it picks the size: alone on a page here, or four to a page in
 * <PayslipStackDocument>. It carries no id, because there are four of it on one sheet.
 *
 * ONLY WHAT THE PRODUCT KNOWS. The usual payslip template has boxes for HRA, professional
 * tax, TDS and insurance. Nothing here records those, and a printed ₹0.00 beside "Tax
 * Deducted at Source" is a statement about somebody's tax that nobody made.
 */
export function PayslipDocument({ data }: { data: SalaryPayload }) {
  const { company, employee, totals } = data;
  const figures = slipFigures(data);
  const address = company.address ? addressLinesOf(company.address).join(', ') : '';
  // The salary in force at the end of the period, as the register prints it.
  const monthlySalary = data.months[data.months.length - 1]?.monthlySalary ?? null;
  const money = (amount: string | undefined) => formatMoney(amount ?? null);

  return (
    <article className="slip">
      <header className="slip-head">
        {company.logoUrl && <img src={company.logoUrl} alt="" className="slip-logo" />}
        <div>
          <h1 className="slip-company">{company.name}</h1>
          {address && <p className="slip-address">{address}</p>}
          <p className="slip-title">{slipTitle(data.from, data.to)}</p>
        </div>
      </header>

      <section className="slip-summary">
        <dl className="slip-facts">
          <Fact label="Employee Name" value={employee.name} />
          <Fact label="Employee ID" value={employee.employeeCode} />
          <Fact label="Department" value={employee.department} />
          <Fact
            label="Joined"
            value={employee.joiningDate ? formatDate(employee.joiningDate) : null}
          />
          <Fact label="Monthly Salary" value={formatMoney(monthlySalary)} />
          <Fact label="Issued" value={formatDate(new Date().toISOString())} />
        </dl>

        <div className="slip-net">
          <p className="slip-net-amount">{money(figures?.net)}</p>
          <p className="slip-muted">Total Net Pay</p>
          {/* The counts the salary screen shows, under the names it shows them by. */}
          <dl className="slip-days">
            <Days label="Present" value={totals.presentDays} />
            <Days label="Half day" value={totals.halfDays} />
            <Days label="Absent" value={totals.absentDays} />
            <Days label="Leave" value={totals.leaveDays} />
            <Days label="Paid leave" value={totals.paidLeaveDays} />
            <Days label="Week offs" value={totals.weekOffDays} />
            <Days label="Holidays" value={totals.holidayDays} />
          </dl>
        </div>
      </section>

      <section>
        <h2 className="slip-section-title">Income Details</h2>
        <div className="slip-money">
          <div className="slip-side">
            <Row kind="head" label="Earnings" value="Amount" />
            <Row label="Earned Salary" value={money(figures?.earnings.salary)} />
            <Row label="Allowance" value={money(figures?.earnings.allowance)} />
            <Row
              label={
                totals.overtimeMinutes > 0
                  ? `Overtime (${formatWorkedDuration(totals.overtimeMinutes)})`
                  : 'Overtime'
              }
              value={money(figures?.earnings.overtime)}
            />
            {figures?.earnings.other && (
              <Row label="Other Additions" value={money(figures.earnings.other)} />
            )}
            <Row kind="total" label="Gross Earnings" value={money(figures?.gross)} />
          </div>
          <div className="slip-side">
            <Row kind="head" label="Deductions" value="Amount" />
            <Row
              label={figures?.pfPercent ? `PF (${figures.pfPercent}%)` : 'PF'}
              value={money(figures?.deductions.pf)}
            />
            {figures?.deductions.other && (
              <Row label="Other Deductions" value={money(figures.deductions.other)} />
            )}
            <Row kind="total" label="Total Deductions" value={money(figures?.totalDeductions)} />
          </div>
        </div>
      </section>

      <section className="slip-payable">
        <p className="slip-section-title">Total Net Payable</p>
        <p className="slip-muted">Gross Earnings − Total Deductions</p>
        <p className="slip-net-amount">{money(figures?.net)}</p>
        <p className="slip-muted italic">
          {figures
            ? `Amount In Words: ${amountInWords(figures.net)}`
            : 'No salary has been set for this period.'}
        </p>
        {figures?.clamped && (
          <p className="slip-muted">
            Deductions came to more than the earnings, so the payable was held at zero.
          </p>
        )}
      </section>

      <footer className="slip-foot">– This is a system-generated document. –</footer>
    </article>
  );
}

/** One slip on a sheet of its own, for the person downloading just theirs. */
export function PayslipSheet({ data }: { data: SalaryPayload }) {
  return (
    <>
      <LetterPrintPage />
      <div className="slip-sheet slip-sheet-one">
        <PayslipDocument data={data} />
      </div>
    </>
  );
}

/** "Payslip for the Month of October 2026" — or the year, or the two dates. */
function slipTitle(from: string, to: string): string {
  const heading = periodHeading(from, to);
  if (heading.startsWith('Year')) return `Payslip for the ${heading}`;
  // Two dates start with a digit; only a whole calendar month starts with its name.
  return /^\d/.test(heading)
    ? `Payslip for ${heading}`
    : `Payslip for the Month of ${heading}`;
}

function Fact({ label, value }: { label: string; value: string | null }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <span>{value || '—'}</span>
      </dd>
    </>
  );
}

function Days({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Row({
  label,
  value,
  kind,
}: {
  label: string;
  value: string;
  kind?: 'head' | 'total';
}) {
  return (
    <p className={kind ? `slip-row slip-row-${kind}` : 'slip-row'}>
      <span>{label}</span>
      <span>{value}</span>
    </p>
  );
}

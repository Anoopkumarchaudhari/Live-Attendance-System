'use client';

import { PayslipDocument } from './PayslipDocument';
import type { SalaryPayload } from './SalaryBreakdown';

/**
 * What GET /owner/salary/slips returns: every person's workings, the company once.
 *
 * Each entry is a `SalaryPayload` without its company block — the stack puts the one
 * block back on every slip, so a slip printed from here and a slip printed from the
 * drill-down are the same component fed the same fields.
 */
export interface SlipsExport {
  period: { from: string; to: string };
  company: SalaryPayload['company'];
  slips: Omit<SalaryPayload, 'company'>[];
}

/**
 * A stack of payslips — everyone the salary table is showing, one person to a sheet.
 *
 * NOT THE REGISTER. That is one document for the owner's file, a row per person with
 * a grand total. This is many documents, each meant for the person named on it, printed
 * in one go so payday does not mean opening thirty drill-downs. The page break between
 * them is in the print rules (`.payslip-stack .payslip-sheet`), and it is the whole
 * point: the foot of one person's pay must never share a sheet with the next person's
 * name, because each sheet is handed to a different person.
 *
 * PRINTED, NOT GENERATED, on the same grounds as the single slip: the browser's own
 * "Save as PDF" is the download, so there is no PDF library and no second copy of the
 * figures to drift from the screen.
 */
export function PayslipStackDocument({ data }: { data: SlipsExport }) {
  return (
    <div className="payslip-stack">
      {data.slips.map((slip) => (
        <div key={slip.employee.id} className="payslip-sheet">
          <PayslipDocument data={{ ...slip, company: data.company }} />
        </div>
      ))}
    </div>
  );
}

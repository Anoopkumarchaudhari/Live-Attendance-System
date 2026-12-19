'use client';

import { LetterPrintPage } from '../letters/LetterPrintPage';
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

const PER_SHEET = 4;

/**
 * Everyone the salary table is showing, four slips to an A4 sheet, to be cut apart.
 *
 * NOT THE REGISTER. That is one document for the owner's file, a row per person with a
 * grand total. This is many documents, each meant for the person named on it.
 *
 * THE CUT IS WHAT KEEPS PAY PRIVATE. Each slip is handed to a different person, so each
 * stays wholly inside its own quarter of the sheet, and the lines between them are drawn
 * where the paper halves — folding it finds the same line.
 */
export function PayslipStackDocument({ data }: { data: SlipsExport }) {
  const sheets: SlipsExport['slips'][] = [];
  for (let i = 0; i < data.slips.length; i += PER_SHEET) {
    sheets.push(data.slips.slice(i, i + PER_SHEET));
  }

  return (
    <>
      <LetterPrintPage />
      <div>
        {sheets.map((slips) => (
          <div key={slips[0]?.employee.id} className="slip-sheet slip-sheet-four">
            {slips.map((slip) => (
              <PayslipDocument
                key={slip.employee.id}
                data={{ ...slip, company: data.company }}
              />
            ))}
            <div aria-hidden="true" className="slip-cut slip-cut-across">
              <Scissors />
            </div>
            {/* The last sheet may hold fewer than four. With an empty bottom row there is
                nothing below the first cut to divide, so the second stops at it. */}
            <div
              aria-hidden="true"
              className="slip-cut slip-cut-down"
              style={{ height: slips.length > 2 ? '296mm' : '148mm' }}
            >
              <Scissors />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

/**
 * DRAWN, not the ✂ character: that one is a black glyph on Windows, a coloured emoji on a
 * phone and an empty box wherever the font is missing.
 */
function Scissors() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M8.12 8.12 12 12M20 4 8.12 15.88M14.8 14.8 20 20" />
    </svg>
  );
}

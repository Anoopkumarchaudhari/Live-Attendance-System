/**
 * CSV, written properly.
 *
 * WHY CSV AND NOT A PRINTED DOCUMENT, when payslips go through window.print(). A payslip
 * is a DOCUMENT — letterhead, a fixed layout, something filed or handed over. Attendance
 * is DATA: it gets sorted, totalled, and pasted into whatever the accountant already
 * uses. A PDF of a table is the one shape that serves neither, so the two exports are
 * deliberately different formats rather than inconsistent ones.
 *
 * Four details separate a CSV that works from one that only looks like it does, and all
 * four bite on exactly this data.
 */

/**
 * A leading =, +, - or @ makes Excel and Google Sheets treat the cell as a FORMULA.
 *
 * This is not theoretical here: correction reasons and day notes are free text typed by
 * an owner, and names come from whatever an employee entered at signup. `=1+1` is the
 * harmless demonstration; the real ones reach across sheets or out to a URL, and they
 * run when the file is opened, on a machine that trusts it because it came from payroll.
 *
 * A leading apostrophe is the standard neutraliser — the spreadsheet shows the text and
 * evaluates nothing.
 */
const FORMULA_LEAD = /^[=+\-@\t\r]/;

/** Negative numbers start with '-' too, and quoting those as text would be wrong. */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

function neutralise(value: string): string {
  return FORMULA_LEAD.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : value;
}

/**
 * Quoted only when it has to be, so numeric columns still import as numbers rather than
 * as text somebody has to convert before they can sum them.
 */
function cell(value: string | number | null | undefined): string {
  const text = neutralise(value === null || value === undefined ? '' : String(value));
  return /["\r\n,]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** RFC 4180 line endings. Excel is the target and it wants CRLF. */
export function toCsv(rows: readonly (readonly (string | number | null | undefined)[])[]): string {
  return rows.map((row) => row.map(cell).join(',')).join('\r\n');
}

/**
 * Hands the file to the browser.
 *
 * THE BYTE ORDER MARK IS LOAD-BEARING. Excel on Windows does not assume UTF-8: without
 * it, a name in Devanagari, a ₹, or the em dash this app uses for "no value" all arrive
 * as mojibake — and the person who opens the file has no way to know it was the export
 * rather than the data. Every other reader tolerates the BOM.
 */
/**
 * Written as an escape, never as the character itself. A literal BOM in source is
 * invisible: a formatter, an editor or a careless paste can drop it, and nothing fails —
 * the export just starts mangling names, months after the change that did it.
 */
const BOM = '\uFEFF';

export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([BOM + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  // Appended rather than clicked detached: Firefox ignores a click on an element that
  // is not in the document.
  document.body.appendChild(link);
  link.click();
  link.remove();

  /*
   * Revoked on the next tick, not immediately. The click starts the download
   * asynchronously, and tearing the object URL down in the same frame cancels it in
   * some browsers — a bug that shows up as "the button does nothing", intermittently.
   */
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Spaces and slashes in a filename survive most systems; being strict costs nothing. */
export function safeFilename(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
}

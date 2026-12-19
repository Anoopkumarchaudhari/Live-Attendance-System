/**
 * The page a letter is printed on: A4, with no margin.
 *
 * WHY A LETTER NEEDS ITS OWN PAGE RULE. Every other document here prints inside the 14mm
 * margin globals.css sets, and a letter cannot: half the designs run colour to the edge
 * of the sheet — a band across the top, a rail down the side — and inside a margin each
 * of those is a coloured box floating on white.
 *
 * WHY IT IS A <style> MOUNTED WITH THE LETTER, and not a rule in globals.css.
 *
 * It WAS a rule there: a named page (`@page letter`) that only the letter asked for. That
 * printed a BLANK SHEET with every letter. A browser must start a new page wherever the
 * page type changes, and the letter is never the only thing in the document — the console
 * shell is in front of it and whatever the framework appends is behind it, both hidden,
 * both zero pixels tall, and both on the ordinary page type. Empty or not, the change of
 * type on either side of the letter is a forced break, and a forced break with nothing
 * before it is a blank page.
 *
 * So there is no second page type. This changes the ONE page rule for as long as it is
 * mounted, and everything in the document — the hidden shell included — is on the same
 * kind of page, with nothing to break between. It is rendered only beside a letter that
 * is about to be printed (see LetterMaker), so the attendance sheet and the payroll
 * register never see it and keep their margin. The salary slips mount it too: their cut
 * lines fall on the middle of the sheet, which they can only find when the page starts at
 * the edge of the paper.
 *
 * It also takes the browser's own header and footer off the sheet — the date, the page
 * title, the address of this console — which are drawn in the margin and have nowhere to
 * go when there is none. A letter handed to an employee should not have
 * "localhost:3000/owner/offer-letter" printed along its foot.
 */
export function LetterPrintPage() {
  return <style>{'@media print { @page { size: A4; margin: 0; } }'}</style>;
}

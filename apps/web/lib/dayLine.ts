/**
 * What a day says when it has no times on it.
 *
 * THE PROBLEM THIS SOLVES. A day with no punches used to render as three labelled cells
 * — IN, OUT, HOURS — each holding an em dash. Three headings and three dashes is the
 * most ink any row on the list can spend, and it is spent on the rows that have the
 * least to report. Worse, it is spent identically on days that mean completely
 * different things: a Sunday off, a public holiday, approved leave and an unexplained
 * absence all rendered as the same row of dashes, and the only thing separating them was
 * a chip at the other end of the row.
 *
 * So the row says WHY there are no times instead of drawing the absence three times.
 * One phrase, in the same place the times would have been, and the reader learns the
 * fact the dashes were hiding.
 *
 * IT IS NOT THE STATUS LABEL. The chip beside it already reads "Week off" or "Absent";
 * repeating that word two centimetres to its left tells nobody anything. These phrases
 * say what the ABSENCE OF PUNCHES means in each case — a week off has none because none
 * were due, an absence has none because none were made, and that difference is the whole
 * content of the row.
 */
const NO_PUNCH: Record<string, string> = {
  weekend: 'Week off — no shift',
  holiday: 'Holiday — no shift',
  leave: 'On leave',
  half_day: 'No punch recorded',
  present: 'No punch recorded',
  absent: 'No punch recorded',
};

/**
 * `status` is a plain string rather than DayStatus because both callers take it off a
 * server payload typed as one — an unrecognised value must degrade to a sentence, not
 * throw, and it is the same reason the chip maps beside them are keyed loosely.
 */
export function noPunchLine(status: string): string {
  return NO_PUNCH[status] ?? 'No punch recorded';
}

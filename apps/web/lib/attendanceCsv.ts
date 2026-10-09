import { safeFilename, toCsv } from './csv';
import { weekdayName } from './dates';

/**
 * The attendance export, shared by the owner's table and an employee's own history.
 *
 * ONE BUILDER FOR BOTH, because the interesting columns are the ones that are easy to
 * get subtly different: whether a day was corrected, from what to what, and on whose
 * authority. Two copies of that would agree on the day they were written and diverge on
 * the first change to either.
 *
 * WHAT IT EXPORTS IS WHAT IS ON SCREEN. The rows handed in are the FILTERED ones, so the
 * file matches the table the person is looking at — including the status chips they
 * ticked and, for an owner, the employee they picked. Re-querying the server would mean
 * re-implementing both filters somewhere they could disagree with the view.
 */

/**
 * Structural, so both pages' row types satisfy it without either importing the other's.
 * The employee's own history has no `name` or `employeeCode` — every row is theirs.
 */
export interface ExportableAttendanceRow {
  workDate: string;
  employeeCode?: string | null;
  name?: string;
  department?: string | null;
  firstIn: string | null;
  lastOut: string | null;
  workedMinutes: number;
  dayStatus: string;
  isLate?: boolean;
  lateByMinutes?: number;
  /** Minutes past a full day, and whether anybody has agreed to them. */
  overtimeMinutes?: number;
  overtimeApproved?: boolean;
  edited?: {
    by: string | null;
    field?: string | null;
    oldValue?: string | null;
    newValue?: string | null;
    reason: string | null;
  } | null;
  /** The owner correcting what the day counts as: from what, on whose word, and why. */
  statusCorrection?: {
    by: string | null;
    from?: string | null;
    reason: string | null;
  } | null;
  reason?: { text: string; by: string } | null;
  /**
   * The employee's own account of arriving late, given at check-in.
   *
   * A COLUMN OF ITS OWN rather than merged into `reason`. A spreadsheet is where an
   * owner reconciles a month, and "who said this" is exactly the distinction that gets
   * lost once two authors' sentences share a cell — the owner's note is the company's
   * position, this is the employee's.
   */
  lateReason?: { text: string } | null;
}

const STATUS_WORD: Record<string, string> = {
  present: 'Present',
  half_day: 'Half day',
  absent: 'Absent',
  leave: 'Leave',
  weekend: 'Week off',
  holiday: 'Holiday',
};

export function attendanceCsv(
  rows: readonly ExportableAttendanceRow[],
  options: {
    /** True for the owner's table, which spans people. */
    withEmployee: boolean;
    /** The caller's timezone-bound formatter, so the file agrees with the screen. */
    formatTime: (iso: string | null) => string;
  },
): string {
  const { withEmployee, formatTime } = options;

  const header = [
    /*
     * ISO, not the dd-mm-yyyy this app shows everywhere else, and this is the one place
     * that convention is wrong. The screen format exists so a human cannot misread
     * 08-05-2026; a spreadsheet has the opposite problem — it has to PARSE the column,
     * and dd-mm-yyyy is read as mm-dd by any machine whose locale is not Indian, which
     * silently reorders a month. YYYY-MM-DD is unambiguous everywhere and sorts as text.
     */
    'Date',
    'Weekday',
    ...(withEmployee ? ['Employee code', 'Name', 'Department'] : []),
    'Check in',
    'Check out',
    // Named for what the cell contains, because it is no longer what the screen shows:
    // 8.5 here, 08:30 there. A column headed "Hours" holding 8.5 beside a table
    // reading 08:30 is the kind of difference somebody finds while reconciling.
    'Hours (decimal)',
    /*
     * TWO COLUMNS, NOT ONE, and the split is the whole point of exporting overtime at
     * all. "Overtime (decimal)" is what was WORKED past a full day; "Overtime approved"
     * is whether anybody has agreed to it. A single column would force the file to pick
     * one meaning, and either choice is wrong somewhere — a total that silently includes
     * unapproved hours overstates the wage bill, and one that silently drops them hides
     * work people actually did.
     */
    'Overtime (decimal)',
    'Overtime approved',
    'Status',
    'Late by (min)',
    // The correction, spread across columns rather than packed into one sentence: an
    // owner reconciling a month wants to filter on "was this edited", not read prose.
    'Corrected by',
    'Original time',
    'Corrected time',
    'Correction reason',
    /*
     * Its own columns, not folded into the time correction's. "Status" above already
     * shows what the day counts as NOW, so this is the only place the file says it was
     * something else until a person decided otherwise — which is exactly what an
     * accountant reconciling paid days against the punch times needs to filter on.
     */
    'Status corrected by',
    'Status was',
    'Status correction reason',
    'Day reason',
    'Late reason (employee)',
  ];

  const body = rows.map((row) => [
    row.workDate,
    weekdayName(row.workDate),
    ...(withEmployee
      ? [row.employeeCode ?? '', row.name ?? '', row.department ?? '']
      : []),
    formatTime(row.firstIn),
    formatTime(row.lastOut),
    /*
     * DECIMAL HOURS, DELIBERATELY DIFFERENT FROM THE SCREEN, which now prints hh:mm.
     *
     * This column exists to be summed. `=SUM(H2:H32)` over 8.5 and 7.25 gives 15.75;
     * over "08:30" and "07:15" Excel and Sheets guess — sometimes times, sometimes
     * text, depending on the machine's locale — and a payroll total that depends on
     * which laptop opened the file is worse than one nobody can read at a glance.
     *
     * The screen and the sheet answer different questions: "how long was Tuesday" wants
     * 08:30, "what do the month's hours come to" wants a number. Anyone reconciling the
     * two multiplies by sixty, which is a conversion a spreadsheet does and a person
     * reading a table should not have to.
     */
    (row.workedMinutes / 60).toFixed(1),
    // Decimal for the same reason the column above it is: this one exists to be summed.
    ((row.overtimeMinutes ?? 0) / 60).toFixed(1),
    // 'yes'/'no' rather than TRUE/FALSE: spreadsheets coerce the latter into booleans
    // whose rendering depends on the machine's locale, and this column is read, not
    // computed on.
    row.overtimeMinutes ? (row.overtimeApproved ? 'yes' : 'no') : '',
    STATUS_WORD[row.dayStatus] ?? row.dayStatus,
    row.isLate ? (row.lateByMinutes ?? 0) : 0,
    row.edited?.by ?? '',
    // Empty rather than a dash when a correction FILLED a time in rather than moving
    // one: an empty cell is a missing value, and '—' is a character somebody has to
    // strip before they can use the column.
    row.edited?.oldValue ? formatTime(row.edited.oldValue) : '',
    row.edited?.newValue ? formatTime(row.edited.newValue) : '',
    row.edited?.reason ?? '',
    // 'employer' where the name was not the exporter's to read — an employee's own file.
    // Never empty on a corrected row: the first column is what "was this one changed"
    // filters on.
    row.statusCorrection ? (row.statusCorrection.by ?? 'employer') : '',
    row.statusCorrection?.from
      ? (STATUS_WORD[row.statusCorrection.from] ?? row.statusCorrection.from)
      : '',
    row.statusCorrection?.reason ?? '',
    row.reason?.text ?? '',
    row.lateReason?.text ?? '',
  ]);

  return toCsv([header, ...body]);
}

/**
 * `attendance-2026-08-01-to-2026-08-31.csv`, plus whatever narrowed it.
 *
 * The filters are IN THE NAME because these files collect in a downloads folder, and
 * two exports of the same month — one of everybody, one of the absences — are otherwise
 * distinguishable only by opening them.
 */
export function attendanceFilename(input: {
  from: string;
  to: string;
  employeeName?: string | null;
  statuses?: ReadonlySet<string>;
}): string {
  const parts = ['attendance', input.from, 'to', input.to];

  if (input.employeeName) parts.push(safeFilename(input.employeeName));

  if (input.statuses && input.statuses.size > 0) {
    // Sorted, so the same selection always produces the same name whatever order the
    // boxes were ticked in.
    parts.push([...input.statuses].sort().join('-'));
  }

  return `${parts.join('-')}.csv`;
}

import { formatDate, formatWorkedHours, weekdayName } from './dates';

/**
 * Grouping the attendance table.
 *
 * WHY IT IS WORTH HAVING, given the filters already narrow. A filter answers "show me
 * less"; grouping answers "arrange what is left so I can read it". The rows arrive
 * ordered by date, which is the right shape for "who was in on Tuesday" and the wrong
 * one for every question about a PERSON — one employee's month is thirty rows scattered
 * down a list of the whole roster's, and comparing their Mondays means scrolling past
 * everybody else's.
 *
 * PURE, and grouping the rows ALREADY FETCHED. Same reasoning as the filters: the
 * period bounds what crosses the wire, and this only decides how it is arranged.
 */

export type GroupBy = 'none' | 'date' | 'employee' | 'department';

export interface GroupableRow {
  workDate: string;
  userId?: string;
  name?: string;
  employeeCode?: string | null;
  department?: string | null;
  workedMinutes: number;
  dayStatus: string;
}

export interface AttendanceGroup<T extends GroupableRow> {
  /** Stable across re-renders, so React does not remount a section on every keystroke. */
  key: string;
  label: string;
  /** The second line: what this group adds up to. */
  meta: string;
  rows: T[];
}

/** "3 days · 18:30 hrs" — the count is of ROWS, so it reads as days or as people. */
function summarise(rows: readonly GroupableRow[], noun: string): string {
  const worked = rows.reduce((sum, row) => sum + row.workedMinutes, 0);
  const absent = rows.filter((row) => row.dayStatus === 'absent').length;

  const parts = [
    `${rows.length} ${rows.length === 1 ? noun : `${noun}s`}`,
    // Same hh:mm as the column it summarises. A heading reading 18.5 over rows reading
    // 08:05 and 10:25 makes the reader wonder which of the three is the odd one.
    `${formatWorkedHours(worked)} hrs`,
  ];
  /*
   * Absences are called out and nothing else is. They are the reason somebody opens a
   * grouped view at all — "which of my staff has a problem month" — and a line that
   * listed every status would be a second table nobody reads.
   */
  if (absent > 0) parts.push(`${absent} absent`);

  return parts.join(' · ');
}

/**
 * `null` when nothing is grouped, so the caller renders its ordinary flat table rather
 * than a single section wrapped around everything.
 */
export function groupAttendance<T extends GroupableRow>(
  rows: readonly T[],
  groupBy: GroupBy,
): AttendanceGroup<T>[] | null {
  if (groupBy === 'none') return null;

  const buckets = new Map<string, { label: string; rows: T[] }>();

  for (const row of rows) {
    let key: string;
    let label: string;

    if (groupBy === 'date') {
      key = row.workDate;
      label = `${formatDate(row.workDate)} · ${weekdayName(row.workDate)}`;
    } else if (groupBy === 'employee') {
      /*
       * Keyed on the USER ID, labelled with the name. Two people can share a name, and
       * grouping on the label would silently merge their months into one section whose
       * total belongs to neither of them.
       */
      key = row.userId ?? row.name ?? '';
      label = row.employeeCode ? `${row.name} · ${row.employeeCode}` : (row.name ?? '—');
    } else {
      // Nulls are their own group, named. Dropping them would lose rows from a table
      // whose whole job is to account for every day.
      key = row.department ?? '';
      label = row.department ?? 'No department';
    }

    const bucket = buckets.get(key);
    if (bucket) bucket.rows.push(row);
    else buckets.set(key, { label, rows: [row] });
  }

  const groups = [...buckets].map(([key, bucket]) => ({
    key,
    label: bucket.label,
    meta: summarise(bucket.rows, groupBy === 'date' ? 'row' : 'day'),
    rows: bucket.rows,
  }));

  /*
   * Dates newest first, matching the ungrouped order and the way the period reads.
   * Everything else alphabetically — a roster in a stable order is one you can find a
   * name in, and insertion order would shuffle the sections whenever the filter changed.
   */
  return groupBy === 'date'
    ? groups.sort((a, b) => b.key.localeCompare(a.key))
    : groups.sort((a, b) => a.label.localeCompare(b.label));
}

/** The grouped rows, flattened back — what the exports write, so file matches screen. */
export function flattenGroups<T extends GroupableRow>(
  groups: AttendanceGroup<T>[] | null,
  fallback: readonly T[],
): T[] {
  return groups ? groups.flatMap((group) => group.rows) : [...fallback];
}

/**
 * What one row of an attendance table IS, in a word.
 *
 * A ROW IS ONE PERSON'S DAY, which is only "a day" when the table holds one person.
 * Both the download button and the printed sheet counted rows and called them days, so
 * five staff on a single date offered "5 days" and three weeks across a roster read
 * "71 days" — a number matching neither the range on screen nor anything beneath it.
 * On a printed sheet, which outlives the screen that made it, that is the figure
 * somebody quotes back later.
 *
 * Derived rather than fixed, because the singular case is real and common: filtered to
 * one person, or on their own history, every row IS a day of theirs and "days" is
 * exactly right.
 *
 * Identity falls back to the name only because the employee's own rows carry no
 * `userId` — there, every row is theirs and one distinct value is the correct answer.
 */
export function rowUnit(rows: readonly { userId?: string; name?: string }[]): string {
  const people = new Set(rows.map((row) => row.userId ?? row.name ?? '')).size;
  if (people > 1) return rows.length === 1 ? 'record' : 'records';
  return rows.length === 1 ? 'day' : 'days';
}

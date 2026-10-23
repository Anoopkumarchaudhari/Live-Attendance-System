'use client';

import { useId, useMemo, useState } from 'react';
import type { FilterableEmployee } from './EmployeeFilter';

/**
 * Who a rule variant applies to — tick boxes, inline, with a search box above them.
 *
 * NOT THE DROPDOWN (EmployeeFilter). That control narrows a table and closes when it is
 * done; this one is part of a form that stays open while the owner works down a list,
 * and a list behind a button is a list nobody notices is incomplete. The boxes sit in
 * the card, scroll inside their own frame, and the search is what makes a roster of a
 * few hundred usable without paging.
 *
 * "SELECT ALL" TICKS EVERYBODY SHOWING — the whole roster, or the search's matches —
 * as explicit members. It is a shortcut for ticking, not a standing rule: somebody hired
 * next month is on the company default until they are ticked in, which is what "all"
 * ought to mean on a rule that exists to be an exception.
 *
 * `heldBy` names the group somebody is already in for this rule, shown beside their
 * name. Ticking them here MOVES them (see lib/ruleOverrides assignMember); the label is
 * there so the move is a thing the owner did rather than a thing that happened.
 */
export function EmployeePicker({
  employees,
  selected,
  onToggle,
  onSelectAll,
  heldBy,
  loading = false,
}: {
  employees: readonly FilterableEmployee[];
  selected: ReadonlySet<string>;
  onToggle: (userId: string, on: boolean) => void;
  /** Called with the ids currently shown — every one of them, after the search. */
  onSelectAll: (userIds: string[]) => void;
  /** The name of the other group a person is in for this rule, if any. */
  heldBy?: (userId: string) => string | undefined;
  loading?: boolean;
}) {
  const [query, setQuery] = useState('');
  const searchId = useId();

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return employees;
    return employees.filter(
      (e) =>
        e.name.toLowerCase().includes(needle) ||
        (e.employeeCode ?? '').toLowerCase().includes(needle),
    );
  }, [employees, query]);

  const allShownTicked = shown.length > 0 && shown.every((e) => selected.has(e.id));

  return (
    <div className="rounded-card border border-line bg-surface">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <label htmlFor={searchId} className="sr-only">
          Find an employee
        </label>
        <input
          id={searchId}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Find by name or ID"
          className="h-9 min-w-0 flex-1 border border-line bg-surface px-2 text-body text-ink placeholder:text-ink3"
        />
        <button
          type="button"
          disabled={shown.length === 0 || allShownTicked}
          onClick={() => onSelectAll(shown.map((e) => e.id))}
          className="btn btn-secondary btn-sm shrink-0"
        >
          {query.trim() ? 'Select all shown' : 'Select all'}
        </button>
        <span className="tnum shrink-0 font-mono text-label text-ink3">
          {selected.size} of {employees.length}
        </span>
      </div>

      {/* Scrolls inside itself: a roster of fifty is taller than a phone, and a list
          that ran past the card could not be scrolled to without losing the card. */}
      <ul className="max-h-56 overflow-y-auto">
        {loading && <li className="px-3 py-2.5 text-body text-ink3">Loading the roster…</li>}
        {!loading && shown.length === 0 && (
          <li className="px-3 py-2.5 text-body text-ink3">
            {employees.length === 0 ? 'Nobody is on the roster yet.' : 'Nobody matches that.'}
          </li>
        )}
        {shown.map((employee) => {
          const elsewhere = heldBy?.(employee.id);
          const ticked = selected.has(employee.id);
          return (
            <li key={employee.id}>
              <label className="flex cursor-pointer items-center gap-2.5 border-b border-line px-3 py-2 text-body text-ink last:border-b-0 hover:bg-raised">
                <input
                  type="checkbox"
                  checked={ticked}
                  onChange={(event) => onToggle(employee.id, event.target.checked)}
                />
                <span className="min-w-0 flex-1 truncate">
                  {employee.name}
                  {employee.employeeCode && (
                    <span className="ml-1.5 font-mono text-label text-ink3">
                      {employee.employeeCode}
                    </span>
                  )}
                </span>
                {elsewhere && !ticked && (
                  <span className="shrink-0 text-label text-warn">in {elsewhere}</span>
                )}
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

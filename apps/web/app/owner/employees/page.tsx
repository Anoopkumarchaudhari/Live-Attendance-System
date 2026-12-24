'use client';

import Link from 'next/link';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAlert } from '../../../components/ui/AlertDialog';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import { Avatar } from '../../../components/console/Avatar';
import { Drawer } from '../../../components/ui/Drawer';
import { EmployeeCardDialog } from '../../../components/console/EmployeeCard';
import { EmployeeCardGrid } from '../../../components/console/EmployeeCardGrid';
import { JoinQrButton } from '../../../components/console/JoinQr';
import { matchesSearch, type CardContext } from '../../../lib/employeeCard';
import { Segmented } from '../../../components/ui/Segmented';
import { Button, Field, ListSkeleton } from '../../../components/ui/primitives';
import { CONTROL } from '../../../components/ui/Form';
import { authedFetch, formatMoney, useApi } from '../../../lib/useApi';
import { formatDate, formatDateTime } from '../../../lib/dates';
import { compensationInForce, hourlyBySalary } from '../../../lib/compensation';
import { useLiveReload } from '../../../lib/live';

/**
 * §8.4 — the roster and compensation.
 *
 * Approving staff moved to Requests, which holds every decision an owner owes
 * somebody. What is left here is a pointer, so a waiting queue is still impossible to
 * miss from the page an owner opens to look at their people.
 *
 * THE ROSTER SHOWS FACES. Not as ornament: since 0011 that photo is what a punch is
 * matched against, so it is the same object as the person's ability to record
 * attendance. An owner who cannot see it cannot answer "why can Priya not check in",
 * and the answer is very often "there is no photo on her record" — which the roster now
 * says out loud instead of leaving to be discovered at the door.
 */

interface Pending {
  id: string;
  name: string;
  email: string;
  requestedAt: string;
  addressState: string | null;
  addressDistrict: string | null;
  addressFull: string | null;
}

interface Employee {
  id: string;
  employeeCode: string | null;
  name: string;
  email: string;
  phone: string | null;
  department: string | null;
  /** A 5-minute signed link into private storage, or null when none is on file. */
  photoUrl: string | null;
  /** Whether a face template exists. Without one this person cannot punch. */
  faceEnrolled: boolean;
  /** 'approved' | 'inactive' | 'deleted' — see USER_STATUS in the shared enums. */
  status: string;
  joiningDate: string | null;
  monthlySalary: string | null;
  /** Price per hour of overtime on the current pay record; null is "by salary". */
  overtimeRate: string | null;
  deactivatedAt: string | null;
  deletedAt: string | null;
  /** Set while too many wrong passwords have the account locked; null otherwise. */
  lockedUntil: string | null;
}

/**
 * Locked right now. Checked against the clock as well as the server's answer, because
 * the roster may have been loaded before the lock ran out on its own.
 */
function isLocked(employee: Employee): boolean {
  return (
    employee.status !== 'deleted' &&
    employee.lockedUntil !== null &&
    new Date(employee.lockedUntil).getTime() > Date.now()
  );
}

/**
 * What the three states are CALLED on screen, which is not what they are called in the
 * database. 'approved' is a word from the join flow and means nothing to an owner
 * looking at somebody who has worked here for a year; 'deleted' overstates what happened,
 * since the record is still there and can be brought back.
 */
const STATUS_LABEL: Record<string, string> = {
  approved: 'Active',
  inactive: 'Deactivated',
  deleted: 'Removed',
};

/**
 * A badge, and only when there is something to say.
 *
 * Nothing is rendered for an active person. A roster where every row carries a green
 * "Active" pill trains the eye to skip the column, which is the column the two rows that
 * matter live in.
 */
function StatusBadge({ status }: { status: string }) {
  if (status === 'approved') return null;
  const removed = status === 'deleted';
  return (
    <span
      className={`mt-0.5 inline-block px-1.5 py-0.5 font-mono text-label uppercase tracking-[0.1em] ${
        removed ? 'bg-absent-soft/25 text-absent' : 'bg-warn-soft/25 text-warn'
      }`}
    >
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

export default function EmployeesPage() {
  const pending = useApi<{ pending: Pending[] }>('/owner/employees/pending');
  /*
   * THE TOGGLE IS IN THE URL, so it is the query key too — flipping it fetches the other
   * list and useApi caches both. Filtering a single list on the client would mean holding
   * every person who ever worked here in memory to show the handful who still do.
   */
  const [showRemoved, setShowRemoved] = useState(false);
  const roster = useApi<{ employees: Employee[] }>(
    showRemoved ? '/owner/employees?includeRemoved=true' : '/owner/employees',
  );
  /**
   * People waiting to join appear here as they ask, and leave the list — and join the
   * roster under it — when they are approved from another screen or another device.
   */
  useLiveReload(() => {
    pending.reload();
    roster.reload();
  }, ['requests']);

  const [salaryFor, setSalaryFor] = useState<Employee | null>(null);
  /**
   * The company's local today, for the pay dialog's "effective from" default. The
   * roster response does not carry it, and the browser's UTC date is yesterday for an
   * Indian owner before 05:30. `/auth/me` returns it and is cached like any other read.
   */
  const me = useApi<{ today?: string }>('/auth/me', { silent: true });
  const today = me.data?.today ?? new Date().toISOString().slice(0, 10);
  const [viewing, setViewing] = useState<Employee | null>(null);
  /** Whose ID card is open. */
  const [cardFor, setCardFor] = useState<Employee | null>(null);

  /*
   * ROW OR CARD, remembered per browser. Read after mount rather than in the initial
   * state: the server renders Row, and a client that started on Card would disagree
   * with it at hydration. The store may be absent or refuse — a private window — so
   * both reads and writes are wrapped, and the page works without it.
   */
  const [view, setView] = useState<'row' | 'card'>('row');
  useEffect(() => {
    try {
      if (localStorage.getItem('employees.view') === 'card') setView('card');
    } catch {
      /* no store, no memory of the choice */
    }
  }, []);
  const chooseView = (next: 'row' | 'card') => {
    setView(next);
    try {
      localStorage.setItem('employees.view', next);
    } catch {
      /* same */
    }
  };
  const [query, setQuery] = useState('');

  // The company half of every card, once, and only while cards are on screen.
  const cardContext = useApi<CardContext>(
    view === 'card' ? '/owner/employees/card-context' : null,
    { silent: true },
  );

  const waiting = pending.data?.pending ?? [];
  const employees = roster.data?.employees ?? [];
  /** The search, over both views. */
  const shown = employees.filter((employee) => matchesSearch(employee, query));
  /*
   * Worth counting on its own line: these people are on the roster, look active, and
   * cannot record attendance. Nothing else on this screen would say so.
   *
   * Removed and deactivated people are excluded — neither can punch anyway, so counting
   * them here would inflate a warning about a problem nobody has.
   */
  const withoutFace = employees.filter(
    (employee) => !employee.faceEnrolled && employee.status === 'approved',
  ).length;

  return (
    <div className="space-y-8 print:hidden">
      {/* A failed roster load reports itself; the salary dialog carries its own error. */}
      {roster.error && (
        <p role="alert" className="border-l-4 border-absent bg-absent-soft/18 px-4 py-3 text-body text-absent">
          {roster.error}
        </p>
      )}

      {/*
       * Deciding happens on Requests, which is the one place an owner answers people —
       * approvals and leave together. This is only the pointer, so the roster does not
       * become a second home for the same action and the two cannot drift apart.
       */}
      {waiting.length > 0 && (
        <Link
          href="/owner/requests"
          className="flex flex-wrap items-center justify-between gap-3 border border-warn/40 bg-warn-soft/18 p-5 transition-colors duration-micro hover:bg-warn-soft/25"
        >
          <span>
            <span className="block font-display text-body font-semibold uppercase tracking-wide text-ink">
              {waiting.length} waiting for approval
            </span>
            <span className="mt-1 block text-body text-ink2">
              Nobody can record attendance until you approve them.
            </span>
          </span>
          <span className="shrink-0 font-mono text-label uppercase tracking-[0.14em] text-brand-ink">
            Open requests →
          </span>
        </Link>
      )}

      {/*
       * Somebody on the roster with no photo cannot punch, and nothing else on this
       * screen would tell an owner that — they find out when the person is standing at
       * the door. Only rendered when it is true of somebody.
       */}
      {withoutFace > 0 && (
        <p className="border-l-4 border-warn bg-warn-soft/18 px-4 py-3 text-body text-ink2">
          <span className="font-medium text-ink">
            {withoutFace} {withoutFace === 1 ? 'person has' : 'people have'} no photo on
            file.
          </span>{' '}
          Attendance is matched against that photo, so they cannot check in until they
          take one on their own profile page.
        </p>
      )}

      {/*
       * ROW OR CARD, AND A SEARCH OVER BOTH. The roster is in memory, so the search
       * filters as it is typed, and the counts and the empty message follow it.
       */}
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
            View
          </span>
          <div className="mt-1">
            <Segmented
              label="How the roster is shown"
              value={view}
              onChange={chooseView}
              options={[
                { value: 'row', label: 'Row' },
                { value: 'card', label: 'Card' },
              ]}
            />
          </div>
        </div>
        <label className="min-w-0 basis-full sm:flex-1 sm:basis-auto sm:max-w-sm">
          <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
            Search
          </span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Name, code, department or email"
            className="mt-1 h-11 w-full rounded-ctl border border-line bg-surface px-3 text-body text-ink placeholder:text-ink3 hover:border-brand-sub/60"
          />
        </label>
        {/* Beside the search, where new people are looked for: the way to add them. */}
        <JoinQrButton />
      </div>

      {/* The grid cannot tell "still loading" from "nobody matches"; it is not asked to. */}
      {view === 'card' && !roster.data && roster.loading && (
        <ListSkeleton rows={3} rowClassName="h-48" label="Loading the roster…" />
      )}

      {view === 'card' && roster.data && (
        <EmployeeCardGrid
          employees={shown.filter((employee) => employee.status !== 'deleted')}
          roster={employees.filter((employee) => employee.status !== 'deleted')}
          context={cardContext.data}
          error={cardContext.error}
          onRetry={cardContext.reload}
        />
      )}

      {view === 'row' && (
        <section className="overflow-hidden rounded-card border border-line bg-surface">
          <header className="flex items-center justify-between gap-4 border-b border-line px-4 py-3 sm:px-5">
            <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
              Roster
            </h2>
            {/*
              A CHECKBOX, NOT A TAB. Removed people are an occasional errand — checking a
              payslip, restoring somebody who came back — not a second view of the roster
              worth half the header. Off by default, and it says how many are behind it so
              an owner never has to tick it to find out there are none.
            */}
            <label className="flex cursor-pointer items-center gap-2 text-label text-ink3">
              <input
                type="checkbox"
                checked={showRemoved}
                onChange={(event) => setShowRemoved(event.target.checked)}
                className="h-4 w-4 accent-brand-ink"
              />
              Show removed
            </label>
          </header>

          {/*
           * TWO RENDERINGS OF ONE LIST, the same trade the attendance table makes.
           *
           * Six columns on a 360px screen means scrolling right to read the salary and
           * losing the name off the left edge — the one column you needed to keep. Below
           * md the rows stack into cards instead; only one of the two is ever in the
           * layout, and `hidden` is display:none, so the other leaves the accessibility
           * tree entirely and nothing is announced twice.
           */}
          <div className="hidden md:block">
            <table className="w-full text-body">
              <thead className="bg-raised text-left text-label uppercase tracking-wide text-ink3">
                <tr>
                  <th scope="col" className="px-5 py-2.5">
                    <span className="sr-only">Photo</span>
                  </th>
                  <th scope="col" className="px-5 py-2.5">ID</th>
                  <th scope="col" className="px-5 py-2.5">Name</th>
                  <th scope="col" className="px-5 py-2.5">Department</th>
                  <th scope="col" className="px-5 py-2.5">Salary</th>
                  <th scope="col" className="px-5 py-2.5">
                    <span className="sr-only">Record</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((employee) => (
                  /*
                   * Removed rows are dimmed rather than styled apart. They are still the
                   * same record with the same columns, and a person scanning for one
                   * should not have to re-learn the table halfway down it.
                   */
                  <tr key={employee.id} className={employee.status === 'deleted' ? 'opacity-60' : undefined}>
                    <td className="py-3 pl-5 pr-0">
                      <Avatar src={employee.photoUrl} name={employee.name} />
                    </td>
                    <td className="px-5 py-3 font-mono text-label text-ink3">
                      {employee.employeeCode ?? '—'}
                    </td>
                    <td className="px-5 py-3">
                      <span className="font-medium text-ink">{employee.name}</span>
                      <span className="block text-label text-ink3">{employee.email}</span>
                      <StatusBadge status={employee.status} />
                      {/* Only ever a problem for somebody who is supposed to be punching. */}
                      {!employee.faceEnrolled && employee.status === 'approved' && (
                        <span className="mt-0.5 block text-label font-medium text-warn">
                          No photo — cannot check in
                        </span>
                      )}
                      {isLocked(employee) && (
                        <span className="mt-0.5 block text-label font-medium text-warn">
                          Locked — open View to unlock
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3 text-ink3">{employee.department ?? '—'}</td>
                    <td className="px-5 py-3">
                      {employee.monthlySalary === null ? (
                        // NULL means not configured — a Set button, never a zero.
                        <button
                          type="button"
                          onClick={() => setSalaryFor(employee)}
                          className="btn btn-secondary btn-sm"
                        >
                          Set
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setSalaryFor(employee)}
                          className="text-ink underline underline-offset-2"
                        >
                          {formatMoney(employee.monthlySalary)}
                        </button>
                      )}
                    </td>
                    <td className="px-5 py-3 text-right">
                      {/* A removed person has no card: nothing to wear, nothing to print. */}
                      {employee.status !== 'deleted' && (
                        <button
                          type="button"
                          onClick={() => setCardFor(employee)}
                          className="btn btn-ghost btn-sm"
                        >
                          Card
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setViewing(employee)}
                        className="btn btn-ghost btn-sm"
                      >
                        View
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* ── Phones: the same rows, stacked ── */}
          <ul className="divide-y divide-line md:hidden">
            {shown.map((employee) => (
              <li
                key={employee.id}
                className={`p-4${employee.status === 'deleted' ? ' opacity-60' : ''}`}
              >
                <div className="flex items-start gap-3">
                  <Avatar src={employee.photoUrl} name={employee.name} size="md" />

                  {/* min-w-0 is what lets the long email truncate instead of pushing
                      the row wider than the screen. */}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-body font-medium text-ink">
                      {employee.name}
                    </p>
                    <p className="truncate text-label text-ink3">{employee.email}</p>
                    <p className="mt-0.5 font-mono text-label text-ink3">
                      {employee.employeeCode ?? '—'}
                      {employee.department ? ` · ${employee.department}` : ''}
                    </p>
                    <StatusBadge status={employee.status} />
                    {!employee.faceEnrolled && employee.status === 'approved' && (
                      <p className="mt-1 text-label font-medium text-warn">
                        No photo — cannot check in
                      </p>
                    )}
                    {isLocked(employee) && (
                      <p className="mt-1 text-label font-medium text-warn">
                        Locked — open View to unlock
                      </p>
                    )}
                  </div>
                </div>

                {/* The two actions sit on their own row at full tap size, rather than
                    being squeezed in beside a name that is already truncating. */}
                <div className="mt-3 flex items-center justify-between gap-2">
                  {employee.monthlySalary === null ? (
                    <button
                      type="button"
                      onClick={() => setSalaryFor(employee)}
                      className="btn btn-secondary btn-sm"
                    >
                      Set salary
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setSalaryFor(employee)}
                      className="tnum text-body text-ink underline underline-offset-2"
                    >
                      {formatMoney(employee.monthlySalary)}
                    </button>
                  )}

                  <span className="flex items-center gap-1">
                    {employee.status !== 'deleted' && (
                      <button
                        type="button"
                        onClick={() => setCardFor(employee)}
                        className="btn btn-ghost btn-sm"
                      >
                        Card
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setViewing(employee)}
                      className="btn btn-ghost btn-sm"
                    >
                      View
                    </button>
                  </span>
                </div>
              </li>
            ))}
          </ul>

          {/* Row-shaped placeholders until the roster lands — the header used to sit
              over nothing at all for the length of the first request. */}
          {!roster.data && roster.loading && (
            <ListSkeleton rows={4} className="p-4 sm:p-5" label="Loading the roster…" />
          )}

          {roster.data && shown.length === 0 && (
            <p className="px-4 py-6 text-body text-ink3 sm:px-5">
              {employees.length === 0 ? 'Nobody has joined yet.' : 'Nobody matches that.'}
            </p>
          )}
        </section>
      )}

      <EmployeeRecord
        employee={viewing}
        onClose={() => setViewing(null)}
        onChanged={() => {
          // The drawer's copy of this person is now wrong in the one field it is about,
          // so it closes rather than sitting there describing the previous state.
          setViewing(null);
          roster.reload();
        }}
        onEditSalary={(employee) => {
          // One dialog at a time: the record closes as the compensation sheet opens,
          // so Escape and the backdrop always dismiss the thing on top.
          setViewing(null);
          setSalaryFor(employee);
        }}
        onCard={(employee) => {
          setViewing(null);
          setCardFor(employee);
        }}
      />

      <EmployeeCardDialog employee={cardFor} onClose={() => setCardFor(null)} />

      {salaryFor && (
        <SalaryDialog
          employee={salaryFor}
          today={today}
          onClose={() => setSalaryFor(null)}
          onSaved={() => {
            setSalaryFor(null);
            roster.reload();
          }}
        />
      )}
    </div>
  );
}

/**
 * One employee's record, photo first.
 *
 * A DRAWER, NOT A PAGE. Everything here is already on the roster row or one field away
 * from it, and an owner opening three people in a row should not be navigating away and
 * back — the list they are scanning stays behind it.
 *
 * The photo is shown large and labelled with what it is FOR. An owner who thinks of it
 * as an avatar will not understand why a missing one stops somebody clocking in, and
 * that is the single most common support question this screen exists to prevent.
 *
 * IT IS ALSO THE ONLY PLACE ACCESS IS CHANGED. Deactivating and removing are not roster
 * buttons: a row is a thing you scan past, and a mis-tap on the row you meant to read
 * should never be able to end somebody's ability to clock in. Reaching those actions
 * means having opened the record and read the name at the top of it.
 */
function EmployeeRecord({
  employee,
  onClose,
  onEditSalary,
  onCard,
  onChanged,
}: {
  employee: Employee | null;
  onClose: () => void;
  onEditSalary: (employee: Employee) => void;
  /** Opens the person's ID card. */
  onCard: (employee: Employee) => void;
  /** The roster is stale after any of this — reload it and close. */
  onChanged: () => void;
}) {
  const removed = employee?.status === 'deleted';

  return (
    <Drawer
      open={employee !== null}
      onClose={onClose}
      title={employee ? employee.name : ''}
      footer={
        employee && (
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={onClose}>
              Close
            </Button>
            {/*
              Pay is not editable on a removed record. Compensation is append-only and
              effective-dated, so a raise entered here would silently land in a payroll
              run for somebody who no longer works here — restoring them first is the
              honest order to do it in.
            */}
            {!removed && (
              <Button variant="secondary" className="flex-1" onClick={() => onCard(employee)}>
                ID card
              </Button>
            )}
            {!removed && (
              <Button className="flex-1" onClick={() => onEditSalary(employee)}>
                Edit pay
              </Button>
            )}
          </div>
        )
      }
    >
      {employee && (
        <div className="space-y-5">
          <div className="flex items-start gap-4">
            <Avatar src={employee.photoUrl} name={employee.name} size="lg" />
            <div className="min-w-0">
              <p className="font-mono text-label uppercase tracking-[0.08em] text-brand-ink">
                {employee.employeeCode ?? 'No code'}
              </p>
              <p className="mt-1 text-body text-ink2">
                {employee.faceEnrolled
                  ? 'Attendance is matched against this photo.'
                  : 'No photo on file.'}
              </p>
              {!employee.faceEnrolled && employee.status === 'approved' && (
                <p className="mt-1 text-label text-warn">
                  They cannot check in until they take one from their own profile. Only
                  they can — a photo chosen by somebody else would defeat the check.
                </p>
              )}
            </div>
          </div>

          <dl className="space-y-2">
            <Field label="Email" value={employee.email} />
            <Field label="Phone" value={employee.phone ?? '—'} />
            <Field label="Department" value={employee.department ?? 'Unassigned'} />
            <Field label="Joined" value={employee.joiningDate ?? '—'} />
            <Field
              label="Status"
              value={STATUS_LABEL[employee.status] ?? employee.status}
            />
            {employee.deactivatedAt && employee.status !== 'deleted' && (
              <Field
                label="Deactivated"
                value={new Date(employee.deactivatedAt).toLocaleDateString()}
              />
            )}
            {employee.deletedAt && (
              <Field
                label="Removed"
                value={new Date(employee.deletedAt).toLocaleDateString()}
              />
            )}
            <Field label="Monthly salary" value={formatMoney(employee.monthlySalary)} />
            <Field
              label="Overtime"
              value={
                employee.overtimeRate === null
                  ? 'By salary'
                  : `${formatMoney(employee.overtimeRate)} / hour`
              }
            />
          </dl>

          {employee.monthlySalary === null && !removed && (
            <p className="text-label text-ink3">
              No salary is configured. That is not the same as zero — payslips stay blank
              until one is set, rather than reporting nothing earned.
            </p>
          )}

          <AccessSection employee={employee} onChanged={onChanged} />
        </div>
      )}
    </Drawer>
  );
}

/**
 * Activate, deactivate, remove, restore.
 *
 * EVERY BUTTON SAYS WHAT IT LEAVES BEHIND, in a sentence, before it is pressed. The
 * people running this are not administrators — the difference between "deactivate" and
 * "remove" is obvious only to somebody who already knows the data model, and an owner
 * guessing wrong either strands a current employee or thinks they have deleted a record
 * that is still there. So the copy is the feature, and the two irreversible-sounding
 * words are the ones spelled out most plainly.
 *
 * REMOVAL ASKS TWICE, and its confirmation names the consequence an owner cannot see
 * from here: the email is released. That is the one part of removal that cannot be
 * undone by restoring, because somebody else may take the address in between.
 */
function AccessSection({
  employee,
  onChanged,
}: {
  employee: Employee;
  onChanged: () => void;
}) {
  const alert = useAlert();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  async function change(status: 'approved' | 'inactive' | 'deleted') {
    setBusy(status);
    try {
      const result = await authedFetch<{ message: string }>(
        `/owner/employees/${employee.id}/status`,
        { method: 'PATCH', body: { status } },
      );
      setConfirmRemove(false);
      // Reported, not silent. Each of these changes something an owner cannot verify by
      // looking at the roster — whether sessions ended, whether the email came back —
      // and the server writes the sentence that says which.
      alert.show({ tone: 'success', title: 'Done', message: result.message });
      onChanged();
    } catch (err) {
      alert.showError(err);
    } finally {
      setBusy(null);
    }
  }

  async function unlock() {
    setBusy('unlock');
    try {
      const result = await authedFetch<{ message: string }>(
        `/owner/employees/${employee.id}/unlock`,
        { method: 'POST' },
      );
      alert.show({ tone: 'success', title: 'Unlocked', message: result.message });
      onChanged();
    } catch (err) {
      alert.showError(err);
    } finally {
      setBusy(null);
    }
  }

  const removed = employee.status === 'deleted';
  const inactive = employee.status === 'inactive';
  const locked = isLocked(employee);

  return (
    <section className="space-y-3 border-t border-line pt-5">
      <h3 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
        Access
      </h3>

      {/*
        FIRST, because it is the reason this drawer was opened. "It says my account is
        locked" is a phone call the owner gets with somebody waiting at the door, and the
        lock otherwise lifts only on its own — up to an hour — or through Forgot password.
        Unlocking keeps their password as it is: they just sign in again.
      */}
      {locked && employee.lockedUntil && (
        <div className="space-y-2 border border-warn/40 bg-warn-soft/10 p-3">
          <p role="status" className="tnum text-body text-ink">
            Locked until {formatDateTime(employee.lockedUntil)} — too many wrong passwords.
            Even the right one is refused until then.
          </p>
          <Button
            className="w-full"
            disabled={busy !== null}
            disabledReason="Finishing the last change."
            onClick={unlock}
          >
            {busy === 'unlock' ? 'Unlocking…' : 'Unlock now'}
          </Button>
          <p className="text-label text-ink3">
            Their password stays the same. If you think somebody else was guessing it,
            Deactivate instead and ask them to reset their password.
          </p>
        </div>
      )}

      {removed ? (
        <>
          <p className="text-body text-ink2">
            This person has been removed. Their attendance, payslips and history are all
            still here — only their sign-in is gone, and{' '}
            <span className="text-ink">{employee.email}</span> was released so it could
            be used for a new account.
          </p>
          <Button
            variant="secondary"
            className="w-full"
            disabled={busy !== null}
            onClick={() => change('approved')}
          >
            {busy ? 'Restoring…' : 'Restore to the roster'}
          </Button>
          <p className="text-label text-ink3">
            Restoring gives them their email back. If somebody else has signed up with it
            since, that will fail and say so — they can be restored once it is free, or
            sign up again with a different address.
          </p>
        </>
      ) : (
        <>
          <p className="text-body text-ink2">
            {inactive
              ? 'This account is deactivated. They cannot sign in or record attendance, and nothing of theirs has been lost.'
              : 'This account is active. They can sign in and record attendance.'}
          </p>

          <div className="flex flex-col gap-2 sm:flex-row">
            {/*
              Amber, not the neutral pill. Deactivating stops somebody's access today
              and one tap puts it back — a caution, which is neither the blue of an
              ordinary commit nor the red of the irreversible button beside it. The
              distinction only earns its keep because those two sit inches apart.

              Activating wears the same colour, and that is right: it is the same
              control, and a button that changed colour under the cursor as its label
              flipped would read as two different buttons in one place.
            */}
            <Button
              variant="warn"
              className="flex-1"
              disabled={busy !== null}
              onClick={() => change(inactive ? 'approved' : 'inactive')}
            >
              {busy === 'inactive' || busy === 'approved'
                ? 'Saving…'
                : inactive
                  ? 'Activate'
                  : 'Deactivate'}
            </Button>
            {/*
              `variant="leave"` — the design system's danger pill — rather than a ghost
              with a red text class on it.

              That was the previous shape and it rendered as a paragraph. `.btn-ghost`
              carries its label in a clipped gradient (`background-clip: text` with
              `color: transparent`), so a `text-absent` utility does not tint it, it
              REPLACES the mechanism drawing it: flat red words, no fill, no rim, no
              bloom. The one control on this panel that ends somebody's access was the
              only one that did not look pressable.
            */}
            <Button
              variant="leave"
              className="flex-1"
              disabled={busy !== null}
              disabledReason="Finishing the last change."
              onClick={() => setConfirmRemove(true)}
            >
              Remove from company
            </Button>
          </div>

          <p className="text-label text-ink3">
            <span className="text-ink">Deactivate</span> is the reversible one — use it
            for somebody on leave, on notice, or between contracts. They stop being
            counted in attendance and payroll from today, and one tap puts them back.{' '}
            <span className="text-ink">Remove</span> is for somebody who has left for
            good.
          </p>
        </>
      )}

      <ConfirmDialog
        open={confirmRemove}
        destructive
        title={`Remove ${employee.name}?`}
        /*
         * Three facts, in the order an owner needs them: what is kept (so they are not
         * afraid to do it), what is lost (so they are not surprised), and what cannot be
         * taken back (so they think about it). The email release is last because it is
         * the only one that a restore may not undo.
         */
        message={
          `Their attendance, payslips and history are all kept, and they will show up ` +
          `under "Show removed" on the roster.\n\n` +
          `They will be signed out immediately and will not be able to sign in again.\n\n` +
          `${employee.email} will be released, so that address can be used to create a ` +
          `new account. If somebody takes it, restoring this record will not be able to ` +
          `give it back.`
        }
        confirmLabel="Remove"
        busy={busy === 'deleted'}
        busyLabel="Removing…"
        onConfirm={() => change('deleted')}
        onCancel={() => setConfirmRemove(false)}
      />
    </section>
  );
}

/**
 * Every change asks for an effective-from date and INSERTS a new compensation row.
 * It never updates: the old row stays queryable, which is what the payroll engine's
 * mid-month segment splitting depends on.
 */
/** One row of the pay history, as `GET /owner/employees/:id/compensation` returns it. */
interface CompensationRow {
  id: string;
  monthlySalary: string | null;
  pfPercent: string;
  allowance: string;
  overtimeRate: string | null;
  effectiveFrom: string;
}

function SalaryDialog({
  employee,
  today,
  onClose,
  onSaved,
}: {
  employee: Employee;
  /** The company's local date — the default for "effective from". */
  today: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [salary, setSalary] = useState(employee.monthlySalary ?? '');
  const [department, setDepartment] = useState(employee.department ?? '');
  const [joiningDate, setJoiningDate] = useState(employee.joiningDate ?? '');
  /**
   * PF AND THE ALLOWANCE START EMPTY, AND ARE FILLED FROM THE RECORD IN FORCE.
   *
   * They used to start at '0'. The roster row carries the salary and the overtime
   * price but neither of these, so an owner who opened this sheet only to raise
   * somebody's salary saved a new pay record with PF 0% and no allowance — silently
   * cancelling both for everyone on 12% PF, from that date, on every payslip after it.
   * The current record is read first and the form is held until it lands; if that
   * read fails the boxes stay empty and required, so nothing can be saved over values
   * nobody has seen.
   */
  const [pfPercent, setPfPercent] = useState('');
  const [allowance, setAllowance] = useState('');
  /**
   * WHAT AN HOUR OF OVERTIME IS WORTH — 'salary' derives it, 'custom' names a price.
   *
   * Two controls rather than one box that may be empty, because an empty box reads as
   * "not set" and the default here is not "nothing": it is a real rate, worked out from
   * the salary, and the owner should see that it is one before choosing to replace it.
   */
  const [overtimeMode, setOvertimeMode] = useState<'salary' | 'custom'>(
    employee.overtimeRate === null ? 'salary' : 'custom',
  );
  const [overtimeRate, setOvertimeRate] = useState(employee.overtimeRate ?? '');
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const alert = useAlert();
  const [saving, setSaving] = useState(false);
  const formId = useId();

  const history = useApi<{ history: CompensationRow[] }>(
    `/owner/employees/${employee.id}/compensation`,
    { silent: true },
  );
  const current = useMemo(
    () => (history.data ? compensationInForce(history.data.history, today) : null),
    [history.data, today],
  );
  /*
   * The company's full-day length, for the "by salary" estimate underneath — and the
   * pay defaults, for a person with no record yet. Cached by useApi and already loaded
   * by the Rules screen in most sessions, so this is rarely a request; silent because an
   * estimate that fails to load is not an error worth a dialog over a salary form.
   */
  const rules = useApi<{
    minFullDayMinutes: number;
    defaultPfPercent?: string | number | null;
    defaultAllowance?: string | number | null;
  }>('/owner/rules', { silent: true });

  // Seeded ONCE, when the record arrives — never again, so a refetch cannot overwrite
  // what the owner has started typing. Somebody with no pay record at all (the owner's
  // own account, usually) starts from the company's defaults in Rules instead.
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || !history.data) return;
    if (current) {
      seeded.current = true;
      setPfPercent(current.pfPercent);
      setAllowance(current.allowance);
      return;
    }
    if (!rules.data) return;
    seeded.current = true;
    setPfPercent(rules.data.defaultPfPercent == null ? '0' : String(rules.data.defaultPfPercent));
    setAllowance(rules.data.defaultAllowance == null ? '0' : String(rules.data.defaultAllowance));
  }, [current, history.data, rules.data]);
  /** Nothing may be saved until the current record has been read, or has failed to. */
  const ready = history.data !== undefined || history.error !== null;
  const estimate = hourlyBySalary(salary, rules.data?.minFullDayMinutes ?? 480, today);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    /*
     * Reported through the alert dialog rather than a line inside this sheet. The
     * refusal this form actually hits is EFFECTIVE_DATE_TAKEN, and the response also
     * says which field it objected to — detail a one-line banner had no room for.
     */
    await alert.run(async () => {
      /*
       * Department goes to its own endpoint, and goes FIRST.
       *
       * It is a profile fact, not a pay record — appending a compensation row every
       * time somebody changes team would put noise into the history the payroll engine
       * reads. Sending it first means a rejected compensation date (the one refusal
       * this form actually hits) does not silently discard a department edit the owner
       * made in the same pass.
       */
      if (department.trim() !== (employee.department ?? '')) {
        await authedFetch(`/owner/employees/${employee.id}/department`, {
          method: 'PATCH',
          body: { department: department.trim() },
        });
      }

      /*
       * The joining date too, for the same reasons. A blank box is left alone rather
       * than sent: the date cannot be cleared from here (see EmployeeJoiningDateRequest),
       * and a record that never had one must not block a pay change.
       */
      if (joiningDate !== '' && joiningDate !== (employee.joiningDate ?? '')) {
        await authedFetch(`/owner/employees/${employee.id}/joining-date`, {
          method: 'PATCH',
          body: { joiningDate },
        });
      }

      await authedFetch(`/owner/employees/${employee.id}/compensation`, {
        method: 'POST',
        body: {
          monthlySalary: salary.trim() === '' ? null : Number(salary).toFixed(2),
          pfPercent,
          allowance: Number(allowance).toFixed(2),
          // Null is "by salary"; a figure replaces the derivation with a flat price.
          overtimeRate:
            overtimeMode === 'custom' && overtimeRate.trim() !== ''
              ? Number(overtimeRate).toFixed(2)
              : null,
          customFields: [],
          effectiveFrom,
        },
      });
      onSaved();
    });
    setSaving(false);
  };

  /*
   * A DRAWER, like the record sheet beside it and the Correct sheet on Attendance.
   *
   * This was a hand-rolled centred overlay: no dialog role, no focus trap, no Escape,
   * and a tap on the backdrop discarded a half-filled pay change without a word. The
   * Drawer brings all of that, scrolls on a short phone, and puts Cancel and Save in a
   * footer that is always reachable.
   */
  const saveBlocked = !ready
    ? 'Reading the current pay record first, so nothing is saved over it unseen.'
    : history.error
      ? 'The current pay record could not be read. Check PF and allowance before saving.'
      : undefined;

  return (
    <Drawer
      open
      onClose={onClose}
      title={employee.name}
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            className="flex-1"
            disabled={saving || !ready}
            disabledReason={saving ? 'Saving…' : saveBlocked}
          >
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        onSubmit={save}
        className="space-y-4"
        aria-label={`Compensation for ${employee.name}`}
      >
        {history.error && (
          <p role="alert" className="border-l-4 border-warn bg-warn-soft/18 px-4 py-3 text-label text-warn">
            The current pay record could not be read, so PF and allowance are blank. Fill
            them in from the last payslip before saving — a saved record replaces both.
          </p>
        )}

        <Labelled label="Department">
          <input
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            maxLength={100}
            placeholder="Unassigned"
            className={CONTROL}
          />
          <span className="mt-1.5 block text-label text-ink3">
            Saved on its own — it is not part of the pay record.
          </span>
        </Labelled>

        <Labelled label="Joining date">
          <input
            type="date"
            value={joiningDate}
            onChange={(e) => setJoiningDate(e.target.value)}
            className={CONTROL}
          />
          <span className="mt-1.5 block text-label text-ink3">
            Also saved on its own. Absences and paid week-offs are counted from this day.
          </span>
        </Labelled>

        <Labelled label="Monthly salary">
          <input
            type="number"
            step="0.01"
            min={0}
            inputMode="decimal"
            value={salary}
            onChange={(e) => setSalary(e.target.value)}
            className={CONTROL}
          />
        </Labelled>
        <div className="grid grid-cols-2 gap-3">
          <Labelled label="PF %">
            <input
              type="number"
              step="0.01"
              min={0}
              max={100}
              required
              inputMode="decimal"
              value={pfPercent}
              placeholder={ready ? undefined : '…'}
              onChange={(e) => setPfPercent(e.target.value)}
              className={CONTROL}
            />
          </Labelled>
          <Labelled label="Allowance">
            <input
              type="number"
              step="0.01"
              min={0}
              required
              inputMode="decimal"
              value={allowance}
              placeholder={ready ? undefined : '…'}
              onChange={(e) => setAllowance(e.target.value)}
              className={CONTROL}
            />
          </Labelled>
        </div>
        {current && (
          <p className="tnum text-label text-ink3">
            In force since {formatDate(current.effectiveFrom)}:{' '}
            {current.monthlySalary ? formatMoney(current.monthlySalary) : 'no salary'} · PF{' '}
            {current.pfPercent}% · allowance {formatMoney(current.allowance)}.
          </p>
        )}

        <div className="block text-body">
          <span className="block text-label font-medium text-ink2">Overtime price per hour</span>
          <div className="mt-1.5">
            <Segmented
              label="How overtime is priced"
              options={OVERTIME_MODE_OPTIONS}
              value={overtimeMode}
              onChange={setOvertimeMode}
            />
          </div>
          {overtimeMode === 'salary' ? (
            <span className="mt-1.5 block text-label text-ink3">
              Worked out from the salary: the daily rate spread over a full day&rsquo;s
              hours.
              {estimate !== null && (
                <>
                  {' '}
                  About <span className="tnum">{formatMoney(estimate)}</span> an hour this
                  month.
                </>
              )}
            </span>
          ) : (
            <>
              <input
                type="number"
                step="0.01"
                min={0}
                inputMode="decimal"
                value={overtimeRate}
                onChange={(e) => setOvertimeRate(e.target.value)}
                placeholder="0.00"
                aria-label="Overtime price per hour"
                className={CONTROL}
              />
              <span className="mt-1.5 block text-label text-ink3">
                Paid for every approved hour of overtime. Leave it blank to go back to
                pricing by salary.
              </span>
            </>
          )}
        </div>

        <Labelled label="Effective from">
          <input
            type="date"
            value={effectiveFrom}
            required
            onChange={(e) => setEffectiveFrom(e.target.value)}
            className={CONTROL}
          />
        </Labelled>

        <p className="text-label text-ink3">
          This adds a new record from that date. Earlier records are kept, so past
          payslips do not change.
        </p>
      </form>
    </Drawer>
  );
}

const OVERTIME_MODE_OPTIONS = [
  { value: 'salary' as const, label: 'By salary' },
  { value: 'custom' as const, label: 'Custom' },
];

/** A label over a control, in the shape every form in the product uses. */
function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-body">
      <span className="block text-label font-medium text-ink2">{label}</span>
      {children}
    </label>
  );
}

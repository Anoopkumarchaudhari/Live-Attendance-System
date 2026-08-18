'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useAlert } from '../../../components/ui/AlertDialog';
import { Avatar } from '../../../components/console/Avatar';
import { Drawer } from '../../../components/ui/Drawer';
import { Button, Field } from '../../../components/ui/primitives';
import { authedFetch, formatMoney, useApi } from '../../../lib/useApi';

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
  status: string;
  joiningDate: string | null;
  monthlySalary: string | null;
}

export default function EmployeesPage() {
  const pending = useApi<{ pending: Pending[] }>('/owner/employees/pending');
  const roster = useApi<{ employees: Employee[] }>('/owner/employees');
  const [salaryFor, setSalaryFor] = useState<Employee | null>(null);
  const [viewing, setViewing] = useState<Employee | null>(null);

  const waiting = pending.data?.pending ?? [];
  const employees = roster.data?.employees ?? [];
  // Worth counting on its own line: these people are on the roster, look approved, and
  // cannot record attendance. Nothing else on this screen would say so.
  const withoutFace = employees.filter((employee) => !employee.faceEnrolled).length;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
          Employees
        </h1>
        <p className="mt-1 text-body text-ink2">
          {roster.data ? `${employees.length} on the roster.` : '…'}
        </p>
      </div>
      {/* A failed roster load reports itself; the salary dialog carries its own error. */}
      {roster.error && (
        <p role="alert" className="border-l-4 border-leave bg-leave-soft/18 px-4 py-3 text-body text-leave">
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

      <section className="overflow-hidden rounded-card border border-line bg-surface">
        <header className="flex items-center justify-between gap-4 border-b border-line px-4 py-3 sm:px-5">
          <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
            Roster
          </h2>
          <span className="tnum font-mono text-label uppercase tracking-[0.12em] text-brand-ink">
            Sheet 01
          </span>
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
              {employees.map((employee) => (
                <tr key={employee.id}>
                  <td className="py-3 pl-5 pr-0">
                    <Avatar src={employee.photoUrl} name={employee.name} />
                  </td>
                  <td className="px-5 py-3 font-mono text-label text-ink3">
                    {employee.employeeCode ?? '—'}
                  </td>
                  <td className="px-5 py-3">
                    <span className="font-medium text-ink">{employee.name}</span>
                    <span className="block text-label text-ink3">{employee.email}</span>
                    {!employee.faceEnrolled && (
                      <span className="mt-0.5 block text-label font-medium text-warn">
                        No photo — cannot check in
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
          {employees.map((employee) => (
            <li key={employee.id} className="p-4">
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
                  {!employee.faceEnrolled && (
                    <p className="mt-1 text-label font-medium text-warn">
                      No photo — cannot check in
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

                <button
                  type="button"
                  onClick={() => setViewing(employee)}
                  className="btn btn-ghost btn-sm"
                >
                  View
                </button>
              </div>
            </li>
          ))}
        </ul>

        {roster.data && employees.length === 0 && (
          <p className="px-4 py-6 text-body text-ink3 sm:px-5">Nobody has joined yet.</p>
        )}
      </section>

      <EmployeeRecord
        employee={viewing}
        onClose={() => setViewing(null)}
        onEditSalary={(employee) => {
          // One dialog at a time: the record closes as the compensation sheet opens,
          // so Escape and the backdrop always dismiss the thing on top.
          setViewing(null);
          setSalaryFor(employee);
        }}
      />

      {salaryFor && (
        <SalaryDialog
          employee={salaryFor}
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
 */
function EmployeeRecord({
  employee,
  onClose,
  onEditSalary,
}: {
  employee: Employee | null;
  onClose: () => void;
  onEditSalary: (employee: Employee) => void;
}) {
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
            <Button className="flex-1" onClick={() => onEditSalary(employee)}>
              Edit pay
            </Button>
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
              {!employee.faceEnrolled && (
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
            <Field label="Status" value={employee.status} />
            <Field label="Monthly salary" value={formatMoney(employee.monthlySalary)} />
          </dl>

          {employee.monthlySalary === null && (
            <p className="text-label text-ink3">
              No salary is configured. That is not the same as zero — payslips stay blank
              until one is set, rather than reporting nothing earned.
            </p>
          )}
        </div>
      )}
    </Drawer>
  );
}

/**
 * Every change asks for an effective-from date and INSERTS a new compensation row.
 * It never updates: the old row stays queryable, which is what the payroll engine's
 * mid-month segment splitting depends on.
 */
function SalaryDialog({
  employee,
  onClose,
  onSaved,
}: {
  employee: Employee;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [salary, setSalary] = useState(employee.monthlySalary ?? '');
  const [department, setDepartment] = useState(employee.department ?? '');
  const [pfPercent, setPfPercent] = useState('0');
  const [allowance, setAllowance] = useState('0');
  const [effectiveFrom, setEffectiveFrom] = useState(new Date().toISOString().slice(0, 10));
  const alert = useAlert();
  const [saving, setSaving] = useState(false);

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

      await authedFetch(`/owner/employees/${employee.id}/compensation`, {
        method: 'POST',
        body: {
          monthlySalary: salary.trim() === '' ? null : Number(salary).toFixed(2),
          pfPercent,
          allowance: Number(allowance).toFixed(2),
          customFields: [],
          effectiveFrom,
        },
      });
      onSaved();
    });
    setSaving(false);
  };

  /*
   * THE BACKDROP SCROLLS, and on a phone that is not a nicety.
   *
   * Five fields, a paragraph and two buttons is comfortably taller than a short handset
   * in landscape. Centred in a non-scrolling overlay, the form simply overflowed past
   * both edges and the Save button could not be reached or scrolled to — the dialog
   * looked complete and could not be completed.
   *
   * `items-start sm:items-center` keeps it pinned to the top on a phone: a tall form
   * that is vertically centred starts with its heading already above the viewport.
   */
  return (
    <div
      className="fixed inset-0 z-30 flex items-start justify-center overflow-y-auto bg-ink/40 p-4 sm:items-center"
      onClick={onClose}
    >
      <form
        onSubmit={save}
        onClick={(event) => event.stopPropagation()}
        className="my-auto w-full max-w-sm space-y-4 rounded-card border border-line bg-surface p-5 sm:p-6"
        aria-label={`Compensation for ${employee.name}`}
      >
        <h3 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
          {employee.name}
        </h3>

        <Labelled label="Department">
          <input
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            maxLength={100}
            placeholder="Unassigned"
            className="w-full border border-line bg-surface px-3 py-2 text-body"
          />
          <span className="mt-1 block text-label text-ink3">
            Saved on its own — it is not part of the pay record.
          </span>
        </Labelled>

        <Labelled label="Monthly salary">
          <input
            type="number"
            step="0.01"
            value={salary}
            onChange={(e) => setSalary(e.target.value)}
            className="w-full border border-line bg-surface px-3 py-2 text-body"
          />
        </Labelled>
        <Labelled label="PF %">
          <input
            type="number"
            step="0.01"
            value={pfPercent}
            onChange={(e) => setPfPercent(e.target.value)}
            className="w-full border border-line bg-surface px-3 py-2 text-body"
          />
        </Labelled>
        <Labelled label="Allowance">
          <input
            type="number"
            step="0.01"
            value={allowance}
            onChange={(e) => setAllowance(e.target.value)}
            className="w-full border border-line bg-surface px-3 py-2 text-body"
          />
        </Labelled>
        <Labelled label="Effective from">
          <input
            type="date"
            value={effectiveFrom}
            onChange={(e) => setEffectiveFrom(e.target.value)}
            className="w-full border border-line bg-surface px-3 py-2 text-body"
          />
        </Labelled>

        <p className="text-label text-ink3">
          This adds a new record from that date. Earlier records are kept, so past
          payslips do not change.
        </p>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="btn btn-secondary flex-1"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="btn btn-primary flex-1"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}

function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-body">
      <span className="mb-1 block font-medium text-ink2">{label}</span>
      {children}
    </label>
  );
}

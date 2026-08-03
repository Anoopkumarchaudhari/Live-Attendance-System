'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useAlert } from '../../../components/ui/AlertDialog';
import { authedFetch, formatMoney, useApi } from '../../../lib/useApi';

/**
 * §8.4 — the roster and compensation.
 *
 * Approving staff moved to Requests, which holds every decision an owner owes
 * somebody. What is left here is a pointer, so a waiting queue is still impossible to
 * miss from the page an owner opens to look at their people.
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
  department: string | null;
  status: string;
  joiningDate: string | null;
  monthlySalary: string | null;
}

export default function EmployeesPage() {
  const pending = useApi<{ pending: Pending[] }>('/owner/employees/pending');
  const roster = useApi<{ employees: Employee[] }>('/owner/employees');
  const [salaryFor, setSalaryFor] = useState<Employee | null>(null);

  const waiting = pending.data?.pending ?? [];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-ink">
          Employees
        </h1>
        <p className="mt-1 text-body text-ink2">
          {roster.data ? `${roster.data.employees.length} on the roster.` : '…'}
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
          className="flex flex-wrap items-center justify-between gap-3 border border-absent/40 bg-absent-soft/18 p-5 transition-colors duration-micro hover:bg-absent-soft/25"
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

      <section className="border border-line bg-surface">
        <header className="flex items-center justify-between gap-4 border-b border-line px-5 py-3">
          <h2 className="font-display text-body font-semibold uppercase tracking-wide text-ink">
            Roster
          </h2>
          <span className="tnum font-mono text-label uppercase tracking-[0.12em] text-brand-ink">
            Sheet 01
          </span>
        </header>

        {/* The table scrolls inside its own container so the page body never does. */}
        <div className="overflow-x-auto">
          <table className="w-full text-body">
            <thead className="bg-raised text-left text-label uppercase tracking-wide text-ink3">
              <tr>
                <th scope="col" className="px-5 py-2.5">ID</th>
                <th scope="col" className="px-5 py-2.5">Name</th>
                <th scope="col" className="px-5 py-2.5">Department</th>
                <th scope="col" className="px-5 py-2.5">Salary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {(roster.data?.employees ?? []).map((employee) => (
                <tr key={employee.id}>
                  <td className="px-5 py-3 font-mono text-label text-ink3">
                    {employee.employeeCode ?? '—'}
                  </td>
                  <td className="px-5 py-3">
                    <span className="font-medium text-ink">{employee.name}</span>
                    <span className="block text-label text-ink3">{employee.email}</span>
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
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {roster.data?.employees.length === 0 && (
          <p className="px-5 py-6 text-body text-ink3">Nobody has joined yet.</p>
        )}
      </section>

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

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-ink/40 p-4" onClick={onClose}>
      <form
        onSubmit={save}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-sm space-y-4 border border-line bg-surface p-6"
        aria-label={`Compensation for ${employee.name}`}
      >
        <h3 className="font-display text-body font-semibold uppercase tracking-wide text-ink">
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

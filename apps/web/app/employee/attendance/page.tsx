'use client';

import { formatTime, useApi } from '../../../lib/useApi';

/**
 * §9 Attendance — today plus five days. READ-ONLY.
 *
 * An employee cannot correct their own record; only the owner can, only on the day
 * itself, and every correction appears here with its reason. That visibility is what
 * makes an owner edit accountable rather than silent.
 */

interface Payload {
  today: string;
  timezone: string;
  period: { from: string; to: string };
  rows: {
    id: string;
    workDate: string;
    firstIn: string | null;
    lastOut: string | null;
    workedMinutes: number;
    dayStatus: string;
    isLate: boolean;
    lateByMinutes: number;
    edited: { by: string | null; at: string; reason: string | null } | null;
  }[];
}

/** A letter alongside every colour, per §4. */
const LETTER: Record<string, string> = {
  present: 'P',
  half_day: 'H',
  absent: 'A',
  leave: 'L',
  weekend: 'W',
  holiday: 'F',
};

const STYLE: Record<string, string> = {
  present: 'bg-present-soft/10 text-present',
  half_day: 'bg-half-soft/20 text-half',
  absent: 'bg-absent-soft/10 text-absent',
  leave: 'bg-leave-soft/10 text-leave',
  weekend: 'bg-weekoff/20 text-ink3',
  holiday: 'bg-holiday/10 text-holiday',
};

export default function EmployeeAttendancePage() {
  const { data, error, loading } = useApi<Payload>('/me/attendance');

  if (loading && !data) return <p className="text-body text-ink3">Loading…</p>;
  if (error) return <p className="text-body text-leave">{error}</p>;
  if (!data) return null;

  return (
    <div className="space-y-4">
      <header>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-ink">Attendance</h1>
        <p className="mt-1 text-body text-ink3">
          {data.period.from} to {data.period.to}. This is your own record only.
        </p>
      </header>

      <div className="overflow-hidden border border-line bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full text-body">
            <thead className="bg-raised text-left text-label uppercase tracking-wide text-ink3">
              <tr>
                <th scope="col" className="px-4 py-2.5">Date</th>
                <th scope="col" className="px-4 py-2.5">In</th>
                <th scope="col" className="px-4 py-2.5">Out</th>
                <th scope="col" className="px-4 py-2.5">Day</th>
                <th scope="col" className="px-4 py-2.5">Hrs</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {data.rows.map((row) => (
                <tr key={row.id} className={row.edited ? 'bg-absent-soft/18/40' : undefined}>
                  <td className="px-4 py-3 text-ink2">
                    {row.workDate}
                    {row.edited && (
                      <span className="block text-label text-ink3">
                        Corrected by {row.edited.by ?? 'your employer'}
                        {row.edited.reason ? ` — ${row.edited.reason}` : ''}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {formatTime(row.firstIn, data.timezone)}
                    {row.isLate && (
                      <span className="ml-1 text-label text-absent">
                        +{row.lateByMinutes}m
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">{formatTime(row.lastOut, data.timezone)}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex items-center gap-1 rounded-pill px-2 py-0.5 text-label font-medium ${
                        STYLE[row.dayStatus] ?? 'bg-raised text-ink2'
                      }`}
                    >
                      <span aria-hidden="true">{LETTER[row.dayStatus] ?? '?'}</span>
                      {row.dayStatus.replace('_', ' ')}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-ink3">
                    {(row.workedMinutes / 60).toFixed(1)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.rows.length === 0 && (
          <p className="px-4 py-6 text-body text-ink3">Nothing recorded in this range.</p>
        )}
      </div>
    </div>
  );
}

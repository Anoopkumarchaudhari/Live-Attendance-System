'use client';

import { formatTime, useApi } from '../../../lib/useApi';
import { formatDate, weekdayName } from '../../../lib/dates';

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
          {formatDate(data.period.from)} to {formatDate(data.period.to)}. This is your own
          record only.
        </p>
      </header>

      <div className="overflow-hidden border border-line bg-surface">
        {/*
         * TWO RENDERINGS OF ONE LIST — the table from md up, stacked cards below it.
         *
         * This is the screen an employee opens on their own phone, and it was a
         * five-column table that scrolled sideways: checking your hours meant dragging
         * right and losing the date off the left edge, which is the column you were
         * reading against. Only one rendering is ever in the layout, so nothing is
         * announced twice.
         */}
        <div className="hidden md:block">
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
                  <td className="tnum px-4 py-3 text-ink2">
                    {formatDate(row.workDate)}
                    {/* The weekday, under the date. This list runs across a week, and
                        "was that the Saturday?" is the first question asked of any row
                        on it. */}
                    <span className="block text-label text-ink3">
                      {weekdayName(row.workDate)}
                    </span>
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

        {/* ── Phones: the same rows, stacked ── */}
        <ul className="divide-y divide-line md:hidden">
          {data.rows.map((row) => (
            <li key={row.id} className="p-4">
              <div className="flex items-start justify-between gap-3">
                <p className="tnum text-body font-medium text-ink">
                  {formatDate(row.workDate)}
                  <span className="ml-2 text-label font-normal text-ink3">
                    {weekdayName(row.workDate)}
                  </span>
                </p>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded-pill px-2 py-0.5 text-label font-medium ${
                    STYLE[row.dayStatus] ?? 'bg-raised text-ink2'
                  }`}
                >
                  <span aria-hidden="true">{LETTER[row.dayStatus] ?? '?'}</span>
                  {row.dayStatus.replace('_', ' ')}
                </span>
              </div>

              <dl className="mt-3 grid grid-cols-3 gap-2">
                <div>
                  <dt className="text-label uppercase tracking-[0.04em] text-ink3">In</dt>
                  <dd className="tnum text-body text-ink">
                    {formatTime(row.firstIn, data.timezone)}
                    {row.isLate && (
                      <span className="ml-1 text-label text-absent">
                        +{row.lateByMinutes}m
                      </span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-label uppercase tracking-[0.04em] text-ink3">Out</dt>
                  <dd className="tnum text-body text-ink">
                    {formatTime(row.lastOut, data.timezone)}
                  </dd>
                </div>
                <div>
                  <dt className="text-label uppercase tracking-[0.04em] text-ink3">
                    Hours
                  </dt>
                  <dd className="tnum text-body text-ink">
                    {(row.workedMinutes / 60).toFixed(1)}
                  </dd>
                </div>
              </dl>

              {/* A correction is never hidden from the person it was made about, at
                  any screen size — that visibility is what makes an owner's edit
                  accountable rather than silent. */}
              {row.edited && (
                <p className="mt-2 text-label text-ink3">
                  Corrected by {row.edited.by ?? 'your employer'}
                  {row.edited.reason ? ` — ${row.edited.reason}` : ''}
                </p>
              )}
            </li>
          ))}
        </ul>

        {data.rows.length === 0 && (
          <p className="px-4 py-6 text-body text-ink3">Nothing recorded in this range.</p>
        )}
      </div>
    </div>
  );
}

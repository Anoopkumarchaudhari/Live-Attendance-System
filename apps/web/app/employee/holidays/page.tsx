'use client';

import { useMemo, useState } from 'react';
import type { HolidayType } from '@liveattendance/shared';
import { useApi } from '../../../lib/useApi';
import { formatDate, weekdayName } from '../../../lib/dates';

/**
 * §9 Holidays — the days the office is shut, for the people it shuts on.
 *
 * READ-ONLY, like every other screen in this console. The owner sets these; an employee
 * needs to know them, and needs to know them far enough ahead to plan around — which is
 * the half the two-day banner in the chrome cannot do.
 *
 * A LIST, NOT THE OWNER'S CALENDAR GRID. The owner is doing a different job: they enter
 * a year by looking at where the dates fall, which is what twelve month-grids are for.
 * The question here is "when is my next day off, and what is it", and that is a list —
 * one this reads down on a phone without a single tap.
 *
 * WHAT THESE DAYS DO, since the answer matters to the reader's pay: nobody is marked
 * absent on one, and a paid holiday counts as a paid non-working day in salary. An
 * unpaid one is a shutdown rather than a festival and is labelled as such, because that
 * is not a thing to discover on a payslip.
 */

interface Holiday {
  id: string;
  date: string;
  name: string;
  holidayType: HolidayType;
  isPaid: boolean;
}

interface Payload {
  year: string;
  /** The company's local today, so "upcoming" is not decided by this device's clock. */
  today: string;
  holidays: Holiday[];
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const TYPE_LABEL: Record<HolidayType, string> = {
  national: 'National',
  regional: 'Regional',
  company: 'Company',
};

export default function EmployeeHolidaysPage() {
  /*
   * Seeded from the BROWSER's year and then corrected by the response, which carries the
   * company's own. A year is a coarse enough unit that the two disagree for a few hours
   * each New Year — but on those hours it would open on a year the company has not
   * started, and the first list somebody sees would be empty.
   */
  const [year, setYear] = useState<number | null>(null);
  const { data, error, loading } = useApi<Payload>(
    year === null ? '/me/holidays' : `/me/holidays?year=${year}`,
  );

  const shownYear = year ?? Number(data?.year ?? new Date().getFullYear());

  /** Grouped by month, in date order — the shape a wall calendar already has. */
  const months = useMemo(() => {
    const groups = new Map<number, Holiday[]>();
    for (const holiday of data?.holidays ?? []) {
      const month = Number(holiday.date.slice(5, 7)) - 1;
      const list = groups.get(month);
      if (list) list.push(holiday);
      else groups.set(month, [holiday]);
    }
    return [...groups.entries()].sort((a, b) => a[0] - b[0]);
  }, [data]);

  /**
   * The next one that has not happened yet, marked in the list.
   *
   * Against the SERVER's today, never `new Date()` — the company's day is the one that
   * decides whether the office is shut, and a phone in another zone would put the mark
   * on the wrong row for several hours either side of midnight.
   */
  const next = useMemo(
    () => (data?.holidays ?? []).find((holiday) => holiday.date >= (data?.today ?? '')),
    [data],
  );

  const years = Array.from({ length: 5 }, (_, i) => shownYear - 2 + i);

  if (loading && !data) return <p className="text-body text-ink3">Loading…</p>;
  if (error)
    return (
      <p role="alert" className="text-body text-leave">
        {error}
      </p>
    );

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
          Holidays
        </h1>
        <p className="mt-1 max-w-2xl text-body text-ink2">
          The days the office is shut. You are not marked absent on these, and a paid
          holiday counts as a paid day in your salary. Your employer sets them.
        </p>
      </header>

      <div className="flex flex-wrap items-end gap-4">
        <label className="min-w-[8rem]">
          <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
            Year
          </span>
          <select
            value={shownYear}
            onChange={(event) => setYear(Number(event.target.value))}
            className="mt-1 block h-11 w-full border border-line bg-surface px-3 text-body text-ink"
          >
            {years.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>

        <p className="pb-2 text-body text-ink3">
          <span className="tnum font-medium text-ink">{data?.holidays.length ?? 0}</span>{' '}
          {data?.holidays.length === 1 ? 'holiday' : 'holidays'} in {shownYear}
        </p>
      </div>

      {months.length === 0 ? (
        /*
         * "None set" and "none exist" are the same fact from here — an employee cannot
         * add one — so this says who to ask rather than leaving an empty page that reads
         * as something failing to load.
         */
        <p className="rounded-card border border-line bg-surface px-4 py-6 text-body text-ink3">
          No holidays are set for {shownYear} yet. Your employer adds them; ask them if
          you are expecting one.
        </p>
      ) : (
        <div className="space-y-5">
          {months.map(([month, list]) => (
            <section key={month} className="overflow-hidden rounded-card border border-line bg-surface">
              <h2 className="border-b border-line px-4 py-2 font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
                {MONTHS[month]}
              </h2>
              <ul className="divide-y divide-line">
                {list.map((holiday) => {
                  const past = holiday.date < (data?.today ?? '');
                  return (
                    <li
                      key={holiday.id}
                      className={`flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3 ${
                        // Dimmed rather than hidden: a year that quietly dropped its
                        // first six months would look like holidays had been removed.
                        past ? 'opacity-55' : ''
                      }`}
                    >
                      <span className="tnum text-body font-medium text-present">
                        {formatDate(holiday.date)}
                      </span>
                      <span className="text-label text-ink3">
                        {weekdayName(holiday.date)}
                      </span>
                      {/* Gold, the same as the banner in the chrome — somebody who read
                          "Diwali" across the top of the console yesterday should find
                          the same word in the same colour here. */}
                      <span className="font-display text-body font-bold text-gold">
                        {holiday.name}
                      </span>
                      <span className="ml-auto flex items-center gap-2 text-label text-ink3">
                        {holiday.id === next?.id && (
                          <span className="rounded-pill bg-brand-wash px-2 py-0.5 font-medium text-brand-ink">
                            Next
                          </span>
                        )}
                        {TYPE_LABEL[holiday.holidayType]}
                        {!holiday.isPaid && (
                          <span className="text-warn">· unpaid</span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

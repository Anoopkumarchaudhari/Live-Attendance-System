'use client';

import { useCallback, useMemo, useState } from 'react';
import type { HolidayType } from '@liveattendance/shared';
import { Drawer } from '../../../components/ui/Drawer';
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog';
import { Button, ErrorNote, ListSkeleton } from '../../../components/ui/primitives';
import { CONTROL, CONTROL_BARE } from '../../../components/ui/Form';
import { useAlert } from '../../../components/ui/AlertDialog';
import { authedFetch, useApi } from '../../../lib/useApi';
import { formatDate, WEEKDAY_NAMES, weekdayOf } from '../../../lib/dates';

/**
 * The holiday calendar — the days the office is shut.
 *
 * WHY A CALENDAR AND NOT A LIST. A year's holidays are chosen by looking at where they
 * fall: which ones land on the week off and cost nothing, which cluster into a long
 * weekend, whether Diwali is on the Tuesday. A list of twelve dates answers none of
 * that, and it is the shape every office already has pinned to a wall.
 *
 * WHAT THESE DAYS ACTUALLY DO, which is more than label a cell. `deriveDayStatus` reads
 * holidays before every other rule; the markAbsent job checks for one before writing a
 * single absence; the payroll engine counts them as paid non-working days. Migration
 * 0008 exists because they were briefly unreadable, and the symptom was the whole
 * company marked absent on a festival and docked a day's pay.
 */

interface Holiday {
  id: string;
  date: string;
  name: string;
  holidayType: HolidayType;
  isPaid: boolean;
  /** Attendance rows already recorded on that date. Drives the warning below. */
  recordedDays: number;
}

interface Payload {
  year: string;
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

/** 'YYYY-MM-DD' for a UTC day number — calendar arithmetic, never an instant. */
function dayKey(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

export default function HolidaysPage() {
  const [year, setYear] = useState(() => new Date().getFullYear());
  const { data, error, loading, reload } = useApi<Payload>(
    `/owner/holidays?year=${year}`,
  );

  /** The date whose drawer is open. Null when nothing is being edited. */
  const [editing, setEditing] = useState<string | null>(null);

  const byDate = useMemo(() => {
    const map = new Map<string, Holiday>();
    for (const holiday of data?.holidays ?? []) map.set(holiday.date, holiday);
    return map;
  }, [data]);

  // Two years back as well as three ahead: last year's list is what an owner checks a
  // disputed absence against.
  const years = Array.from({ length: 6 }, (_, i) => new Date().getFullYear() - 2 + i);

  /*
   * THE PREVIOUS YEAR IS NOT SHOWN UNDER THE NEW HEADING. `useApi` keeps the last answer
   * while the next loads, so switching to 2027 printed "6 holidays in 2027" over 2026's
   * cells for the length of the request. A year that is not the one asked for is treated
   * as not loaded.
   */
  const current = data && Number(data.year) === year ? data : null;

  if (!current && !error) {
    return <ListSkeleton rows={4} rowClassName="h-40" label={`Loading ${year}…`} />;
  }
  if (error && !current) {
    return <ErrorNote message={error} onRetry={reload} retrying={loading} />;
  }
  if (!current) return null;

  return (
    <div className="space-y-6">
      {error && <ErrorNote message={error} onRetry={reload} retrying={loading} />}
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-[8rem]">
          <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
            Year
          </span>
          <select
            value={year}
            onChange={(event) => setYear(Number(event.target.value))}
            className={`${CONTROL} block`}
          >
            {years.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>

        <p className="text-body text-ink3">
          <span className="tnum font-medium text-ink">{current.holidays.length}</span>{' '}
          {current.holidays.length === 1 ? 'holiday' : 'holidays'} in {year}
          {/* The one instruction this screen needs, where a tooltip used to be the only
              copy of it — and a tooltip never shows on a phone. */}
          <span className="block text-label text-ink3 sm:inline sm:before:content-['_·_']">
            Press any date to add or change a holiday.
          </span>
        </p>
      </div>

      {/*
        Twelve months on one page rather than a month picker. A year is the unit these
        are planned in — an owner entering next year's list works down it once — and
        paging between months would make "have I done August yet" a thing to remember.
      */}
      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
        {MONTHS.map((label, month) => (
          <MonthGrid
            key={label}
            label={label}
            year={year}
            month={month}
            byDate={byDate}
            onPick={setEditing}
          />
        ))}
      </div>

      <HolidayDrawer
        // Keyed on the date so the form reseeds when a different day is opened — the
        // same reason the attendance correction drawer is keyed.
        key={editing ?? 'none'}
        date={editing}
        existing={editing ? (byDate.get(editing) ?? null) : null}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          reload();
        }}
      />
    </div>
  );
}

function MonthGrid({
  label,
  year,
  month,
  byDate,
  onPick,
}: {
  label: string;
  year: number;
  month: number;
  byDate: Map<string, Holiday>;
  onPick: (date: string) => void;
}) {
  const total = daysInMonth(year, month);
  // Sunday-first, matching the wall calendar every Indian office already reads.
  const leading = weekdayOf(dayKey(year, month, 1));

  return (
    <section className="rounded-card border border-line bg-surface p-3">
      <h2 className="px-1 pb-2 font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
        {label}
      </h2>

      <div className="grid grid-cols-7 gap-0.5 text-center">
        {WEEKDAY_NAMES.map((day) => (
          <span key={day} className="pb-1 text-label text-ink3">
            {day.slice(0, 1)}
          </span>
        ))}

        {Array.from({ length: leading }, (_, i) => (
          <span key={`pad-${i}`} />
        ))}

        {Array.from({ length: total }, (_, i) => {
          const date = dayKey(year, month, i + 1);
          const holiday = byDate.get(date);

          return (
            <button
              key={date}
              type="button"
              onClick={() => onPick(date)}
              /*
               * The name is in the `title` AND in the cell below the grid — a tooltip
               * alone would put the only copy of the holiday's name behind a mouse, and
               * these calendars are read on phones.
               */
              title={holiday ? `${holiday.name} — press to edit` : 'Press to add a holiday'}
              aria-label={
                holiday
                  ? `${formatDate(date)}: ${holiday.name}. Press to edit.`
                  : `${formatDate(date)}: no holiday. Press to add one.`
              }
              className={`tnum flex aspect-square items-center justify-center text-body transition-colors duration-micro ${
                holiday
                  ? 'bg-holiday/18 font-semibold text-holiday'
                  : 'text-ink2 hover:bg-raised'
              }`}
            >
              {i + 1}
            </button>
          );
        })}
      </div>

      {/*
        The month's holidays written out under its grid. §4.3: the tint is reinforcement,
        and the name is the actual information — a coloured square tells nobody whether
        the 15th is Independence Day or the annual stocktake.
      */}
      {[...byDate.values()]
        .filter((h) => h.date.slice(0, 7) === `${year}-${String(month + 1).padStart(2, '0')}`)
        .map((holiday) => (
          <button
            key={holiday.id}
            type="button"
            onClick={() => onPick(holiday.date)}
            className="mt-2 block w-full text-left text-label text-ink3 hover:text-ink"
          >
            <span className="tnum font-medium text-holiday">
              {holiday.date.slice(8)}
            </span>{' '}
            {holiday.name}
            {!holiday.isPaid && <span className="text-warn"> · unpaid</span>}
          </button>
        ))}
    </section>
  );
}

function HolidayDrawer({
  date,
  existing,
  onClose,
  onSaved,
}: {
  date: string | null;
  existing: Holiday | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(existing?.name ?? '');
  const [holidayType, setHolidayType] = useState<HolidayType>(
    existing?.holidayType ?? 'company',
  );
  const [isPaid, setIsPaid] = useState(existing?.isPaid ?? true);
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const save = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (!date) return;
      setSaving(true);
      await alert.run(async () => {
        await authedFetch(`/owner/holidays/${date}`, {
          method: 'PUT',
          body: { name, holidayType, isPaid },
        });
        onSaved();
      });
      setSaving(false);
    },
    [date, name, holidayType, isPaid, alert, onSaved],
  );

  /**
   * Deleting a holiday asks first, because of what it does to days that already exist.
   *
   * It is not a row disappearing from a list. Every attendance day derived against that
   * holiday goes back to being a working day — an absence where there was none, on a date
   * in the past, for everybody at once. One mis-tap on a small row in a list is the whole
   * distance between "a company holiday" and "a company-wide absence".
   */
  const [confirmRemove, setConfirmRemove] = useState(false);

  const remove = useCallback(async () => {
    if (!date) return;
    setConfirmRemove(false);
    setSaving(true);
    await alert.run(async () => {
      await authedFetch(`/owner/holidays/${date}`, { method: 'DELETE' });
      onSaved();
    });
    setSaving(false);
  }, [date, alert, onSaved]);

  const field = CONTROL_BARE;

  return (
    <Drawer
      open={date !== null}
      onClose={onClose}
      title={date ? formatDate(date) : ''}
      footer={
        <div className="flex gap-2">
          {existing && (
            <Button
              variant="leave"
              onClick={() => setConfirmRemove(true)}
              disabled={saving}
              disabledReason="Saving."
            >
              Remove
            </Button>
          )}
          <Button variant="secondary" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="holiday-form"
            className="flex-1"
            disabled={saving || name.trim().length < 2}
          >
            {saving ? 'Saving…' : existing ? 'Save' : 'Add holiday'}
          </Button>
        </div>
      }
    >
      {date && (
        <form id="holiday-form" onSubmit={save} className="space-y-4">
          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">Name</span>
            <input
              required
              minLength={2}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Independence Day"
              className={field}
            />
            <span className="mt-1 block text-label text-ink3">
              Staff see this on their own calendar.
            </span>
          </label>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">Type</span>
            <select
              value={holidayType}
              onChange={(event) => setHolidayType(event.target.value as HolidayType)}
              className={field}
            >
              {(Object.keys(TYPE_LABEL) as HolidayType[]).map((option) => (
                <option key={option} value={option}>
                  {TYPE_LABEL[option]}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-label text-ink3">
              Every type behaves the same. It is for your own records — telling a
              statutory day from one you chose.
            </span>
          </label>

          <label className="flex items-start gap-2 text-body">
            <input
              type="checkbox"
              className="mt-1"
              checked={isPaid}
              onChange={(event) => setIsPaid(event.target.checked)}
            />
            <span>
              Paid
              <span className="block text-label text-ink3">
                On by default. Unpaid means the office is shut and the day is not
                earned — a shutdown rather than a festival.
              </span>
            </span>
          </label>

          {/*
            THE CONSEQUENCE, WHERE THE DECISION IS MADE.
            Adding a holiday is prospective for attendance and retrospective for pay, and
            an owner correcting a festival they forgot has no way to guess that. Shown
            only when there is something already recorded on the day, because otherwise
            there is nothing to warn about.
          */}
          {existing && existing.recordedDays > 0 && (
            <p role="status" className="text-label text-warn">
              {existing.recordedDays} attendance{' '}
              {existing.recordedDays === 1 ? 'record' : 'records'} already exist on this
              day. They keep the status they were given — a holiday added afterwards does
              not re-mark anybody — but salary counts the day as a paid non-working day
              from now on.
            </p>
          )}
        </form>
      )}

      <ConfirmDialog
        open={confirmRemove}
        destructive
        title={`Remove ${name || 'this holiday'}?`}
        message={
          `${date ? formatDate(date) : 'That day'} becomes an ordinary working day again.\n\n` +
          `Anyone with no attendance recorded on it will read as absent rather than on ` +
          `holiday, including on days that have already passed and on payslips already ` +
          `worked out from them.`
        }
        confirmLabel="Remove"
        busy={saving}
        busyLabel="Removing…"
        onConfirm={() => void remove()}
        onCancel={() => setConfirmRemove(false)}
      />
    </Drawer>
  );
}

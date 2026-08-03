'use client';

import { useState } from 'react';
import { WEEKDAY_LABELS } from '@liveattendance/shared';
import { useAlert } from '../../../components/ui/AlertDialog';
import { authedFetch, formatMoney, useApi } from '../../../lib/useApi';
import { Card } from '../../../components/ui/primitives';
import { Segmented } from '../../../components/ui/Segmented';
import {
  GeofencePicker,
  type GeofenceValue,
} from '../../../components/console/GeofencePicker';

/**
 * §8.7 — the rules screen.
 *
 * Saving diffs against the current row, writes an audit entry with before/after, and
 * invalidates the rules cache. PROSPECTIVE ONLY: every attendance row carries its own
 * rules_snapshot, so changing a cutoff today cannot re-derive last month.
 */

interface Rules {
  weekOffDays: number[];
  workdayStart: string;
  halfDayAfter: string;
  absentAfter: string;
  minFullDayMinutes: number;
  geofence: GeofenceValue & { strict: boolean };
  requireFacePunch: boolean;
  empIdPrefix: string;
  empIdStart: number;
  empIdNext: number;
  defaultPfPercent: string;
  defaultAllowance: string;
  paidLeavePerMonth: number;
  employeeIdLocked: boolean;
}

/**
 * The two working weeks nearly every company uses, plus an escape hatch.
 *
 * Presets rather than seven bare checkboxes: "Monday to Friday" is the question an
 * owner is actually answering, and deriving it from which boxes are ticked is work
 * the screen should do for them. Custom stays because a six-day week with Tuesday off
 * is a real roster.
 */
const WEEK_PRESETS = {
  mon_fri: [0, 6],
  mon_sat: [0],
} as const;

type WeekMode = 'mon_fri' | 'mon_sat' | 'custom';

function weekModeOf(days: number[]): WeekMode {
  const sorted = [...days].sort().join(',');
  if (sorted === WEEK_PRESETS.mon_fri.join(',')) return 'mon_fri';
  if (sorted === WEEK_PRESETS.mon_sat.join(',')) return 'mon_sat';
  return 'custom';
}

const WEEK_OPTIONS = [
  { value: 'mon_fri' as const, label: 'Mon – Fri' },
  { value: 'mon_sat' as const, label: 'Mon – Sat' },
  { value: 'custom' as const, label: 'Custom' },
];

const field = 'mt-1.5 h-11 w-full border border-line bg-surface px-3 text-body text-ink';
const labelText = 'block text-label font-medium text-ink2';

/**
 * Money and percentages cross the wire as DECIMAL STRINGS, never JS numbers.
 *
 * schemas/common.ts is explicit about why: an IEEE double cannot represent 0.1, and
 * the payroll engine works in decimal.js against NUMERIC(12,2). The API rejects a
 * number outright — and because this screen saves the WHOLE form in one PATCH, one
 * bad field means every other rule on the page fails to save with it.
 *
 * `toFixed(2)` also normalises what a number input hands over: '', '12', '12.5' and
 * '12.505' all have to arrive as something matching /^\d{1,3}(\.\d{1,2})?$/.
 */
function decimalString(value: string | number): string {
  const parsed = Number(String(value).trim());
  return Number.isFinite(parsed) ? parsed.toFixed(2) : '0.00';
}

export default function RulesPage() {
  const { data, error, loading, reload } = useApi<Rules>('/owner/rules');
  const [draft, setDraft] = useState<Partial<Rules> | null>(null);
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  if (loading && !data) return <p className="text-body text-ink3">Loading…</p>;
  if (error) return <p className="text-body text-leave">{error}</p>;
  if (!data) return null;

  const current = { ...data, ...draft };
  const set = <K extends keyof Rules>(key: K, value: Rules[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  const setGeofence = (patch: Partial<GeofenceValue & { strict: boolean }>) =>
    setDraft((d) => ({
      ...d,
      geofence: { ...current.geofence, ...patch },
    }));

  const weekMode = weekModeOf(current.weekOffDays);
  const schemeChanged =
    current.empIdPrefix !== data.empIdPrefix || current.empIdStart !== data.empIdStart;

  const save = async () => {
    setSaving(true);
    /*
     * The rules PATCH is the single most detailed request in the console — a dozen
     * fields, several of them decimal strings the server validates individually. When
     * it 400s, the ONLY useful part of the response is which field it rejected, and
     * the old catch discarded exactly that in favour of "Could not save the rules."
     * `alert.run` carries the field list through to the dialog.
     */
    await alert.run(async () => {
      await authedFetch('/owner/rules', {
        method: 'PATCH',
        body: {
          weekOffDays: current.weekOffDays,
          workdayStart: current.workdayStart,
          halfDayAfter: current.halfDayAfter,
          absentAfter: current.absentAfter,
          minFullDayMinutes: current.minFullDayMinutes,
          geofence: {
            label: current.geofence.label,
            lat: current.geofence.lat,
            lng: current.geofence.lng,
            radiusM: current.geofence.radiusM,
            strict: current.geofence.strict,
          },
          requireFacePunch: current.requireFacePunch,
          // Sent only when actually changed: the API refuses the fields once codes are
          // issued, so posting them unchanged on every save would 409 forever.
          ...(schemeChanged && !data.employeeIdLocked
            ? { empIdPrefix: current.empIdPrefix, empIdStart: current.empIdStart }
            : {}),
          defaultPfPercent: decimalString(current.defaultPfPercent),
          defaultAllowance: decimalString(current.defaultAllowance),
          paidLeavePerMonth: current.paidLeavePerMonth,
        },
      });
      setDraft(null);
      reload();
      alert.show({
        tone: 'success',
        title: 'Rules saved',
        message:
          'These apply from now on. Attendance already recorded keeps the rules that applied on its own day.',
      });
    });
    setSaving(false);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-ink">
          Rules
        </h1>
        <p className="mt-1 text-body text-ink3">
          Changes apply from now on. Attendance already recorded keeps the rules that
          applied on its own day.
        </p>
      </div>

      {/* Saving reports through the alert dialog, which can show WHICH field the
          server rejected — this form has a dozen of them. */}

      {/* ---- 1. working week ------------------------------------------- */}
      <Card title="1. Working week" meta="Rule 01">
        <Segmented
          label="Working week"
          options={WEEK_OPTIONS}
          value={weekMode}
          onChange={(mode) => {
            if (mode === 'custom') {
              // Custom keeps whatever is set, so switching to it never moves the week.
              set('weekOffDays', [...current.weekOffDays]);
            } else {
              set('weekOffDays', [...WEEK_PRESETS[mode]]);
            }
          }}
        />

        <p className="mt-3 text-body text-ink3">
          {weekMode === 'mon_fri'
            ? 'Saturday and Sunday are week offs.'
            : weekMode === 'mon_sat'
              ? 'Sunday is the only week off.'
              : 'Pick the days that are week offs.'}
        </p>

        {weekMode === 'custom' && (
          <fieldset className="mt-4">
            <legend className="sr-only">Week off days</legend>
            <div className="flex flex-wrap gap-2">
              {WEEKDAY_LABELS.map((day, index) => (
                <label
                  key={day}
                  className={`flex items-center gap-1.5 border px-3 py-1.5 text-body ${
                    current.weekOffDays.includes(index)
                      ? 'border-brand bg-brand-wash text-brand-ink'
                      : 'border-line text-ink2'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={current.weekOffDays.includes(index)}
                    onChange={(event) =>
                      set(
                        'weekOffDays',
                        event.target.checked
                          ? [...current.weekOffDays, index].sort()
                          : current.weekOffDays.filter((d) => d !== index),
                      )
                    }
                  />
                  {day}
                </label>
              ))}
            </div>
            {current.weekOffDays.length === 7 && (
              <p role="alert" className="mt-2 text-label text-leave">
                At least one day has to be a working day.
              </p>
            )}
          </fieldset>
        )}
      </Card>

      {/* ---- 2. day cutoffs ------------------------------------------- */}
      <Card title="2. Day cutoffs" meta="Rule 02">
        <div className="grid gap-4 sm:grid-cols-3">
          <Time
            label="Workday starts"
            value={current.workdayStart}
            onChange={(v) => set('workdayStart', v)}
            hint="When the day is counted from."
          />
          <Time
            label="Half day after"
            value={current.halfDayAfter}
            onChange={(v) => set('halfDayAfter', v)}
            hint="Arriving later than this is a half day."
          />
          <Time
            label="Absent after"
            value={current.absentAfter}
            onChange={(v) => set('absentAfter', v)}
            hint="Later than this counts as absent."
          />
        </div>
        {current.halfDayAfter >= current.absentAfter && (
          <p role="alert" className="mt-3 text-label text-leave">
            The absent cutoff has to be later than the half-day cutoff.
          </p>
        )}
      </Card>

      {/* ---- 3 + 4. office area --------------------------------------- */}
      <Card title="3. Office area" meta="Rule 03">
        <GeofencePicker value={current.geofence} onChange={setGeofence} />

        <div className="mt-6 border-t border-line pt-4">
          <label className="block text-body">
            <span className={labelText}>
              Radius — <span className="tnum">{current.geofence.radiusM}</span> m
            </span>
            <input
              type="range"
              min={10}
              max={500}
              step={5}
              value={current.geofence.radiusM}
              onChange={(event) =>
                setGeofence({ radiusM: Number(event.target.value) })
              }
              className="mt-2 w-full"
            />
          </label>
          <p className="mt-1 text-label text-ink3">
            Staff can only record attendance inside this circle. Phone GPS is accurate
            to about 5–20 m, so a radius near the low end will flag ordinary drift.
          </p>

          <label className="mt-4 flex items-start gap-2 text-body">
            <input
              type="checkbox"
              className="mt-1"
              checked={current.geofence.strict}
              onChange={(event) => setGeofence({ strict: event.target.checked })}
            />
            <span>
              Reject punches outside the area
              <span className="block text-label text-ink3">
                Off by default. Phone GPS is accurate to 5–20 m, so a hard boundary
                turns ordinary drift into somebody unable to start work. Left off,
                those punches are recorded and flagged instead.
              </span>
            </span>
          </label>

          {current.geofence.strict && current.geofence.radiusM < 50 && (
            <p role="alert" className="mt-2 text-label text-absent">
              At {current.geofence.radiusM} m a strict fence is smaller than GPS error
              — expect staff standing in the office to be refused. Widen the radius
              first, or leave rejection off.
            </p>
          )}
        </div>

        <div className="mt-6 border-t border-line pt-4">
          <label className="flex items-start gap-2 text-body">
            <input
              type="checkbox"
              className="mt-1"
              checked={current.requireFacePunch}
              onChange={(event) => set('requireFacePunch', event.target.checked)}
            />
            <span>
              Check the employee&rsquo;s face when they punch
              <span className="block text-label text-ink3">
                The first time somebody punches, the app photographs them and stores a
                numeric template against their record. After that, every punch is
                matched against it and checked for liveness — a printed photo or a
                phone screen is refused.
              </span>
            </span>
          </label>

          {current.requireFacePunch && (
            <p role="status" className="mt-2 text-label text-absent">
              Two things to know. The check runs on the employee&rsquo;s own device, so
              it deters buddy-punching and gives you a photo to look at — it is not
              proof on its own. And a face template is biometric data: staff are asked
              to agree before it is taken, and can remove it from their profile at any
              time.
            </p>
          )}
        </div>
      </Card>

      {/* ---- 5. employee IDs ------------------------------------------ */}
      <Card title="4. Employee IDs" meta="Rule 04">
        {data.employeeIdLocked ? (
          <>
            <p className="text-body text-ink2">
              Owner:{' '}
              <span className="font-mono">
                {current.empIdPrefix}
                {current.empIdStart}
              </span>{' '}
              · Next:{' '}
              <span className="font-mono">
                {current.empIdPrefix}
                {current.empIdNext}
              </span>
            </p>
            <p className="mt-2 text-label text-ink3">
              Locked. Codes have already been issued, and renumbering people whose ID
              cards are printed is not something that can be undone.
            </p>
          </>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className={labelText}>Prefix</span>
                <input
                  value={current.empIdPrefix}
                  // Uppercased as it is typed, so the field can never disagree with
                  // the code it is about to generate. The API uppercases too.
                  onChange={(event) =>
                    set('empIdPrefix', event.target.value.toUpperCase().slice(0, 5))
                  }
                  placeholder="GFD"
                  className={`${field} font-mono uppercase`}
                />
                <span className="mt-1.5 block text-label text-ink3">
                  Two to five capital letters.
                </span>
              </label>
              <label className="block">
                <span className={labelText}>Starting number</span>
                <input
                  type="number"
                  min={1}
                  value={current.empIdStart}
                  onChange={(event) =>
                    set('empIdStart', Number(event.target.value) || 1)
                  }
                  className={`${field} tnum`}
                />
                <span className="mt-1.5 block text-label text-ink3">
                  This is your own number.
                </span>
              </label>
            </div>

            {/* The preview is the point: the scheme is easier to check as codes than
                as two fields. */}
            <dl className="mt-4 divide-y divide-line border border-line bg-surface">
              <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
                <dt className="text-label text-ink3">You (owner)</dt>
                <dd className="font-mono text-body font-medium text-ink">
                  {current.empIdPrefix}
                  {current.empIdStart}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
                <dt className="text-label text-ink3">First employee approved</dt>
                <dd className="font-mono text-body font-medium text-ink">
                  {current.empIdPrefix}
                  {current.empIdStart + 1}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
                <dt className="text-label text-ink3">Then</dt>
                <dd className="font-mono text-body text-ink3">
                  {current.empIdPrefix}
                  {current.empIdStart + 2}, {current.empIdPrefix}
                  {current.empIdStart + 3}, …
                </dd>
              </div>
            </dl>

            {!/^[A-Z]{2,5}$/.test(current.empIdPrefix) && (
              <p role="alert" className="mt-2 text-label text-leave">
                The prefix has to be two to five letters, e.g. GFD.
              </p>
            )}

            <p className="mt-3 text-label text-ink3">
              Codes are allocated automatically when you approve someone. You can
              change this only until the first employee is approved — after that,
              renumbering printed ID cards cannot be undone.
            </p>

            {schemeChanged && (
              <p role="status" className="mt-2 text-label text-absent">
                Saving this also changes your own code to {current.empIdPrefix}
                {current.empIdStart}.
              </p>
            )}
          </>
        )}
      </Card>

      {/* ---- 6. pay defaults ------------------------------------------ */}
      <Card title="5. Pay defaults" meta="Rule 05">
        <p className="text-body text-ink3">
          Applied to each employee&rsquo;s first compensation record when you approve
          them. Changing these does not touch anybody already on the roster.
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={labelText}>PF %</span>
            <input
              type="number"
              min={0}
              max={100}
              step="0.01"
              value={current.defaultPfPercent}
              onChange={(event) => set('defaultPfPercent', event.target.value)}
              className={`${field} tnum`}
            />
          </label>
          <label className="block">
            <span className={labelText}>Allowance</span>
            <input
              type="number"
              min={0}
              step="0.01"
              value={current.defaultAllowance}
              onChange={(event) => set('defaultAllowance', event.target.value)}
              className={`${field} tnum`}
            />
            <span className="mt-1.5 block text-label text-ink3">
              {formatMoney(String(current.defaultAllowance || '0'))} per month.
            </span>
          </label>
        </div>
      </Card>

      {/* ---- 7. paid leave -------------------------------------------- */}
      <Card title="6. Paid leave" meta="Rule 06">
        <label className="block text-body">
          <span className={labelText}>Paid days per month</span>
          <input
            type="number"
            min={0}
            max={31}
            step="0.5"
            value={current.paidLeavePerMonth}
            onChange={(event) => set('paidLeavePerMonth', Number(event.target.value))}
            className={`${field} tnum w-32`}
          />
        </label>
        <p className="mt-1.5 text-label text-ink3">
          Approved leave beyond this is unpaid. Zero means all leave is unpaid.
        </p>
      </Card>

      <div className="flex gap-3">
        <button
          type="button"
          disabled={saving || draft === null}
          onClick={() => void save()}
          className="btn btn-primary"
        >
          {saving ? 'Saving…' : 'Save rules'}
        </button>
        {draft !== null && (
          <button
            type="button"
            onClick={() => setDraft(null)}
            className="btn btn-secondary"
          >
            Discard changes
          </button>
        )}
      </div>
    </div>
  );
}

function Time({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
}) {
  return (
    <label className="block text-body">
      <span className={labelText}>{label}</span>
      <input
        type="time"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={`${field} tnum`}
      />
      {hint && <span className="mt-1.5 block text-label text-ink3">{hint}</span>}
    </label>
  );
}

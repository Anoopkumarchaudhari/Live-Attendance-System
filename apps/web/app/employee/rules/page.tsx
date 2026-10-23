'use client';

import { formatHhMm, formatWorkedDuration } from '../../../lib/dates';
import { useApi } from '../../../lib/useApi';
import type { RuleSection } from '../../../lib/ruleOverrides';

/**
 * §9 Rules — read-only. "Exists to make disputes rarer."
 *
 * Showing an employee exactly what they are judged by turns "why was I marked half
 * day?" from an argument into a lookup.
 */

interface Rules {
  weekOffDays: number[];
  workdayStart: string;
  halfDayAfter: string;
  absentAfter: string;
  minFullDayMinutes: number;
  minHalfDayMinutes: number;
  geofence: {
    label: string | null;
    lat: number | null;
    lng: number | null;
    radiusM: number;
    strict: boolean;
  };
  requireFacePunch: boolean;
  paidLeavePerMonth: number;
  defaultPfPercent: string;
  defaultAllowance: string;
  timezone: string;
  /**
   * The cards whose values were set for THIS PERSON'S GROUP rather than the whole
   * company (0039). Named so the screen can say so: a week that differs from the
   * colleague at the next desk is a surprise unless somebody says it was meant.
   */
  customised?: RuleSection[];
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Set for your group" — on the cards it is true of, in the group's own words. */
function GroupMark({ on }: { on: boolean }) {
  if (!on) return null;
  return (
    <span className="ml-2 inline-flex items-center rounded-pill border border-brand/40 bg-brand-wash px-2 py-0.5 align-middle font-mono text-[11px] uppercase tracking-[0.08em] text-brand-ink">
      Set for your group
    </span>
  );
}

export default function EmployeeRulesPage() {
  const { data, error, loading } = useApi<Rules>('/me/rules');

  if (loading && !data) return <p className="text-body text-ink3">Loading…</p>;
  if (error) return <p className="text-body text-leave">{error}</p>;
  if (!data) return null;

  const weekOff = data.weekOffDays.map((day) => DAYS[day]).filter(Boolean).join(', ') || 'None';
  const custom = new Set(data.customised ?? []);
  const weekIsCustom = custom.has('week') || custom.has('cutoffs') || custom.has('hours');

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">Rules</h1>
        <p className="mt-1 text-body text-ink3">
          How your attendance is judged. Set by your employer, and shown here so there
          is nothing to guess about.
        </p>
        {custom.size > 0 && (
          <p className="mt-2 text-label text-ink3">
            Some of these were set for your group rather than for everybody, and are
            marked below. Colleagues in other groups may be judged by different ones.
          </p>
        )}
      </header>

      <section className="rounded-card border border-line bg-surface p-5">
        <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
          Your week
          <GroupMark on={weekIsCustom} />
        </h2>
        <dl className="mt-4 space-y-2 text-body">
          <Row label="Days off" value={weekOff} />
          {/* Through formatHhMm, not raw. The API sends these as 'HH:MM', and printing
              that straight out is how this screen came to tell staff they were absent
              after "16:15" — the one row on the page nobody can afford to misread. */}
          <Row label="Day starts" value={formatHhMm(data.workdayStart)} />
          <Row
            label="Half day if you arrive after"
            value={formatHhMm(data.halfDayAfter)}
          />
          {/* Said HERE as well as in the sheet that asks for it. This screen exists so
              nothing about how somebody is judged is a surprise, and being asked to
              account for your morning is exactly the kind of thing that reads as the
              app being awkward when it arrives with no warning. */}
          <Row
            label="Arriving after that"
            value="Needs a reason, typed when you check in"
          />
          <Row
            label="Absent if you arrive after"
            value={formatHhMm(data.absentAfter)}
          />
          {/*
            Through formatWorkedDuration rather than `(minutes / 60).toFixed(1)`, which is
            the same class of mistake as printing the raw 'HH:MM' above. A 7 h 44 m day
            rendered as "7.7 hours" — a number nobody can act on, and one most people read
            as seven hours and seven minutes. It also rounded silently: 7h 44m and 7h 47m
            both printed as "7.7 hours". The default is a round eight hours, where the
            decimal happens to be harmless; now that an owner can set any value on the
            Rules screen, it stops being.
          */}
          <Row label="A full day needs" value={formatWorkedDuration(data.minFullDayMinutes)} />
          {/* The floor underneath it. Below this a day worked counts for nothing at all,
              which is the one threshold on this page somebody can cross by leaving
              early — and it was not shown anywhere. */}
          <Row
            label="Less than this counts as nothing"
            value={formatWorkedDuration(data.minHalfDayMinutes)}
          />
          <Row label="Times shown in" value={data.timezone} />
        </dl>
      </section>

      {/*
        Before "where", because it is the step somebody actually performs. An employee
        whose morning changed — the camera stopped appearing, or started — should be
        able to find out why here instead of assuming the app is broken.
      */}
      <section className="rounded-card border border-line bg-surface p-5">
        <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
          How you punch
          <GroupMark on={custom.has('check')} />
        </h2>
        {data.requireFacePunch ? (
          <>
            <p className="mt-3 text-body text-ink2">
              Face and location. The app checks your face against your profile photo,
              on your own device, and records the punch if it matches and you are inside
              the office area.
            </p>
            <p className="mt-3 text-label text-ink3">
              You need a profile photo before you can punch. You can retake it from your
              profile — your employer approves the change.
            </p>
          </>
        ) : (
          <>
            <p className="mt-3 text-body text-ink2">
              Location only. Press Check In or Check Out and your attendance is
              recorded — there is no camera step. Your location is still checked.
            </p>
            <p className="mt-3 text-label text-ink3">
              Your account is what identifies you, so keep your password to yourself:
              anybody who has it can record attendance as you.
            </p>
          </>
        )}
      </section>

      <section className="rounded-card border border-line bg-surface p-5">
        <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
          Where you can punch
          <GroupMark on={custom.has('area')} />
        </h2>
        {data.geofence.lat === null ? (
          <p className="mt-3 text-body text-ink3">
            No office area has been set, so your location is not checked.
          </p>
        ) : (
          <>
            <dl className="mt-4 space-y-2 text-body">
              <Row label="Area" value={data.geofence.label ?? 'Office'} />
              <Row label="You must be within" value={`${data.geofence.radiusM} m`} />
              <Row
                label="Outside the area"
                value={
                  data.geofence.strict
                    ? 'The punch is refused'
                    : 'The punch is recorded and flagged'
                }
              />
            </dl>
            <p className="mt-3 text-label text-ink3">
              Phone GPS is usually accurate to 5–20 m. If a punch is refused, move into
              the open and give the signal a few seconds to settle — the message will
              tell you how far away you are.
            </p>
          </>
        )}
      </section>

      <section className="rounded-card border border-line bg-surface p-5">
        <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
          Leave and pay
          <GroupMark on={custom.has('leave')} />
        </h2>
        <dl className="mt-4 space-y-2 text-body">
          <Row label="Paid leave per month" value={`${data.paidLeavePerMonth} days`} />
          <Row label="Default PF" value={`${data.defaultPfPercent}%`} />
          <Row label="Default allowance" value={data.defaultAllowance} />
        </dl>
        <p className="mt-3 text-label text-ink3">
          Your own salary, PF and allowance are on your profile. These are the company
          defaults applied to new joiners.
        </p>
      </section>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-ink3">{label}</dt>
      <dd className="text-right font-medium text-ink">{value}</dd>
    </div>
  );
}

"use client";

import { useCallback, useState } from "react";
import {
  AttendanceTable,
  type AttendanceRow,
} from "../../../components/attendance/AttendanceTable";
import {
  EyeDialog,
  type DayEvidence,
} from "../../../components/attendance/EyeDialog";
import {
  PeriodFilter,
  todayPeriod,
  type Period,
} from "../../../components/console/PeriodFilter";
import { Drawer } from "../../../components/ui/Drawer";
import { Button } from "../../../components/ui/primitives";
import { useAlert } from "../../../components/ui/AlertDialog";
import { authedFetch, formatTime, useApi } from "../../../lib/useApi";
import { formatDate, weekdayName } from "../../../lib/dates";

/**
 * §8.5 — the attendance table.
 *
 * Today's rows are correctable; older ones are not. The `editable` flag from the API
 * only decides whether the control is SHOWN — the edit_today_only RLS policy is what
 * actually refuses, so hiding the button is convenience rather than the control.
 *
 * THE PERIOD IS IN THE URL-SHAPED QUERY, not in the component's head alone: the same
 * from/to the dashboard uses, so "March" means one thing across the console. The table
 * defaults to the last six days, which is the span §8.5 specifies; the filter is what
 * makes any other span reachable without a developer.
 */

interface Payload {
  today: string;
  timezone: string;
  period: { from: string; to: string };
  rows: AttendanceRow[];
}

export default function AttendancePage() {
  /**
   * Null until the first response says what "today" is IN THE COMPANY'S ZONE.
   *
   * The filter cannot be initialised from the browser's clock: a device in another
   * timezone would open on the wrong day and then send it back as a filter, so the
   * owner would be looking at a day the company has not had yet. The unfiltered first
   * request is what establishes it.
   */
  const [period, setPeriod] = useState<Period | null>(null);

  const query = period ? `?from=${period.from}&to=${period.to}` : "";
  const { data, error, loading, reload } = useApi<Payload>(
    `/owner/attendance${query}`,
  );

  const [editing, setEditing] = useState<AttendanceRow | null>(null);

  /**
   * The eye. Two pieces of state, and they are not the same thing: `inspecting` is
   * which row was opened (so the drawer can appear at once), `evidence` is what came
   * back for it. Collapsing them into one would leave the drawer closed until the
   * request landed, which reads as the icon not working.
   */
  const [inspecting, setInspecting] = useState<AttendanceRow | null>(null);
  const [evidence, setEvidence] = useState<DayEvidence | null>(null);
  const alert = useAlert();

  /**
   * Fetched ON OPEN, never with the table.
   *
   * Every photo here is a signed object URL, and signing is per-object work: a table
   * showing a month would sign several hundred links to draw an icon nobody pressed.
   * The row already carries `hasPhoto`, which is all the icon itself needs to know.
   */
  const inspect = useCallback(
    (row: AttendanceRow) => {
      setInspecting(row);
      setEvidence(null);
      void (async () => {
        const found = await alert.run(() =>
          authedFetch<DayEvidence>(`/owner/attendance/${row.id}/evidence`),
        );
        /*
         * `run` resolves to undefined when it caught something, and it has already
         * reported it. Closing on that is what stops a failed fetch leaving a drawer
         * showing its loading skeleton forever, behind the dialog explaining why.
         */
        if (found) setEvidence(found);
        else setInspecting(null);
      })();
    },
    [alert],
  );

  if (loading && !data) {
    return (
      <div className="space-y-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="skeleton h-16 bg-line/25" />
        ))}
        <span role="status" className="sr-only">
          Loading attendance…
        </span>
      </div>
    );
  }
  if (error)
    return (
      <p role="alert" className="text-body text-leave">
        {error}
      </p>
    );
  if (!data) return null;

  /**
   * TODAY IS THE DEFAULT, and it is read back from the response rather than assumed.
   *
   * The server's unfiltered default is this same single day, so the control and the
   * table agree without a second request — the page cannot pick the date itself,
   * because "today" is the COMPANY'S local date and this browser may be in another
   * zone entirely.
   *
   * It also keeps the control honest while a filtered request is in flight: the mode
   * stays on whatever was asked for, so the filter never looks ignored, even though
   * the rows underneath are still the previous period's until the new ones land.
   */
  const shown = period ?? todayPeriod(data.today);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-ink">
          Attendance
        </h1>
        <p className="mt-1 text-body text-ink2">
          {/* One day is named, not described as a range — "04-08-2026 to 04-08-2026"
              is the kind of thing only a program would say. */}
          <span className="tnum">
            {data.period.from === data.period.to
              ? `${formatDate(data.period.from)}, ${weekdayName(data.period.from)}`
              : `${formatDate(data.period.from)} to ${formatDate(data.period.to)}`}
          </span>
          . Only today can be corrected — earlier days are permanent.
        </p>
      </header>

      {/* No "jump to today" button beside this: the Today segment already IS that,
          and two controls doing one thing is how they end up disagreeing. */}
      <PeriodFilter period={shown} onChange={setPeriod} today={data.today} />

      <AttendanceTable
        rows={data.rows}
        formatTime={(iso) => formatTime(iso, data.timezone)}
        onCorrect={setEditing}
        onInspect={inspect}
        emptyMessage={
          shown.from === shown.to
            ? shown.from === data.today
              ? "Nobody has been recorded yet today."
              : `Nothing was recorded on ${shown.from}.`
            : `Nothing was recorded between ${shown.from} and ${shown.to}.`
        }
      />

      <EyeDialog
        evidence={evidence}
        loading={inspecting !== null && evidence === null}
        onClose={() => {
          setInspecting(null);
          // Signed URLs expire in five minutes; holding them past the close would only
          // mean the next open showed broken images.
          setEvidence(null);
        }}
      />

      <EditDrawer
        row={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          reload();
        }}
      />
    </div>
  );
}

function EditDrawer({
  row,
  onClose,
  onSaved,
}: {
  row: AttendanceRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [firstIn, setFirstIn] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  // Keyed on the row id so opening a different row resets the fields — without this
  // the previous employee's correction time is pre-filled for the next one.
  const key = row?.id ?? "";

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!row) return;
    setSaving(true);
    /*
     * The refusal here comes from the DATABASE, not the form: `edit_today_only` means
     * a correction to any day but today matches no rows. That is the message worth
     * showing, so it is passed through rather than replaced.
     */
    await alert.run(async () => {
      await authedFetch(`/owner/attendance/${row.id}`, {
        method: "PATCH",
        body: { firstIn: new Date(firstIn).toISOString(), reason },
      });
      onSaved();
    });
    setSaving(false);
  };

  return (
    <Drawer
      open={row !== null}
      onClose={onClose}
      title={row ? `Correct ${row.name}` : ""}
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={`correct-${key}`}
            className="flex-1"
            disabled={saving}
            disabledReason="Saving…"
          >
            {saving ? "Saving…" : "Save correction"}
          </Button>
        </div>
      }
    >
      {row && (
        <form
          id={`correct-${key}`}
          key={key}
          onSubmit={submit}
          className="space-y-4"
        >
          <p className="tnum text-body text-ink2">
            {formatDate(row.workDate)} · {weekdayName(row.workDate)}
          </p>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              Check-in time
            </span>
            <input
              type="datetime-local"
              required
              value={firstIn}
              onChange={(event) => setFirstIn(event.target.value)}
              className="h-11 w-full border border-line bg-raised px-3 text-body text-ink"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              Reason
            </span>
            <input
              required
              minLength={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Why is this being corrected?"
              className="h-11 w-full border border-line bg-raised px-3 text-body text-ink"
            />
            <span className="mt-1 block text-label text-ink3">
              Required, permanent, and visible to the employee.
            </span>
          </label>
        </form>
      )}
    </Drawer>
  );
}

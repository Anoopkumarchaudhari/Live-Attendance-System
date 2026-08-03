"use client";

import { useState } from "react";
import {
  AttendanceTable,
  type AttendanceRow,
} from "../../../components/attendance/AttendanceTable";
import { Drawer } from "../../../components/ui/Drawer";
import { Button } from "../../../components/ui/primitives";
import { useAlert } from "../../../components/ui/AlertDialog";
import { authedFetch, formatTime, useApi } from "../../../lib/useApi";

/**
 * §8.5 — the attendance table.
 *
 * Today's rows are correctable; older ones are not. The `editable` flag from the API
 * only decides whether the control is SHOWN — the edit_today_only RLS policy is what
 * actually refuses, so hiding the button is convenience rather than the control.
 */

export default function AttendancePage() {
  const { data, error, loading, reload } = useApi<{
    today: string;
    timezone: string;
    period: { from: string; to: string };
    rows: AttendanceRow[];
  }>("/owner/attendance");
  const [editing, setEditing] = useState<AttendanceRow | null>(null);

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

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-ink">
          Attendance
        </h1>
        <p className="mt-1 text-body text-ink2">
          <span className="tnum">
            {data.period.from} to {data.period.to}
          </span>
          . Only today can be corrected — earlier days are permanent.
        </p>
      </header>

      <AttendanceTable
        rows={data.rows}
        formatTime={(iso) => formatTime(iso, data.timezone)}
        onCorrect={setEditing}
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
          <p className="tnum text-body text-ink2">{row.workDate}</p>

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

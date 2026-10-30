"use client";

import { Card } from "../ui/primitives";
import { formatTime } from "../../lib/useApi";

/**
 * The punch card for somebody whose attendance is recorded at the gate (0040).
 *
 * THERE IS NO BUTTON, AND THAT IS THE POINT. The rules say a card scan records them,
 * so the one thing this screen must not do is offer a Check In that the server will
 * refuse. It shows the day as it stands — the same three facts the punch card shows —
 * and says in one sentence what to do instead, which is the sentence somebody
 * standing at the gate wondering why their button has gone needs to read.
 */
export function ScanOnlyCard({
  liveStatus,
  firstIn,
  lastOut,
  workedMinutes,
  timezone,
  shiftStartedOn,
}: {
  liveStatus: "not_started" | "live" | "checked_out" | "leave" | null;
  firstIn: Date | null;
  lastOut: Date | null;
  workedMinutes: number;
  timezone: string | null;
  /** "yesterday," when the open shift started before today — see the punch card. */
  shiftStartedOn?: string | null;
}) {
  const zone = timezone ?? "UTC";
  const at = (d: Date | null) => (d ? formatTime(d.toISOString(), zone) : "—");
  const worked = `${Math.floor(workedMinutes / 60)}h ${String(Math.round(workedMinutes) % 60).padStart(2, "0")}m`;

  const line =
    liveStatus === "live"
      ? `Working since ${shiftStartedOn ? `${shiftStartedOn} ` : ""}${at(firstIn)}`
      : liveStatus === "checked_out"
        ? `Checked out ${at(lastOut)}`
        : liveStatus === "leave"
          ? "On leave today"
          : "Not checked in yet";

  return (
    <Card title="Today" tone="checkin">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <p className="font-display text-h2 font-bold text-ink">{line}</p>
        {liveStatus === "live" || liveStatus === "checked_out" ? (
          <p className="tnum text-body text-ink2">
            {liveStatus === "live" ? "Worked so far" : "Worked"}{" "}
            <span className="font-semibold text-ink">{worked}</span>
          </p>
        ) : null}
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 text-label text-ink3 sm:max-w-xs">
        <div>
          <dt className="font-mono uppercase tracking-[0.08em]">In</dt>
          <dd className="tnum text-body text-ink">{at(firstIn)}</dd>
        </div>
        <div>
          <dt className="font-mono uppercase tracking-[0.08em]">Out</dt>
          <dd className="tnum text-body text-ink">{at(lastOut)}</dd>
        </div>
      </dl>
      <p className="mt-4 border-l-4 border-brand bg-brand-wash px-4 py-3 text-body text-brand-ink">
        Your attendance is recorded when your ID card is scanned at the gate. There is
        nothing to press here — show your card to whoever is scanning.
      </p>
    </Card>
  );
}

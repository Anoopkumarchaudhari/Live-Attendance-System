"use client";

import { useEffect, useState } from "react";
import { PunchCard } from "../../../components/attendance/PunchCard";
import {
  AttendanceTable,
  type AttendanceRow,
} from "../../../components/attendance/AttendanceTable";
import { Card, KpiTile } from "../../../components/ui/primitives";
import {
  authedFetch,
  currentUserId,
  formatTime,
  useApi,
} from "../../../lib/useApi";
import { uploadPunchPhoto } from "../../../lib/punchPhoto";
import { currentPosition } from "../../../lib/geolocate";
import { isOfflineError } from "../../../lib/api";
import {
  enqueue,
  pendingPunches,
  startDraining,
  subscribe,
} from "../../../lib/punchOutbox";
import { useFaceGate } from "../../../components/attendance/useFaceGate";
import { usePermission } from "../../../components/ui/PermissionDialog";

/**
 * §8.6 / DESIGN_PROMPT §6.2 — live attendance.
 *
 * The owner is an employee too, so the punch card is here rather than only in the
 * employee console — and it is the same PunchCard, which means the one-button rule and
 * both double-tap guards apply to the owner exactly as they do to everyone else.
 *
 * The roster refreshes every 30 seconds. Every number in it is `.tnum`: with
 * proportional digits the columns visibly jitter on each refresh, which reads as the
 * page reloading under the reader's hands (§9: zero layout shift on the refresh).
 */

interface Row extends AttendanceRow {
  userId: string;
  liveStatus: string;
}

interface Payload {
  today: string;
  timezone: string;
  /**
   * The OWNER'S OWN shift, when one is still running — they punch from this same card as
   * everybody else, so they hit the overnight problem too. See the employee console's
   * copy of this for what it fixes.
   */
  openShift: {
    id: string;
    workDate: string;
    firstIn: string;
    workedMinutes: number;
  } | null;
  rows: Row[];
}

type DayStatusish = Parameters<typeof PunchCard>[0]["dayStatus"];

function asDayStatus(v: string | undefined): DayStatusish {
  return v &&
    ["present", "half_day", "absent", "leave", "weekend", "holiday"].includes(v)
    ? (v as NonNullable<DayStatusish>)
    : null;
}

type LiveStatus = "not_started" | "live" | "checked_out" | "leave";

function asLiveStatus(v: string | undefined): LiveStatus | null {
  return v === "not_started" ||
    v === "live" ||
    v === "checked_out" ||
    v === "leave"
    ? v
    : null;
}

export default function LivePage() {
  const { data, error, reload } = useApi<Payload>("/owner/attendance");
  /**
   * The owner's own id, so their punch card shows THEIR day out of a roster that
   * contains everyone's. Without it the card would reset to "Not started" on every
   * refresh and offer CHECK IN to someone who checked in at nine.
   */
  const me = useApi<{ user: { id: string } }>("/auth/me");

  /**
   * The owner punches with the same card their staff use, so they pass the same face
   * gate — a rule an owner exempts themselves from is one nobody else will trust.
   */
  const rules = useApi<{
    requireFacePunch?: boolean;
    /** The cutoff and the zone, so the owner's own late check-in is asked why too. */
    halfDayAfter?: string;
    timezone?: string;
  }>("/owner/rules");
  const face = useFaceGate({
    // Undefined until the rules land — see the employee Live page for why that is not
    // flattened to false.
    required: rules.data?.requireFacePunch,
    profileHref: "/owner/profile",
  });

  /** The same second ask their staff get — see the note on the employee Live page. */
  const permission = usePermission();

  // §8.6: the live table refreshes every 30 seconds.
  useEffect(() => {
    const timer = setInterval(reload, 30_000);
    return () => clearInterval(timer);
  }, [reload]);

  /** Punches this device is holding — the owner's own, drained the same way. */
  const [queuedCount, setQueuedCount] = useState(0);
  useEffect(() => {
    const refresh = () => void pendingPunches().then((q) => setQueuedCount(q.length));
    refresh();
    const unsubscribe = subscribe(refresh);
    const stop = startDraining();
    return () => {
      unsubscribe();
      stop();
    };
  }, []);

  async function punch(direction: "in" | "out", lateReason?: string) {
    // Same helper and the same guard the employee console punches through — see the notes
    // there. A blocked location an owner cannot recover is the same dead end for them as
    // for their staff, and they are the person who has to explain it to everybody else.
    const position = await permission.guard("location", () => currentPosition());

    let queuedOffline = false;

    await face.guard(direction, async ({ face: verdict, photo }) => {
      // Fixed at the tap and carried unchanged however long delivery takes — the id is
      // what makes a replay safe, the timestamp is what keeps a late delivery on the
      // right day. Same reasoning as the employee console; see the notes there.
      const clientEventId = crypto.randomUUID();
      const punchedAt = new Date().toISOString();
      const coords = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy,
      };
      const faceVerdict = verdict
        ? {
            // The SERVER identifies from this. The device never names anybody.
            descriptor: verdict.descriptor,
            similarity: verdict.similarity,
            liveness: verdict.liveness,
            antispoof: verdict.antispoof,
          }
        : undefined;

      // Never throws, and never hangs — see uploadPunchPhoto. A failure returns null
      // and the punch is still attempted; the server decides whether a check-in
      // without a photograph is acceptable, which depends on whether it can tell that
      // this device was online at the time.
      const photoKey = photo ? await uploadPunchPhoto(photo) : null;

      let result: { identified: { name: string; similarity: number } | null };
      try {
        result = await authedFetch<{
          identified: { name: string; similarity: number } | null;
        }>(`/attendance/check-${direction}`, {
          method: "POST",
          body: {
            photoKey,
            coords,
            clientEventId,
            punchedAt,
            // The owner explains a late arrival on the same terms their staff do. A rule
            // the person who wrote it is exempt from is one nobody else will respect.
            ...(lateReason ? { lateReason } : {}),
            ...(faceVerdict ? { face: faceVerdict } : {}),
          },
        });
      } catch (err) {
        /*
         * The owner's punch is held on the device exactly as everyone else's is — the
         * same argument as the rule above. An owner on a site visit is on the same
         * network as the site, and a punch of theirs lost in a dead spot is a gap in the
         * one record they cannot ask anybody else to correct.
         */
        const meId = currentUserId();
        if (!isOfflineError(err) || !meId) throw err;

        await enqueue({
          clientEventId,
          userId: meId,
          direction,
          punchedAt,
          coords,
          ...(lateReason ? { lateReason } : {}),
          ...(faceVerdict ? { face: faceVerdict } : {}),
          photoKey,
          photo: photoKey ? null : (photo ?? null),
        });

        queuedOffline = true;
        result = { identified: null };
      }

      // Handed back so the result overlay can name whoever the SERVER identified,
      // rather than assuming it was the person whose device this is.
      return { identified: result.identified };
    });

    // The connection that just refused the punch is still down, so there is nothing new
    // to read back — and the roster below keeps whatever it last showed.
    if (!queuedOffline) reload();
  }

  const todayRows = (data?.rows ?? []).filter(
    (row) => row.workDate === data?.today,
  );
  const count = (predicate: (row: Row) => boolean) =>
    todayRows.filter(predicate).length;

  const mine = me.data
    ? todayRows.find((row) => row.userId === me.data?.user.id)
    : undefined;

  /** A shift of the owner's own that started before today — the night-shift case. */
  const overnight =
    data?.openShift && data.openShift.workDate !== data.today ? data.openShift : null;

  const overnightLabel = (() => {
    if (!overnight || !data) return null;
    const started = new Date(`${overnight.workDate}T00:00:00Z`).getTime();
    const now = new Date(`${data.today}T00:00:00Z`).getTime();
    return Math.round((now - started) / 86_400_000) === 1
      ? "yesterday,"
      : `${overnight.workDate},`;
  })();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink">
          Live
        </h1>
        <p className="mt-1 text-body text-ink2">Your shift, right now.</p>
      </div>

      {error && (
        <p role="alert" className="text-body text-leave">
          {error}
        </p>
      )}

      {/* Shown for the moment before the redirect, so the page change is explained
          rather than just happening. */}
      {face.blocked && (
        <p
          role="status"
          className="border-l-4 border-brand bg-brand-wash px-4 py-3 text-body text-brand-ink"
        >
          {face.blocked}
        </p>
      )}

      {/* The open shift wins over today's row — see the employee console for why. */}
      <PunchCard
        dayStatus={overnight ? "present" : asDayStatus(mine?.dayStatus)}
        liveStatus={overnight ? "live" : asLiveStatus(mine?.liveStatus)}
        firstIn={
          overnight
            ? new Date(overnight.firstIn)
            : mine?.firstIn
              ? new Date(mine.firstIn)
              : null
        }
        lastOut={overnight ? null : mine?.lastOut ? new Date(mine.lastOut) : null}
        workedMinutes={overnight ? overnight.workedMinutes : (mine?.workedMinutes ?? 0)}
        shiftStartedOn={overnightLabel}
        halfDayAfter={rules.data?.halfDayAfter ?? null}
        timezone={rules.data?.timezone ?? data?.timezone ?? null}
        lateReason={mine?.lateReason?.text ?? null}
        onPunch={punch}
        pendingCount={queuedCount}
      />

      {face.overlay}

      {/* Spaced cards on a phone, one joined sheet from lg up — the tiles carry their
          own border below lg, so a hairline grid there would double every edge. */}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:gap-px lg:overflow-hidden lg:rounded-card lg:border lg:border-line lg:bg-line/60">
        {(
          [
            [
              "Present",
              count(
                (r) => r.dayStatus === "present" || r.dayStatus === "half_day",
              ),
            ],
            ["Half day", count((r) => r.dayStatus === "half_day")],
            ["Leave", count((r) => r.dayStatus === "leave")],
            ["Absent", count((r) => r.dayStatus === "absent")],
          ] as const
        ).map(([label, value]) => (
          <li key={label}>
            <KpiTile label={label} value={value} />
          </li>
        ))}
      </ul>

      <Card
        title="Today"
        actions={
          <span className="flex items-center gap-2 text-label text-ink3">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-pill bg-present-soft animate-[pulse-dot_1.6s_ease-in-out_infinite] motion-reduce:animate-none"
            />
            refreshes every 30s
          </span>
        }
      >
        <AttendanceTable
          rows={todayRows}
          formatTime={(iso) => formatTime(iso, data?.timezone ?? "UTC")}
          emptyMessage="Nobody has punched in yet today."
        />
      </Card>
    </div>
  );
}

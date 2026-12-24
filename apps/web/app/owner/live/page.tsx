"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { PunchCard } from "../../../components/attendance/PunchCard";
import { TodayReason } from "../../../components/attendance/TodayReason";
import { ScanOnlyCard } from "../../../components/attendance/ScanOnlyCard";
import { CardScanner } from "../../../components/attendance/CardScanner";
import {
  AttendanceTable,
  type AttendanceRow,
} from "../../../components/attendance/AttendanceTable";
import {
  Button,
  Card,
  ErrorNote,
  KpiSkeleton,
  KpiTile,
  ListSkeleton,
  Skeleton,
} from "../../../components/ui/primitives";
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
import { useLiveReload } from "../../../lib/live";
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
  isLate: boolean;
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
  const { data, error, loading, reload } = useApi<Payload>("/owner/attendance", {
    // This roster also drives the owner's own punch card, which must never paint an old
    // "Not started" under a live CHECK IN — see useApi.
    allowStale: false,
  });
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
    /** 0047 — so the owner's own late check-in is asked why too. */
    lateReasonRequired?: boolean;
    timezone?: string;
    /** 0040 — the owner's own punch card, and whether anybody here is on card scan. */
    requireQrPunch?: boolean;
    /** 0044 — "Card or phone": the owner's own Check In stays too. */
    phoneWithCard?: boolean;
    cardScanning?: boolean;
  }>("/owner/rules");
  const face = useFaceGate({
    // Undefined until the rules land — see the employee Live page for why that is not
    // flattened to false.
    required: rules.data?.requireFacePunch,
    profileHref: "/owner/profile",
  });

  /** The same second ask their staff get — see the note on the employee Live page. */
  const permission = usePermission();

  /** The card scanner (0040), over this page so the roster is there when it closes. */
  const [scanning, setScanning] = useState(false);

  // §8.6: the live table refreshes every 30 seconds — while somebody is looking at it.
  // A tab left open behind another one re-downloaded the whole roster twice a minute
  // for nothing; it catches up on the first tick after it is shown again.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, 30_000);
    return () => clearInterval(timer);
  }, [reload]);
  // And the moment a scan lands — on this device or another one at a second gate.
  useLiveReload(reload, ["attendance"]);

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

  async function punch(direction: "in" | "out") {
    // Same helper and the same guard the employee console punches through — see the notes
    // there. A blocked location an owner cannot recover is the same dead end for them as
    // for their staff, and they are the person who has to explain it to everybody else.
    const position = await permission.guard("location", () => currentPosition());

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
            ...(faceVerdict ? { face: faceVerdict } : {}),
          },
        });
        // Re-read now, while the scanner holds its result on screen, rather than after it
        // closes — the same reasoning as the employee Live page.
        reload();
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
          ...(faceVerdict ? { face: faceVerdict } : {}),
          photoKey,
          photo: photoKey ? null : (photo ?? null),
        });

        result = { identified: null };
      }

      // Handed back so the result overlay can name whoever the SERVER identified,
      // rather than assuming it was the person whose device this is.
      return { identified: result.identified };
    });

    // Already re-read the moment the server accepted the punch (above). A queued punch has
    // nothing new to read back — the connection that refused it is still down — and the
    // roster below keeps whatever it last showed.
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

  /*
   * NOTHING IS CLAIMED BEFORE THE ROSTER IS KNOWN. Until the first response this page
   * rendered four zeros, "Nobody has punched in yet today" and a punch card reading
   * "Not started" — a complete, confident, wrong answer on the one screen an owner opens
   * to see who is in. The skeleton holds the same shapes at the same heights.
   */
  if (loading && !data) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-64 w-full rounded-card" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:gap-px lg:overflow-hidden lg:rounded-card lg:border lg:border-line lg:bg-line/60">
          {[0, 1, 2, 3].map((i) => (
            <KpiSkeleton key={i} />
          ))}
        </div>
        <ListSkeleton rows={4} label="Loading today's attendance…" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && <ErrorNote message={error} onRetry={reload} retrying={loading} />}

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

      {rules.data?.requireQrPunch && !rules.data.phoneWithCard ? (
        <ScanOnlyCard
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
          timezone={rules.data?.timezone ?? data?.timezone ?? null}
          shiftStartedOn={overnightLabel}
        />
      ) : (
        // The open shift wins over today's row — see the employee console for why.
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
          timezone={rules.data?.timezone ?? data?.timezone ?? null}
          onPunch={punch}
          pendingCount={queuedCount}
        />
      )}

      {/* The owner explains a late arrival on the same terms their staff do. */}
      {mine && (mine.lateReason || (mine.isLate && mine.firstIn && mine.dayStatus !== "present")) && (
        <TodayReason
          attendanceId={mine.id}
          reason={mine.lateReason ? { text: mine.lateReason.text, editable: true } : null}
          required={rules.data?.lateReasonRequired === true}
          onSaved={reload}
        />
      )}

      {face.overlay}

      {/* Spaced cards on a phone, one joined sheet from lg up — the tiles carry their
          own border below lg, so a hairline grid there would double every edge. */}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:gap-px lg:overflow-hidden lg:rounded-card lg:border lg:border-line lg:bg-line/60">
        {(
          [
            /*
             * "CAME IN", not "Present": the first tile counts everybody who punched,
             * half days included, and the second counts the half days again. Labelled
             * "Present" the two read as double-counting; named for what it is — who has
             * turned up — the overlap is the point rather than a mistake.
             */
            [
              "Came in",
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
            <KpiTile
              label={label}
              value={value}
              // The denominator, so "3" is legible as three of forty rather than three.
              {...(todayRows.length > 0
                ? { delta: undefined, hint: `of ${todayRows.length}` }
                : {})}
            />
          </li>
        ))}
      </ul>

      <Card
        title="Today"
        actions={
          <span className="flex flex-wrap items-center gap-3">
            {/*
              THE SCANNER (0040), where the roster it feeds is. Offered when anybody
              here is on card scan; otherwise the way to turn it on, rather than a
              button that opens a camera to say no.
            */}
            {rules.data?.cardScanning ? (
              <Button variant="checkin" size="sm" onClick={() => setScanning(true)}>
                Scan a card
              </Button>
            ) : rules.data ? (
              <span className="text-label text-ink3">
                Card scanning is off ·{" "}
                <Link href="/owner/rules" className="text-brand-ink underline">
                  turn it on in Rules
                </Link>
              </span>
            ) : null}
            <span className="flex items-center gap-2 text-label text-ink3">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-pill bg-present-soft animate-[pulse-dot_1.6s_ease-in-out_infinite] motion-reduce:animate-none"
              />
              refreshes every 30s
            </span>
          </span>
        }
      >
        <AttendanceTable
          rows={todayRows}
          formatTime={(iso) => formatTime(iso, data?.timezone ?? "UTC")}
          emptyMessage="Nobody has punched in yet today."
        />
      </Card>

      <CardScanner
        open={scanning}
        onClose={() => setScanning(false)}
        timezone={rules.data?.timezone ?? data?.timezone ?? "UTC"}
        onRecorded={reload}
      />
    </div>
  );
}

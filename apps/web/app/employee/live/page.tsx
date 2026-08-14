"use client";

import { useEffect, useState } from "react";
import { PunchCard } from "../../../components/attendance/PunchCard";
import { GeofenceCard } from "../../../components/attendance/GeofenceCard";
import { LateReasonSheet } from "../../../components/attendance/LateReasonSheet";
import { Drawer } from "../../../components/ui/Drawer";
import { Button, Card } from "../../../components/ui/primitives";
import { useFaceGate } from "../../../components/attendance/useFaceGate";
import { useAlert } from "../../../components/ui/AlertDialog";
import { usePermission } from "../../../components/ui/PermissionDialog";
import { authedFetch, useApi } from "../../../lib/useApi";
import { uploadPunchPhoto } from "../../../lib/punchPhoto";
import { currentPosition } from "../../../lib/geolocate";

/**
 * §9 Live — DESIGN_PROMPT §3.4.
 *
 * ONE punch button, never two. The old layout put Check In and Check Out side by side,
 * which meant one of them was always dead and each got about 150px on a 360px screen
 * instead of 328px for the one that applied. The state machine already knows which
 * action is available, so the interface should not be asking the user to.
 *
 * "Request leave" stays separate and says REQUEST, deliberately. The employee requests;
 * the owner records. Wording it "Take leave" would promise something the person cannot
 * do, and the server would refuse it.
 */

interface Attendance {
  today: string;
  timezone: string;
  rows: {
    id: string;
    workDate: string;
    firstIn: string | null;
    lastOut: string | null;
    workedMinutes: number;
    dayStatus: string;
    liveStatus: string;
    /** What they said about arriving late. `editable` is true for today only. */
    lateReason: { text: string; at: string; editable: boolean } | null;
  }[];
}

interface Rules {
  requireFacePunch?: boolean;
  /** The half-day cutoff and the company's zone — what makes an arrival "late". */
  halfDayAfter?: string;
  timezone?: string;
  geofence: {
    label: string;
    lat: number;
    lng: number;
    radiusM: number;
    strict: boolean;
  };
}

/**
 * Great-circle distance in metres.
 *
 * Duplicated from the server's geo service rather than fetched, because this has to
 * work with no network — the whole point of the offline path is that a punch made in a
 * basement still records, and a card that cannot say how far away you are until the
 * server answers is useless exactly when it matters.
 *
 * The server's number remains the one that counts; this is only what the card shows.
 */
function haversineMetres(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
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

type DayStatusish = Parameters<typeof PunchCard>[0]["dayStatus"];

function asDayStatus(v: string | undefined): DayStatusish {
  return v &&
    ["present", "half_day", "absent", "leave", "weekend", "holiday"].includes(v)
    ? (v as NonNullable<DayStatusish>)
    : null;
}

export default function EmployeeLivePage() {
  const { data, error, reload } = useApi<Attendance>("/me/attendance");
  const rules = useApi<Rules>("/me/rules");
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  /**
   * The second ask, for a permission somebody blocked by mistake.
   *
   * Location is the one that matters here: refuse it once — in a native dialog that appears
   * under a thumb already moving towards CHECK IN — and the browser never asks again. The
   * punch then fails instantly, for the rest of that person's employment, with a sentence
   * about browser settings. `guard` turns that into a dialog that explains, offers the
   * prompt again, and resumes the punch the moment the switch is flipped.
   */
  const permission = usePermission();

  /**
   * The face gate. Verifies against the photo on the profile, in 'face' mode only.
   *
   * Passed UNDEFINED while /me/rules is still in flight rather than coerced to false —
   * `=== true` used to collapse "not loaded yet" into "no face needed", which is the
   * one reading that lets a punch skip a check the company does require. The gate
   * resolves the unknown itself; it does not need to be lied to.
   */
  const face = useFaceGate({
    required: rules.data?.requireFacePunch,
    profileHref: "/employee/profile",
  });

  const [fix, setFix] = useState<{
    distance: number | null;
    accuracy: number | null;
  }>({
    distance: null,
    accuracy: null,
  });

  /**
   * A live watch, not a reading taken at the moment of the punch.
   *
   * Asking for the position only when the button is tapped means the user discovers
   * they are out of range AFTER committing to the action, and waits fifteen seconds
   * for a fix to find out. Watching means the card can say "38 m" before they decide.
   */
  const fence = rules.data?.geofence;
  useEffect(() => {
    if (!("geolocation" in navigator) || !fence) return;
    const id = navigator.geolocation.watchPosition(
      (position) =>
        setFix({
          accuracy: position.coords.accuracy,
          distance: haversineMetres(
            { lat: position.coords.latitude, lng: position.coords.longitude },
            { lat: fence.lat, lng: fence.lng },
          ),
        }),
      // A denied or unavailable fix leaves the card in its "Locating…" state, which is
      // honest: we do not know where they are. Punching still reports the real error.
      () => {},
      { enableHighAccuracy: true, maximumAge: 30_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [fence]);

  const today = (data?.rows ?? []).find((row) => row.workDate === data?.today);

  async function punch(direction: "in" | "out", lateReason?: string) {
    /*
     * Through `currentPosition`, which is what makes a refusal readable.
     *
     * The raw call rejects with a GeolocationPositionError — not an Error — so every
     * permission refusal, dead GPS and timeout arrived at the dialog as "An unexpected
     * error occurred" with no code and nothing to act on. It also accepts the recent
     * fix the watch below already has, rather than demanding a fresh one: on a late
     * check-in the punch happens a minute after the tap, and a cold high-accuracy fix
     * inside fifteen seconds is exactly the request that fails.
     *
     * WRAPPED IN `permission.guard`, which is what makes a refusal RECOVERABLE. A readable
     * sentence about browser settings was still a dead end: the browser will not prompt
     * again, so somebody who tapped Block once could never punch from this device. The
     * guard checks the standing before spending twenty seconds on a fix that cannot
     * arrive, shows the way to the switch, and re-runs this line — not the whole punch —
     * the instant the permission is granted.
     */
    const position = await permission.guard("location", () => currentPosition());

    /**
     * The face check sits BETWEEN the location fix and the punch.
     *
     * That order matters: a person who is out of range should be told so by the
     * geofence rather than after holding still for a camera, and the photo the scanner
     * captures belongs to a punch that is actually going to be attempted.
     *
     * When the rule is off, `guard` calls straight through and none of this runs.
     */
    let result!: {
      geofence: { flagged: boolean; distance: number | null };
      identified: { name: string; similarity: number } | null;
    };

    await face.guard(direction, async ({ face: verdict, photo }) => {
      // Never throws, and never hangs — see uploadPunchPhoto. A failure returns null
      // and the punch is still attempted; the server decides whether a check-in
      // without a photograph is acceptable, which depends on whether it can tell that
      // this device was online at the time.
      const photoKey = photo ? await uploadPunchPhoto(photo) : null;

      result = await authedFetch<{
        geofence: { flagged: boolean; distance: number | null };
        identified: { name: string; similarity: number } | null;
      }>(`/attendance/check-${direction}`, {
        method: "POST",
        body: {
          photoKey,
          coords: {
            lat: position.coords.latitude,
            lng: position.coords.longitude,
            accuracy: position.coords.accuracy,
          },
          clientEventId: crypto.randomUUID(),
          punchedAt: new Date().toISOString(),
          /*
           * Sent WITH the punch, never after it. The reason is durable exactly as the
           * punch is — one request, one outbox row — so a connection that dies between
           * them cannot leave a half day with nothing said about it.
           */
          ...(lateReason ? { lateReason } : {}),
          ...(verdict
            ? {
                face: {
                  // The SERVER identifies from this. The device never names anybody.
                  descriptor: verdict.descriptor,
                  similarity: verdict.similarity,
                  liveness: verdict.liveness,
                  antispoof: verdict.antispoof,
                },
              }
            : {}),
        },
      });

      // Handed back so the scanner's result can name the person attendance was
      // actually recorded against, rather than assuming it was whoever is signed in.
      return { identified: result.identified };
    });

    setFix({
      distance: result.geofence.distance,
      accuracy: position.coords.accuracy,
    });

    // Recorded-but-flagged is NOT an error and must not read as one: the punch is
    // saved. Saying so plainly beats letting someone punch again because they think
    // it failed.
    setNotice(
      result.geofence.flagged
        ? `Recorded, but you were about ${result.geofence.distance} m from the office. Your employer will see that.`
        : null,
    );
    reload();
  }

  return (
    <div className="space-y-6">
      <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-ink">Live</h1>

      {error && (
        <p role="alert" className="text-body text-leave">
          {error}
        </p>
      )}

      {notice && (
        <p
          role="status"
          className="border-l-4 border-warn bg-warn-soft/18 px-4 py-3 text-body text-warn"
        >
          {notice}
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

      <PunchCard
        dayStatus={asDayStatus(today?.dayStatus)}
        liveStatus={asLiveStatus(today?.liveStatus)}
        firstIn={today?.firstIn ? new Date(today.firstIn) : null}
        lastOut={today?.lastOut ? new Date(today.lastOut) : null}
        workedMinutes={today?.workedMinutes ?? 0}
        /*
         * What makes an arrival late, from the company's rules rather than this
         * device's idea of the working day. Both fields or neither: a cutoff read in
         * the browser's zone is how somebody two hours ahead gets asked to explain a
         * morning they were early for.
         */
        halfDayAfter={rules.data?.halfDayAfter ?? null}
        timezone={rules.data?.timezone ?? data?.timezone ?? null}
        lateReason={today?.lateReason?.text ?? null}
        onPunch={punch}
      />

      {/* The account they gave this morning, and the day-long window to fix its
          wording. Nothing is rendered when there is none: most days are not late, and
          an empty "Reason" panel on every one of them would teach people to stop
          reading the place the real one appears. */}
      {today?.lateReason && (
        <TodayReason
          attendanceId={today.id}
          reason={today.lateReason}
          onSaved={reload}
        />
      )}

      {/*
        Says what will happen before it happens, so the camera is never a surprise —
        and, in location-only mode, so its ABSENCE is not one either. Somebody who used
        to be scanned every morning and suddenly is not will otherwise assume the punch
        did not go through.
      */}
      {rules.data?.requireFacePunch === true && (
        <p className="text-label text-ink3">
          {face.enrolled
            ? "This company checks your face when you punch. The check runs on this device."
            : "This company checks your face when you punch. Set your profile photo first — that is what it matches against."}
        </p>
      )}
      {rules.data?.requireFacePunch === false && (
        <p className="text-label text-ink3">
          One tap records your attendance — no camera. Your location is still checked
          against the office area.
        </p>
      )}

      {face.overlay}

      {fence && (
        <GeofenceCard
          officeName={fence.label}
          radiusMetres={fence.radiusM}
          distanceMetres={fix.distance}
          accuracyMetres={fix.accuracy}
        />
      )}

      <Card title="Leave">
        <p className="text-body text-ink2">
          Your employer decides. Nothing changes until they approve it.
        </p>
        <Button
          variant="leave"
          className="mt-3"
          onClick={() => setLeaveOpen(true)}
        >
          Request leave
        </Button>
      </Card>

      <LeaveDrawer
        open={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        onSent={() => {
          setLeaveOpen(false);
          setNotice("Leave requested. Your employer will decide.");
        }}
      />
    </div>
  );
}

/**
 * Today's late reason, as it stands, with the day-long window to correct the wording.
 *
 * SHOWN BACK TO THEM AT ALL because a sentence typed into a sheet that then vanishes is
 * one nobody can check they got right — and this one is read by their employer beside a
 * deduction. Seeing it on the page is also the only way somebody discovers a typo in
 * time to do anything about it.
 *
 * The Edit control disappears at midnight, on the SERVER's `editable` rather than a
 * date this browser worked out. The route refuses an older day either way; hiding the
 * button is the courtesy, and the RLS policy is the control.
 */
function TodayReason({
  attendanceId,
  reason,
  onSaved,
}: {
  attendanceId: string;
  reason: { text: string; at: string; editable: boolean };
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  const save = async (text: string) => {
    setSaving(true);
    await alert.run(async () => {
      await authedFetch(`/me/attendance/${attendanceId}/late-reason`, {
        method: "PUT",
        body: { reason: text },
      });
      setEditing(false);
      onSaved();
    });
    setSaving(false);
  };

  return (
    <Card
      title="Your reason for today"
      actions={
        reason.editable ? (
          <Button variant="secondary" onClick={() => setEditing(true)}>
            Edit
          </Button>
        ) : undefined
      }
    >
      <p className="text-body italic text-ink2">&ldquo;{reason.text}&rdquo;</p>
      <p className="mt-2 text-label text-ink3">
        {reason.editable
          ? "Your employer can see this. You can change the wording until the end of today."
          : "Recorded with your check-in. The day has ended, so this is now permanent."}
      </p>

      <LateReasonSheet
        open={editing}
        mode="edit"
        initial={reason.text}
        busy={saving}
        onCancel={() => setEditing(false)}
        onSubmit={(text) => void save(text)}
      />
    </Card>
  );
}

function LeaveDrawer({
  open,
  onClose,
  onSent,
}: {
  open: boolean;
  onClose: () => void;
  onSent: () => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [leaveType, setLeaveType] = useState<"paid" | "unpaid" | "sick">(
    "paid",
  );
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const alert = useAlert();

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSending(true);
    // The overlapping-leave refusal is a 409 with a specific sentence; the dialog
    // shows it rather than replacing it with "Could not send that request."
    await alert.run(async () => {
      await authedFetch("/me/leave", {
        method: "POST",
        body: { fromDate, toDate, leaveType, reason: reason || undefined },
      });
      onSent();
    });
    setSending(false);
  };

  const field =
    "h-11 w-full border border-line bg-raised px-3 text-body text-ink";

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Request leave"
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="leave-request"
            variant="leave"
            className="flex-1"
            disabled={sending}
            disabledReason="Sending…"
          >
            {sending ? "Sending…" : "Send request"}
          </Button>
        </div>
      }
    >
      <form id="leave-request" onSubmit={submit} className="space-y-4">
        <p className="text-body text-ink2">
          Your employer decides. Nothing changes until they approve it.
        </p>

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              From
            </span>
            <input
              type="date"
              required
              value={fromDate}
              onChange={(event) => setFromDate(event.target.value)}
              className={field}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              To
            </span>
            <input
              type="date"
              required
              value={toDate}
              min={fromDate}
              onChange={(event) => setToDate(event.target.value)}
              className={field}
            />
          </label>
        </div>

        <label className="block">
          <span className="mb-1 block text-label font-medium text-ink2">
            Type
          </span>
          <select
            value={leaveType}
            onChange={(event) =>
              setLeaveType(event.target.value as "paid" | "unpaid" | "sick")
            }
            className={field}
          >
            <option value="paid">Paid</option>
            <option value="unpaid">Unpaid</option>
            <option value="sick">Sick</option>
          </select>
        </label>

        <label className="block">
          <span className="mb-1 block text-label font-medium text-ink2">
            Reason (optional)
          </span>
          <input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            className={field}
          />
        </label>
      </form>
    </Drawer>
  );
}

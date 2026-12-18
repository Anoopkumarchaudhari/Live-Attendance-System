"use client";

import { useEffect, useRef, useState } from "react";
import { PunchCard } from "../../../components/attendance/PunchCard";
import { ScanOnlyCard } from "../../../components/attendance/ScanOnlyCard";
import { GeofenceCard } from "../../../components/attendance/GeofenceCard";
import { LateReasonSheet } from "../../../components/attendance/LateReasonSheet";
import { Drawer } from "../../../components/ui/Drawer";
import { Button, Card, ErrorNote, Skeleton } from "../../../components/ui/primitives";
import { CONTROL } from "../../../components/ui/Form";
import { useFaceGate } from "../../../components/attendance/useFaceGate";
import { useAlert } from "../../../components/ui/AlertDialog";
import { usePermission } from "../../../components/ui/PermissionDialog";
import { authedFetch, currentUserId, useApi } from "../../../lib/useApi";
import { useLiveReload } from "../../../lib/live";
import { uploadPunchPhoto } from "../../../lib/punchPhoto";
import { currentPosition } from "../../../lib/geolocate";
import { isOfflineError } from "../../../lib/api";
import { recall, remember } from "../../../lib/lastKnown";
import {
  discard,
  enqueue,
  pendingPunches,
  permanentlyFailed,
  startDraining,
  subscribe,
  type QueuedPunch,
} from "../../../lib/punchOutbox";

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
  /**
   * THE SHIFT THAT IS STILL RUNNING, whatever day it started on — null when nobody is
   * checked in.
   *
   * This card used to be driven entirely by TODAY'S ROW, and that is why somebody working
   * until 01:00 could not end their day: at half past midnight the page looked at the new
   * calendar date, found no check-in, and offered CHECK IN — the only button on screen was
   * the one that would damage the record further.
   */
  openShift: {
    id: string;
    workDate: string;
    firstIn: string;
    workedMinutes: number;
  } | null;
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
  /** 0040 — whether the fence applies, and whether the gate records this person. */
  requireLocationPunch?: boolean;
  requireQrPunch?: boolean;
  /** 0044 — with Card scan, their own Check In works too ("Card or phone"). */
  phoneWithCard?: boolean;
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
  const { data, error, loading, reload } = useApi<Attendance>("/me/attendance", {
    // The punch card must never paint yesterday's state under a live button — see useApi.
    allowStale: false,
  });
  const live = useApi<Rules>("/me/rules");

  // A leave decision lands here, which is where its notification says to look.
  useLiveReload(reload, ["leave", "attendance"]);

  const [leaveOpen, setLeaveOpen] = useState(false);
  /**
   * The line above the card after something happened, and HOW it happened. A punch held
   * on the phone and a leave request sent are successes and read in the success tone;
   * only a punch recorded outside the office area is a warning. They all used to wear
   * the amber band, so "saved, nothing to do" looked like something had gone wrong.
   */
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "warn" } | null>(null);

  /**
   * THE RULES, WITH A FALLBACK — and the fallback is what makes an offline punch correct
   * rather than merely accepted.
   *
   * Three things on this screen come from `/me/rules`: the half-day cutoff (which decides
   * whether the card demands a reason before it will check somebody in), the geofence, and
   * whether a face is required. With no network the read fails and all three go null —
   * which reads as "not late, no fence, no camera". Online that is harmless because the
   * server refuses a reasonless late check-in and the card asks then; offline the refusal
   * would arrive hours later, during a drain, with nobody left to answer it.
   *
   * So the last known copy is written on every success and read whenever the live one is
   * missing. See lib/lastKnown.ts for why this is deliberately not a general cache.
   */
  /*
   * READ ONCE, INTO STATE, rather than calling `recall` inline. It parses JSON and returns
   * a fresh object every call, so an inline read would hand the geofence effect below a
   * new `fence` identity on every render and restart `watchPosition` in a loop.
   */
  const [storedRules] = useState(() => recall<Rules>("me.rules"));
  const rulesData = live.data ?? storedRules;
  /**
   * Recorded at the gate (0040): no button here, and no fence or camera either — unless
   * the company lets them use the card OR the phone (0044), when this page works as for
   * anyone else and only adds a line saying the card is there too.
   */
  const cardToo = rulesData?.requireQrPunch === true && rulesData.phoneWithCard === true;
  const scanOnly = rulesData?.requireQrPunch === true && !cardToo;
  useEffect(() => {
    if (live.data) remember("me.rules", live.data);
  }, [live.data]);

  /** Punches this device is holding, and the ones it has given up on. */
  const [queued, setQueued] = useState<QueuedPunch[]>([]);
  const [failed, setFailed] = useState<QueuedPunch[]>([]);

  /**
   * Drain on mount and keep draining, then mirror the queue into state.
   *
   * The refresh is subscribed rather than polled: `punchOutbox` fires on every change, so
   * the count under the button drops the moment a punch is delivered rather than at the
   * next tick of a timer.
   */
  useEffect(() => {
    const refresh = () => {
      void pendingPunches().then(setQueued);
      void permanentlyFailed().then(setFailed);
    };
    refresh();
    const unsubscribe = subscribe(refresh);
    const stop = startDraining();
    return () => {
      unsubscribe();
      stop();
    };
  }, []);

  /*
   * A delivered punch is not in `/me/attendance` until the page asks again. Without this
   * the card would keep saying "Not started" for a punch that reached the server thirty
   * seconds ago, which is exactly the state that makes somebody punch a second time.
   */
  const queuedCount = queued.length;
  /*
   * NOT ON THE FIRST RUN. The queue starts empty because nothing has been read yet, not
   * because a punch was just delivered — and `useApi` is already fetching the day. Firing
   * here too evicted that answer and asked twice on every open of the punch screen.
   */
  const queueSeen = useRef(false);
  useEffect(() => {
    if (!queueSeen.current) {
      queueSeen.current = true;
      return;
    }
    if (queuedCount === 0) reload();
    // Keyed on the COUNT alone: the question is "did the queue just empty", and a
    // dependency on `reload` would re-run this whenever the page re-rendered.
  }, [queuedCount]);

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
    required: rulesData?.requireFacePunch,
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
  // No fence to watch when the rules do not apply one, or when the gate records them.
  const fence =
    rulesData?.requireLocationPunch === false || scanOnly ? undefined : rulesData?.geofence;
  /**
   * Why there is no fix, when there is none — so the card can say "location is blocked"
   * instead of "Locating…" forever. The watch used to swallow its errors, and somebody
   * who had refused the permission once was shown a GPS search that could never end,
   * and learned the real reason only by pressing CHECK IN.
   */
  const [fixProblem, setFixProblem] = useState<string | null>(null);
  /**
   * The watch's latest fix, kept for the punch itself.
   *
   * The watch below already holds a high-accuracy position from moments ago. Asking the
   * browser for a fresh one at the tap repeats that work — and on some phones (Safari in
   * particular) `maximumAge` is not honoured, so the punch waited seconds for a fix the page
   * had the whole time. A ref, because the punch reads it once and nothing renders from it.
   */
  const lastFix = useRef<GeolocationPosition | null>(null);
  useEffect(() => {
    if (!fence) return;
    if (!("geolocation" in navigator)) {
      setFixProblem("This browser cannot report a location, so the distance cannot be shown.");
      return;
    }
    const id = navigator.geolocation.watchPosition(
      (position) => {
        lastFix.current = position;
        setFixProblem(null);
        setFix({
          accuracy: position.coords.accuracy,
          distance: haversineMetres(
            { lat: position.coords.latitude, lng: position.coords.longitude },
            { lat: fence.lat, lng: fence.lng },
          ),
        });
      },
      (failure) => {
        // 1 is PERMISSION_DENIED; 2 and 3 are "no fix" and "timed out", which a later
        // reading may still cure. Punching still goes through the permission guard, which
        // is where the way to the browser's switch is shown.
        setFixProblem(
          failure.code === 1
            ? "Location is blocked for this site. Allow it in your browser settings, or press CHECK IN for the steps."
            : "Your phone cannot get a location fix right now. It keeps trying.",
        );
      },
      { enableHighAccuracy: true, maximumAge: 30_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [fence]);

  const today = (data?.rows ?? []).find((row) => row.workDate === data?.today);

  /**
   * A shift that started BEFORE today and has not been closed.
   *
   * Null on every ordinary day, including one somebody is in the middle of — `openShift`
   * is today's row then, and today's row is what the card already shows. This is only the
   * overnight case, and it is the whole of what the card needs to know about it.
   */
  const overnight =
    data?.openShift && data.openShift.workDate !== data.today ? data.openShift : null;

  /**
   * "yesterday" for a shift that started one day back, and the date itself for anything
   * older. A person reading this at 00:40 is thinking in nights rather than in dates, and
   * "Working since yesterday, 21:00" is the sentence that matches what happened.
   */
  const overnightLabel = (() => {
    if (!overnight || !data) return null;
    const started = new Date(`${overnight.workDate}T00:00:00Z`).getTime();
    const now = new Date(`${data.today}T00:00:00Z`).getTime();
    const daysBack = Math.round((now - started) / 86_400_000);
    return daysBack === 1 ? "yesterday," : `${overnight.workDate},`;
  })();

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
    /*
     * THE WATCH'S FIX WHEN IT IS FRESH — the same 30-second window `currentPosition`
     * already accepts, read from the page instead of asked of the browser again. A
     * position the watch produced proves the permission is granted, so the guard has
     * nothing to add; without a fresh one, everything below runs exactly as before.
     */
    const watched = lastFix.current;
    const position =
      watched && Date.now() - watched.timestamp < 30_000
        ? watched
        : await permission.guard("location", () => currentPosition());

    /**
     * The face check sits BETWEEN the location fix and the punch.
     *
     * That order matters: a person who is out of range should be told so by the
     * geofence rather than after holding still for a camera, and the photo the scanner
     * captures belongs to a punch that is actually going to be attempted.
     *
     * When the rule is off, `guard` calls straight through and none of this runs.
     */
    /*
     * Filled in by the callback below — and ONLY by it. Two paths resolve the guard
     * without ever running it: a face rule with nothing enrolled yet (the gate explains
     * and sends them to their profile), and a scan the server refused (the scanner shows
     * the verdict and settles). Both used to fall through to the code after the guard,
     * which read a result that did not exist and threw a second, generic error dialog on
     * top of the one that had already explained everything.
     */
    const outcome: {
      result: {
        geofence: { flagged: boolean; distance: number | null };
        identified: { name: string; similarity: number } | null;
      } | null;
    } = { result: null };

    /** True when the punch went to the device's queue instead of to the server. */
    let queuedOffline = false;

    await face.guard(direction, async ({ face: verdict, photo }) => {
      /*
       * FIXED HERE, AT THE TAP, and carried unchanged however long delivery takes.
       *
       * The id is what makes a replay safe — `client_event_id` is UNIQUE on `punches`, so
       * the same punch arriving twice is discarded by the database rather than doubling
       * somebody's day. The timestamp is what makes a late delivery CORRECT: the server
       * derives the work date from it, so a punch made at 08:55 in a dead spot and
       * delivered at 18:00 still belongs to the morning.
       */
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

      try {
        outcome.result = await authedFetch<{
          geofence: { flagged: boolean; distance: number | null };
          identified: { name: string; similarity: number } | null;
        }>(`/attendance/check-${direction}`, {
          method: "POST",
          body: {
            photoKey,
            coords,
            clientEventId,
            punchedAt,
            /*
             * Sent WITH the punch, never after it. The reason is durable exactly as the
             * punch is — one request, one outbox row — so a connection that dies between
             * them cannot leave a half day with nothing said about it.
             */
            ...(lateReason ? { lateReason } : {}),
            ...(faceVerdict ? { face: faceVerdict } : {}),
          },
        });
        /*
         * RE-READ THE DAY NOW, not after the result screen closes. The scanner holds its
         * outcome for five seconds, and the card underneath used to stay on the old state
         * for all of them; started here, the new day has usually arrived by the time the
         * person looks at the card again.
         */
        reload();
      } catch (err) {
        /*
         * THE PUNCH NEVER REACHED THE SERVER — so it is kept, not lost.
         *
         * This is invariant 3 on the side that always needed it. Everything required to
         * deliver it later was gathered above and none of it can be re-derived at drain
         * time: the moment, the position, the face descriptor, and the reason they gave
         * for being late. See lib/punchOutbox.ts.
         *
         * ONLY an unreachable server takes this path. A refusal — out of the geofence in
         * strict mode, a face that did not match, a missing late reason — is a real answer
         * and must still be thrown, so the card can show it and the person can act on it.
         * Queueing a punch the server has already rejected would be a lie told twice.
         */
        const me = currentUserId();
        if (!isOfflineError(err) || !me) throw err;

        await enqueue({
          clientEventId,
          userId: me,
          direction,
          punchedAt,
          coords,
          ...(lateReason ? { lateReason } : {}),
          ...(faceVerdict ? { face: faceVerdict } : {}),
          // Whichever half of the two-request upload survived: the key if storage took
          // it, otherwise the bytes themselves, to be uploaded on the way out.
          photoKey,
          photo: photoKey ? null : (photo ?? null),
        });

        queuedOffline = true;
        // Nothing was measured server-side, so nothing is claimed. The card reads this
        // for its banner and shows the queued message below instead of a distance.
        outcome.result = { geofence: { flagged: false, distance: null }, identified: null };
      }

      // Handed back so the scanner's result can name the person attendance was
      // actually recorded against, rather than assuming it was whoever is signed in.
      return { identified: outcome.result.identified };
    });

    // The guard resolved without a punch — see `outcome`. Whatever happened has been
    // shown already; there is nothing here to add to it.
    const result = outcome.result;
    if (!result) return;

    setFix({
      distance: result.geofence.distance,
      accuracy: position.coords.accuracy,
    });

    /*
     * QUEUED IS A SUCCESS, AND HAS TO READ AS ONE.
     *
     * The person tapped the button and their attendance IS recorded — on this phone, with
     * the right time on it, and it will reach the server by itself. Saying anything
     * hedged here is how somebody decides it did not work and punches again when the
     * signal returns, or worse, goes to find a supervisor. What it must NOT do is claim
     * the server has it: the sentence says where it is and what happens next.
     */
    setNotice(
      queuedOffline
        ? {
            tone: "ok",
            text: "Saved on this phone — no connection right now. It will be sent automatically when you are back online. You do not need to punch again.",
          }
        : // Recorded-but-flagged is NOT an error and must not read as one: the punch is
          // saved. Saying so plainly beats letting someone punch again because they think
          // it failed.
          result.geofence.flagged
          ? {
              tone: "warn",
              text: `Recorded, but you were about ${result.geofence.distance} m from the office. Your employer will see that.`,
            }
          : null,
    );

    // The day was already re-read the moment the server accepted the punch (above). A
    // queued punch has nothing new to read back — the connection is still down.
  }

  /*
   * NOTHING IS CLAIMED BEFORE THE DAY IS KNOWN. Without this the card rendered "Not
   * started" with CHECK IN live for as long as the first request took — on a slow
   * connection, long enough for somebody who checked in at nine to press it again. The
   * skeleton is the card's own height, so the page does not reshape when the answer lands.
   */
  if (loading && !data) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-64 w-full rounded-card" />
        <Skeleton className="h-40 w-full rounded-card" />
        <span role="status" className="sr-only">
          Loading your day…
        </span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && <ErrorNote message={error} onRetry={reload} retrying={loading} />}

      {notice && (
        <p
          role="status"
          className={`border-l-4 px-4 py-3 text-body ${
            notice.tone === "ok"
              ? "border-present bg-present-soft/18 text-present"
              : "border-warn bg-warn-soft/18 text-warn"
          }`}
        >
          {notice.text}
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

      {scanOnly ? (
        <ScanOnlyCard
          liveStatus={overnight ? "live" : asLiveStatus(today?.liveStatus)}
          firstIn={
            overnight
              ? new Date(overnight.firstIn)
              : today?.firstIn
                ? new Date(today.firstIn)
                : null
          }
          lastOut={overnight ? null : today?.lastOut ? new Date(today.lastOut) : null}
          workedMinutes={overnight ? overnight.workedMinutes : (today?.workedMinutes ?? 0)}
          timezone={rulesData?.timezone ?? data?.timezone ?? null}
          shiftStartedOn={overnightLabel}
        />
      ) : (
        <PunchCard
          /*
           * THE OPEN SHIFT WINS OVER TODAY'S ROW, and only ever differs from it after
           * midnight on a night shift. Without this the card is fed an empty day at 00:40
           * and offers CHECK IN to somebody who has been at work since nine — which starts a
           * second day, leaves the first one open for the night sweep, and costs them the
           * evening they actually worked.
           */
          dayStatus={overnight ? "present" : asDayStatus(today?.dayStatus)}
          liveStatus={overnight ? "live" : asLiveStatus(today?.liveStatus)}
          firstIn={
            overnight
              ? new Date(overnight.firstIn)
              : today?.firstIn
                ? new Date(today.firstIn)
                : null
          }
          lastOut={overnight ? null : today?.lastOut ? new Date(today.lastOut) : null}
          workedMinutes={overnight ? overnight.workedMinutes : (today?.workedMinutes ?? 0)}
          shiftStartedOn={overnightLabel}
          /*
           * What makes an arrival late, from the company's rules rather than this
           * device's idea of the working day. Both fields or neither: a cutoff read in
           * the browser's zone is how somebody two hours ahead gets asked to explain a
           * morning they were early for.
           */
          halfDayAfter={rulesData?.halfDayAfter ?? null}
          timezone={rulesData?.timezone ?? data?.timezone ?? null}
          lateReason={today?.lateReason?.text ?? null}
          onPunch={punch}
          /*
           * The amber line under the button. This prop and its markup have existed since the
           * card was built — /preview even has a case for it — and nothing has ever passed a
           * real number, because until now no punch was ever held on the device.
           */
          pendingCount={queued.length}
        />
      )}

      {/*
        A PUNCH THAT COULD NOT BE DELIVERED, AND WILL NOT BE.

        The queue gives up on two things: a punch older than the server's 24-hour clock
        window, and one the server refused outright on replay. Both are somebody's pay, so
        neither is ever dropped silently — the whole point of holding it on the device was
        that it must not vanish, and vanishing a day later would be the same failure with
        a delay on it. It says what to do (tell your employer) and stays until acknowledged.
      */}
      {failed.map((entry) => (
        <div
          key={entry.clientEventId}
          role="alert"
          className="border-l-4 border-leave bg-leave-soft/18 px-4 py-3"
        >
          <p className="text-body text-leave">
            A check-{entry.direction} from{" "}
            {new Date(entry.punchedAt).toLocaleString()} could not be recorded.{" "}
            {entry.failedReason}
          </p>
          <p className="mt-1 text-label text-ink3">
            Tell your employer — they can add it for you. This message will not come back
            once you dismiss it.
          </p>
          <Button
            variant="secondary"
            className="mt-3"
            onClick={() => void discard(entry.clientEventId)}
          >
            I have told them
          </Button>
        </div>
      ))}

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
      {rulesData?.requireFacePunch === true && (
        <p className="text-label text-ink3">
          {face.enrolled
            ? "This company checks your face when you punch. The check runs on this device."
            : "This company checks your face when you punch. Set your profile photo first — that is what it matches against."}
        </p>
      )}
      {rulesData?.requireFacePunch === false && !scanOnly && (
        <p className="text-label text-ink3">
          {rulesData.requireLocationPunch === false
            ? "One tap records your attendance — no camera, and no location check."
            : "One tap records your attendance — no camera. Your location is still checked against the office area."}
        </p>
      )}

      {cardToo && (
        <p className="text-label text-ink3">
          No phone with you? Your ID card works too — have it scanned at the gate instead.
        </p>
      )}

      {face.overlay}

      {fence && (
        <GeofenceCard
          officeName={fence.label}
          radiusMetres={fence.radiusM}
          distanceMetres={fix.distance}
          accuracyMetres={fix.accuracy}
          strict={fence.strict}
          unavailable={fixProblem}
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
        // The company's today, not this phone's: between midnight and 05:30 IST a
        // browser's UTC date is still yesterday.
        today={data?.today ?? new Date().toISOString().slice(0, 10)}
        onClose={() => setLeaveOpen(false)}
        onSent={() => {
          setLeaveOpen(false);
          setNotice({ tone: "ok", text: "Leave requested. Your employer will decide." });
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
  today,
  onClose,
  onSent,
}: {
  open: boolean;
  /** The company's local date, from the server. */
  today: string;
  onClose: () => void;
  onSent: () => void;
}) {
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

  // The product's one field skin, hover and focus ring included.
  const field = CONTROL;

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

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { authedFetch } from "../../lib/useApi";
import { recall, remember } from "../../lib/lastKnown";
import { prefetchFaceEngine, type FaceVerdict } from "../../lib/face";
import { useOptionalPermission } from "../ui/PermissionDialog";
import { PermissionBlockedError } from "../../lib/permissions";
import type { ScanResult } from "./FaceScanner";

/**
 * CLIENT-ONLY, and that is load-bearing rather than an optimisation.
 *
 * The scanner pulls in the face engine, whose package resolves to a Node build
 * requiring the native `@tensorflow/tfjs-node` addon when the SERVER bundle asks for
 * it — which fails the build. `ssr: false` keeps the whole subtree out of the server
 * bundle, so only the browser condition is ever resolved.
 *
 * It also means the camera UI is never part of the server-rendered HTML, which is
 * correct anyway: there is no camera on the server.
 */
const FaceScanner = dynamic(
  () => import("./FaceScanner").then((m) => m.FaceScanner),
  { ssr: false },
);

/**
 * The gate a punch passes through when the company requires a face.
 *
 * THE ORDER, which is the whole point of this file:
 *
 *   0. Does this company check faces at all? In 'location' mode it does not, and the
 *      gate is a pass-through — the punch is the button press and the geofence. Every
 *      step below is skipped, including the ~10 MB engine download, which is why this
 *      is a mode and not a checkbox the scanner consults halfway through.
 *   1. Is there a photo on file at all? If not, say so and send them to their profile
 *      to take one. Attendance does not enrol people any more — that moved to the
 *      profile, where the photo can be looked at, retaken, and replaced under an
 *      owner's approval. A camera that appears mid-punch and quietly binds whatever it
 *      sees to your account is the wrong place to be making that decision.
 *   2. Scan, check liveness, compare against the photo, and only then punch.
 *   3. Hold the outcome on screen until the person dismisses it.
 *
 * Written as a hook returning an element rather than a wrapper component: the punch it
 * gates is triggered from inside PunchCard's own state machine, and lifting that into
 * a render-prop tree would have meant threading the punch callback through three
 * components that have no business knowing about cameras.
 */

interface FaceState {
  enrolled: boolean;
  descriptor: number[] | null;
  /** A photo uploaded from the gallery is waiting for the owner (0043). */
  uploadPending?: boolean;
  person: {
    name: string;
    employeeCode: string | null;
    department: string | null;
  } | null;
}

/** What came back from the punch, so the overlay can name the person and the time. */
interface PunchOutcome {
  identified?: { name: string; similarity: number } | null;
}

function nowLocal(): string {
  return new Date().toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

export interface FaceGate {
  /** Rendered by the caller; null when no camera is open. */
  overlay: React.ReactNode;
  /**
   * Wraps a punch.
   *
   * Resolves once the punch has run AND the person has seen the outcome — the result
   * is held on screen rather than the dialog vanishing the instant the request
   * returns. The caller's own success handling therefore runs after the person has
   * already been told, which is the right order for a page that then refreshes.
   */
  guard: (
    direction: "in" | "out",
    run: (evidence: {
      face?: FaceVerdict;
      photo?: Blob | null;
    }) => Promise<PunchOutcome | void>,
  ) => Promise<void>;
  /** Whether this device has a template to compare against. */
  enrolled: boolean;
  ready: boolean;
  /** Set when a punch was refused for want of a photo — rendered by the page. */
  blocked: string | null;
}

export function useFaceGate(options: {
  /**
   * The company's attendance mode, from /me/rules or /owner/rules.
   *
   *   true       'face' — scan, compare, then punch.
   *   false      'location' — one tap and the geofence. NOTHING here runs: no template
   *              lookup, no camera, and above all no face engine, which is ~10 MB of
   *              weights this device would otherwise fetch and warm up for a check the
   *              owner has switched off.
   *   undefined  The rules have not arrived yet. Not treated as either one — see
   *              `guard`, which resolves it on demand rather than guessing. Guessing
   *              'face' would open a camera a location-only company never asked for;
   *              guessing 'location' would skip a check a face company requires.
   */
  required: boolean | undefined;
  /**
   * Where "set your photo" lives for this console — /owner/profile or
   * /employee/profile. Typed as a Route so a path that does not exist is a build
   * failure rather than a dead end somebody finds by being unable to punch.
   */
  profileHref: Route;
}): FaceGate {
  const { required, profileHref } = options;
  const router = useRouter();

  /**
   * The camera's second ask. Optional so /preview, which has no provider, still renders.
   *
   * Consulted at the LAST possible moment — see `guard` — because in 'location' mode there
   * is no camera in this flow at all, and a company that has switched face checks off must
   * never be shown a dialog about a permission its punch does not use.
   */
  const permission = useOptionalPermission();

  const [state, setState] = useState<FaceState | null>(null);
  const [mode, setMode] = useState<"verify" | null>(null);
  const [direction, setDirection] = useState<"in" | "out">("in");
  /** Non-null once the punch has returned. The overlay stays up while it is set. */
  const [result, setResult] = useState<ScanResult | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);

  /**
   * The punch waiting on the camera.
   *
   * A ref rather than state: the scanner's callbacks fire from a detection loop, and a
   * stale closure over the pending action would run the wrong punch — or none.
   */
  const pending = useRef<{
    run: (evidence: {
      face?: FaceVerdict;
      photo?: Blob | null;
    }) => Promise<PunchOutcome | void>;
    resolve: () => void;
    reject: (reason: Error) => void;
  } | null>(null);

  /**
   * The enrolment lookup, shared by the eager path and the on-demand one.
   *
   * A ref alongside the state because `guard` needs the ANSWER, not a re-render: it is
   * called from PunchCard's state machine and has to decide what to do with the result
   * in the same turn. Reading `state` there would see whatever was current when the
   * callback was created.
   *
   * At most one request in flight. Both callers can race — the effect firing as
   * somebody taps Check In — and two lookups would be one wasted round trip on the
   * slowest connection in the building.
   */
  const known = useRef<FaceState | null>(null);
  const inFlight = useRef<Promise<FaceState | null> | null>(null);

  const loadFace = useCallback((): Promise<FaceState | null> => {
    if (known.current) return Promise.resolve(known.current);
    inFlight.current ??= authedFetch<{
      enrolled: boolean;
      descriptor: number[] | null;
      person: FaceState["person"];
      photoRequest?: { status: string; kind?: "upload" | "live" } | null;
    }>("/me/face")
      .then((response) => {
        const next: FaceState = {
          enrolled: response.enrolled,
          descriptor: response.descriptor,
          person: response.person,
          uploadPending:
            response.photoRequest?.status === "pending" &&
            response.photoRequest.kind === "upload",
        };
        known.current = next;
        setState(next);
        /*
         * KEPT, so the scan still runs with no network.
         *
         * The models are already cached by the service worker, so the only thing standing
         * between an offline device and a real face check was this reference template.
         * Without it an offline punch is queued with NO face evidence at all — and a
         * company that requires one gets a punch it will refuse hours later, during a
         * drain, with nobody left to re-scan. Cached, the check happens on the device at
         * the moment of the punch exactly as it does online, and the descriptor travels
         * with the queued punch for the server to verify when it arrives.
         *
         * Cleared on sign-out with everything else in lastKnown, which matters more here
         * than anywhere else it is used: this is a biometric template on a handset that
         * is very often shared.
         */
        remember("me.face", next);
        return next;
      })
      .catch(() => {
        /*
         * Offline, or the route is unreachable. NOT cached as "no photo" — that answer
         * would be wrong for anyone who is enrolled, and caching it would keep them out
         * of the scanner for the rest of the session.
         *
         * The last known template is used when there is one, which is what lets somebody
         * who has opened the app before punch with a real face check in a dead spot.
         * Falling back to null when there is not leaves the previous behaviour intact:
         * `guard` punches and leaves the decision to the server, which holds the template.
         */
        const remembered = recall<FaceState>("me.face");
        if (remembered) {
          known.current = remembered;
          setState(remembered);
        }
        return remembered;
      })
      .finally(() => {
        inFlight.current = null;
      });
    return inFlight.current;
  }, []);

  /*
   * FETCHED EAGERLY ONLY IN 'face' MODE.
   *
   * It used to run unconditionally, on the reasoning that the server refuses a punch
   * from anyone with a face on file whatever the company rule says. That is no longer
   * true: the owner's mode now decides, so in 'location' mode there is nothing here to
   * find out and this is one request and ~10 MB of model weights that should never
   * leave the ground.
   *
   * While the mode is still unknown this also stays put. It costs nothing — `guard`
   * fetches on demand if somebody manages to tap inside that window — and starting a
   * request we may be about to learn is pointless is how the location-only path ends up
   * paying the face path's bill anyway.
   */
  useEffect(() => {
    if (required !== true) return;
    let cancelled = false;

    void loadFace().then((found) => {
      /*
       * START DOWNLOADING THE MODELS NOW.
       *
       * Roughly ten megabytes of weights have to be fetched, decoded and warmed up
       * before a scan can begin, and all of it used to happen after the punch button
       * was pressed — the camera dialog sat on "Loading the face models…" for seconds,
       * at the one moment somebody is in a hurry. Doing it here spends that time while
       * they are still reading the page.
       *
       * Only for people who are enrolled: anyone else is sent to their profile to take
       * a photo and would be downloading an engine this screen never opens.
       */
      if (!cancelled && found?.enrolled) {
        prefetchFaceEngine();
        /*
         * AND THE SCANNER'S OWN CODE. It is a `dynamic` import, so its chunk used to be
         * requested only when the overlay first rendered — after the tap, on the phone's
         * connection, with the person already waiting. Requesting the same module here puts
         * it in the browser's module cache, and `dynamic` then resolves it at once.
         */
        void import("./FaceScanner").catch(() => {});
      }
    });

    return () => {
      cancelled = true;
    };
  }, [required, loadFace]);

  /**
   * Closes the overlay and releases the caller.
   *
   * Deliberately NOT called the moment the punch returns — see `finish`. This runs
   * when the person has actually dismissed the outcome, so the page underneath only
   * refreshes once they have finished reading it.
   */
  const settle = useCallback((error?: Error) => {
    const job = pending.current;
    pending.current = null;
    setMode(null);
    setResult(null);
    if (!job) return;
    if (error) job.reject(error);
    else job.resolve();
  }, []);

  /**
   * Shows the outcome and HOLDS. The overlay stays up; `settle` happens later, from
   * the Done button or the five-second timer, whichever comes first.
   */
  const finish = useCallback((outcome: ScanResult) => setResult(outcome), []);

  const guard = useCallback<FaceGate["guard"]>(
    async (which, run) => {
      /*
       * ATTENDANCE WITHOUT A FACE — the whole of it, right here.
       *
       * The owner has set the company to 'location', so a punch is the button that was
       * just pressed plus the geofence the caller already checked. No camera opens, no
       * template is fetched, no model is loaded. This is the first branch deliberately:
       * everything below it is machinery for a check this company does not perform.
       */
      if (required === false) {
        await run({});
        return;
      }

      /*
       * Mode known to be 'face', or not known yet. Either way the next question is
       * whether this person has a photo on file, and `loadFace` answers it from the ref
       * when the effect above already asked — so this is a round trip only in the window
       * before the rules arrive.
       */
      const found = await loadFace();

      /*
       * Could not find out whether this person is enrolled — offline, or /me/face is
       * unreachable. Punch anyway and let the SERVER decide: it holds the template and
       * is the only side whose answer counts. Blocking here would turn a failed status
       * lookup into an inability to clock in, which is exactly backwards.
       */
      if (!found) {
        await run({});
        return;
      }

      /*
       * ENROLLED -> SCAN. The server refuses an unaccompanied punch from anyone with a
       * face on file IN THIS MODE, so skipping the scanner here would produce a 428 the
       * person can do nothing about.
       */
      if (found.enrolled && found.descriptor) {
        setBlocked(null);

        /*
         * THE CAMERA IS CLEARED BEFORE THE SCANNER OPENS, not by it.
         *
         * A camera somebody blocked by accident makes the scanner a dialog that loads an
         * engine, warms it up, and then says "permission was refused" — the person watches
         * a progress state for several seconds to be told the thing could never have
         * worked. Asking here means the recovery dialog is the FIRST thing they see, and a
         * permission they then allow leads straight into a scan.
         *
         * It only ever interrupts on a standing of 'denied' — a first-time punch still gets
         * the browser's own prompt from inside the scanner, where the video is already on
         * screen to explain what is being asked for.
         */
        if (permission && !(await permission.ensure("camera"))) {
          throw new PermissionBlockedError("camera");
        }

        return new Promise<void>((resolve, reject) => {
          pending.current = { run, resolve, reject };
          setDirection(which);
          setMode("verify");
        });
      }

      /*
       * NO PHOTO YET, and the company requires one.
       *
       * Said on the page they are already looking at, then moved to the one that can
       * fix it. Opening a camera here instead would enrol whoever happened to be in
       * front of the lens, with no chance to look at the result — and this is the
       * image every future punch is judged against.
       */
      if (required) {
        /*
         * Somebody whose uploaded photo is still with the owner has done what they were
         * told — so they are told where it stands, and that a camera photo works today.
         */
        setBlocked(
          found.uploadPending
            ? "Your uploaded photo is waiting for your employer to approve it. To check in now, take a photo with the camera on your profile — taking you there."
            : "Your profile picture is not set. Attendance needs a photo to match against — taking you to your profile now.",
        );
        // Long enough to read the sentence before the page changes under them.
        setTimeout(() => router.push(profileHref), 1600);
        return;
      }

      /*
       * No photo, and the mode is still unknown — the rules request has not landed.
       * Punch and let the server rule on it: if the company turns out to require a
       * face it answers 428 with the sentence that explains what to do, which is
       * better than this device inventing a policy it has not been told.
       */
      await run({});
    },
    [required, loadFace, router, profileHref, permission],
  );

  const onVerified = useCallback(
    async (verdict: FaceVerdict, snapshot: Blob | null) => {
      const job = pending.current;
      try {
        const outcome = await job?.run({ face: verdict, photo: snapshot });

        finish({
          tone: "success",
          // The name comes from the SERVER's identification, not this device's guess —
          // it is the name attendance was actually recorded against.
          title: outcome?.identified?.name ?? "Attendance recorded",
          subtitle: `${direction === "in" ? "Checked in" : "Checked out"} at ${nowLocal()}.`,
        });
      } catch (err) {
        /*
         * The server may reject a face this device was happy with — it searches the
         * whole roster and applies a stricter threshold, so it can refuse as
         * unrecognised or as too close a match to two people. Its message is the one
         * worth showing, so it is passed through rather than replaced.
         */
        finish({
          tone: "error",
          title: "Not recorded",
          subtitle: err instanceof Error ? err.message : "Could not record that.",
        });
      }
    },
    [direction, finish],
  );

  return {
    enrolled: state?.enrolled ?? false,
    // 'location' mode is ready the moment it is known: there is nothing to load.
    ready: required === false || state !== null,
    blocked,
    guard,
    overlay:
      mode === null ? null : (
        <FaceScanner
          mode="verify"
          direction={direction}
          enrolled={state?.descriptor ?? null}
          person={state?.person ?? null}
          result={result}
          onVerified={(verdict, shot) => void onVerified(verdict, shot)}
          onCancel={() =>
            settle(new Error("Face check cancelled, so nothing was recorded."))
          }
          /*
           * Dismissing the RESULT is not an error, whatever the outcome was — the
           * punch has already happened (or already failed and been explained on
           * screen). Rejecting here would make the page show the same message a
           * second time as a red banner.
           */
          onDone={() => settle()}
        />
      ),
  };
}

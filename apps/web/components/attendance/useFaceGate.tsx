"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import { authedFetch } from "../../lib/useApi";
import { prefetchFaceEngine, type FaceVerdict } from "../../lib/face";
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
  required: boolean;
  /**
   * Where "set your photo" lives for this console — /owner/profile or
   * /employee/profile. Typed as a Route so a path that does not exist is a build
   * failure rather than a dead end somebody finds by being unable to punch.
   */
  profileHref: Route;
}): FaceGate {
  const { required, profileHref } = options;
  const router = useRouter();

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

  /*
   * FETCHED ALWAYS, not only when the company rule is on.
   *
   * The server now refuses a punch from anyone who has a face on file and did not
   * send one — that requirement follows the PERSON, not the company setting, because
   * a protection an owner can switch off by never visiting a settings page is not a
   * protection. So the client has to know whether this person is enrolled before it
   * can punch, whatever the rule says.
   */
  useEffect(() => {
    let cancelled = false;

    void authedFetch<{
      enrolled: boolean;
      descriptor: number[] | null;
      person: FaceState["person"];
    }>("/me/face")
      .then((response) => {
        if (!cancelled) {
          setState({
            enrolled: response.enrolled,
            descriptor: response.descriptor,
            person: response.person,
          });

          /*
           * START DOWNLOADING THE MODELS NOW.
           *
           * Roughly ten megabytes of weights have to be fetched, decoded and warmed up
           * before a scan can begin, and all of it used to happen after the punch
           * button was pressed — the camera dialog sat on "Loading the face models…"
           * for seconds, at the one moment somebody is in a hurry. Doing it here spends
           * that time while they are still reading the page.
           *
           * Only for people who are enrolled: anyone else is sent to their profile to
           * take a photo and would be downloading an engine this screen never opens.
           */
          if (response.enrolled) prefetchFaceEngine();
        }
      })
      .catch(() => {
        // Offline, or the route is unreachable. Treated as "no photo", which sends the
        // person to a page that will tell them the truth rather than opening a camera
        // with nothing to compare against.
        if (!cancelled) setState({ enrolled: false, descriptor: null, person: null });
      });

    return () => {
      cancelled = true;
    };
  }, []);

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
       * Could not find out whether this person is enrolled — offline, or /me/face is
       * unreachable. Punch anyway and let the SERVER decide: it holds the template and
       * is the only side whose answer counts. Blocking here would turn a failed status
       * lookup into an inability to clock in, which is exactly backwards.
       */
      if (!state) {
        await run({});
        return;
      }

      /*
       * ENROLLED -> SCAN, always. Not conditional on the company rule: the server
       * refuses an unaccompanied punch from anyone with a face on file, so skipping
       * the scanner here would produce a 428 the person can do nothing about.
       */
      if (state.enrolled && state.descriptor) {
        setBlocked(null);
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
        setBlocked(
          "Your profile picture is not set. Attendance needs a photo to match against — taking you to your profile now.",
        );
        // Long enough to read the sentence before the page changes under them.
        setTimeout(() => router.push(profileHref), 1600);
        return;
      }

      // Not enrolled and not required: attendance without a face, as before.
      await run({});
    },
    [required, state, router, profileHref],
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
    ready: !required || state !== null,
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

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  createBlinkDetector,
  eyeOpenness,
  faceTriangulation,
  judgeLiveness,
  verify,
  type FaceReading,
  type FaceVerdict,
} from "../../lib/face";
import { useFaceCamera, type Frame, type FrameOutcome } from "./useFaceCamera";
import { useOptionalPermission } from "../ui/PermissionDialog";
import {
  CornerBrackets,
  GreetingPill,
  HudTitle,
  LivePill,
  ResultWash,
  ScanBar,
  paintMesh,
  type ScanStage,
} from "./FaceHud";

/**
 * The scanner.
 *
 * TWO MODES, one component. Enrolling captures a descriptor to store; verifying
 * compares against one already stored. They share every hard part — the camera, the
 * loop, the liveness gate, the teardown — and splitting them produced two copies of
 * the lifecycle that drifted apart.
 *
 * WHAT THE LOOP ACTUALLY DECIDES, in order, because the phases on screen are a
 * consequence of it rather than a script:
 *
 *   1. Is there exactly one face?              no  -> STANDBY
 *   2. Do both anti-spoof models believe it?   no  -> ALIGNING (or refused outright)
 *   3. Is it borderline?                       yes -> ask for a blink
 *   4. Does it match the stored template?      no  -> keep looking, do not fail
 *   5. Has it done so for five frames running? yes -> commit
 *
 * Step 4 is deliberately not an error. A first frame that fails to match is the normal
 * case — the person is still moving into position — and stopping there would refuse
 * people for standing slightly wrong. It keeps scanning until it matches or the person
 * gives up, which is what a scanner is for.
 */

type Mode = "enrol" | "verify";

/** What the scan came to, held on screen rather than flashed past. */
export interface ScanResult {
  tone: "success" | "error" | "info";
  title: string;
  subtitle: string;
}

export interface FaceScannerProps {
  mode: Mode;
  /** Colours the header and names the action. Check in is navy, check out maroon. */
  direction?: "in" | "out";
  /** The stored descriptor. Required to verify; ignored when enrolling. */
  enrolled?: readonly number[] | null;
  /**
   * The record this face belongs to.
   *
   * Its name is what the greeting uses, so the person sees who the device thinks they
   * are BEFORE anything is recorded — the cheapest possible way to catch being signed
   * in as somebody else.
   */
  person?: {
    name: string;
    employeeCode: string | null;
    department: string | null;
  } | null;
  /**
   * Set once the punch has been recorded (or refused). While this is present the
   * scanner shows the outcome and STAYS OPEN — see RESULT_HOLD_MS.
   */
  result?: ScanResult | null;
  onEnrolled?: (reading: FaceReading, snapshot: Blob | null) => void;
  onVerified?: (verdict: FaceVerdict, snapshot: Blob | null) => void;
  onCancel: () => void;
  /** Dismisses the result. Called by the countdown and by the Done button alike. */
  onDone?: () => void;
}

/**
 * Consecutive good frames before accepting. One lucky frame is not a person.
 *
 * THREE, DOWN FROM FIVE. The streak defends against a single frame that happens to
 * match — a blurred profile caught mid-turn, a reflection — and three consecutive
 * frames rule that out just as well as five, because the failure it guards against is
 * uncorrelated between frames. What five bought instead was roughly a third of a second
 * of standing still after the app already knew the answer, at the front of a queue of
 * people all waiting to do the same thing at 09:00.
 *
 * The check that decides whether attendance is recorded is on the SERVER and is
 * untouched by this. The streak only governs which frame gets submitted to it.
 */
const REQUIRED_STREAK = 3;

/**
 * A match this far above the threshold commits on the second frame instead of the third.
 *
 * The streak exists to rule out a coincidental match, and a coincidence does not score
 * 0.85 against a stored template twice running — at that distance from FACE_MATCH_THRESHOLD
 * the second frame is already confirmation. Borderline scores, which are the ones a
 * near-miss actually produces, still serve the full streak.
 */
const CONFIDENT_MATCH = 0.85;
const CONFIDENT_STREAK = 2;

/**
 * How long the outcome stays on screen after attendance is marked.
 *
 * The camera used to vanish the instant the punch returned, which left the person
 * staring at the page they started on with no idea whether it had worked — the single
 * most common reason somebody punches twice. Five seconds is long enough to read a
 * name and a time, and the Done button means nobody is ever forced to wait it out.
 */
const RESULT_HOLD_MS = 5000;

/** First name only. "Hi Anoop Kumar" reads like a form letter. */
function firstName(full: string): string {
  return full.trim().split(/\s+/)[0] ?? "";
}

export function FaceScanner(props: FaceScannerProps) {
  const {
    mode,
    direction = "in",
    enrolled,
    person,
    result,
    onEnrolled,
    onVerified,
    onCancel,
    onDone,
  } = props;

  const overlay = useRef<HTMLCanvasElement | null>(null);
  const streak = useRef(0);
  const blink = useRef(createBlinkDetector());
  /** Latched: once they have blinked for this scan, they are not asked again. */
  const blinked = useRef(false);
  const finished = useRef(false);

  /**
   * Whether the next frame should pay for an embedding.
   *
   * False until a frame has cleared the anti-spoof gate, because nothing is compared
   * before then — the descriptor computed while somebody is still turning towards the
   * camera is read by nobody. Latched on rather than tracking the live state: once this
   * is a real face, every subsequent frame is a candidate to commit, and flapping the
   * model on and off between frames would cost more than it saved.
   */
  const wantDescriptor = useRef(false);

  const [stage, setStage] = useState<ScanStage>("STANDBY");
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState("Loading the face models…");
  const [greeting, setGreeting] = useState<string | null>(null);
  const [liveScore, setLiveScore] = useState(0);
  const [isLive, setIsLive] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(RESULT_HOLD_MS / 1000);

  const name = person?.name ? firstName(person.name) : null;

  const onFrame = useCallback(
    async ({ reading, human, snapshot }: Frame): Promise<FrameOutcome> => {
      if (finished.current) return "stop";

      paintMesh(overlay.current, reading, faceTriangulation(human));

      if (!reading) {
        streak.current = 0;
        blink.current.reset();
        setProgress(0);
        setIsLive(false);
        setStage("STANDBY");
        setGreeting(null);
        setMessage("No face in view — centre yourself in the frame.");
        return "continue";
      }

      /*
       * A face is present, so from here on the embedding is worth computing. Set before
       * the liveness gate rather than after it: a frame that passes liveness and has no
       * descriptor cannot commit, so waiting for the gate would spend a frame arriving
       * at "matched" with nothing to match.
       */
      wantDescriptor.current = true;

      setLiveScore(Math.min(reading.liveness, reading.antispoof));

      const verdict = judgeLiveness(reading);
      if (verdict === "reject") {
        streak.current = 0;
        blink.current.reset();
        blinked.current = false;
        setProgress(0);
        setIsLive(false);
        setStage("ALIGNING");
        setGreeting(null);
        setMessage("That looks like a photo or a screen. Use your own face.");
        return "continue";
      }

      /*
       * THE MIDDLE BAND. The models are not confident enough on their own, so the
       * person is asked to do something a photograph cannot: blink. A print, a phone
       * screen and a mask all hold their eyes exactly as they were.
       *
       * Only ever a gate on the borderline. A confident frame is never made to jump
       * through it, because ceremony that fires on every scan is ceremony people learn
       * to sit through without reading.
       */
      if (verdict === "blink" && !blinked.current) {
        const opened = blink.current.feed(eyeOpenness(reading.mesh));
        if (opened) {
          blinked.current = true;
        } else {
          setIsLive(false);
          setStage("VERIFYING");
          setGreeting(name ? `Hi ${name} — blink to confirm` : "Blink to confirm");
          setMessage("Blink to confirm you are really there.");
          return "continue";
        }
      }

      setIsLive(true);

      /*
       * A live face, but this frame was read without an embedding — the first one after
       * the descriptor was switched on. There is nothing to compare or store yet, so it
       * advances no streak; the next frame carries one.
       */
      if (reading.descriptor.length === 0) {
        setStage(mode === "enrol" ? "SCANNING" : "MATCHING");
        setGreeting(name ? `Hi ${name} — hold still` : "Hold still");
        setMessage("Hold still.");
        return "continue";
      }

      // ---- enrol -------------------------------------------------------------
      if (mode === "enrol") {
        streak.current += 1;
        setProgress(streak.current / REQUIRED_STREAK);
        setStage("SCANNING");
        setGreeting(name ? `Hi ${name} — hold still` : "Hold still");
        setMessage("Hold still while the photo is taken.");

        if (streak.current >= REQUIRED_STREAK) {
          finished.current = true;
          setStage("VERIFIED");
          setProgress(1);
          const shot = await snapshot();
          onEnrolled?.(reading, shot);
          return "stop";
        }
        return "continue";
      }

      // ---- verify ------------------------------------------------------------
      if (!enrolled || enrolled.length === 0) {
        finished.current = true;
        setStage("REJECTED");
        setMessage("No face is set up for this account yet.");
        return "stop";
      }

      const matched = verify(reading, enrolled);

      if (!matched.matched) {
        /*
         * KEEP SCANNING. Not a failure — the person is probably still turning towards
         * the camera, and the very first frame almost never matches. The message says
         * what is happening so a genuine mismatch is still visible, but the loop does
         * not give up on somebody for standing slightly wrong.
         */
        streak.current = 0;
        setProgress(0);
        setStage("MATCHING");
        setGreeting(null);
        setMessage("Looking for a match — face the camera.");
        return "continue";
      }

      /*
       * A clear match commits a frame sooner — see CONFIDENT_MATCH. The streak is there
       * to rule out one coincidental frame, and a coincidence does not score 0.85 twice
       * running; a borderline score, which is what a near-miss actually produces, still
       * serves the full three.
       */
      const needed =
        matched.similarity >= CONFIDENT_MATCH ? CONFIDENT_STREAK : REQUIRED_STREAK;

      streak.current += 1;
      setProgress(Math.min(1, streak.current / needed));
      setStage("VERIFYING");
      setGreeting(name ? `Hi ${name} — hold still` : "Hold still");
      setMessage("Matched — hold still.");

      if (streak.current >= needed) {
        finished.current = true;
        setStage("VERIFIED");
        setProgress(1);
        // The snapshot handed to THIS frame, not one read back off the hook. Same
        // reason the enrol branch above uses it: `camera` is declared after this
        // callback, so closing over it reads a variable that does not exist yet on the
        // first render — and the frame being committed is the one to photograph.
        const shot = await snapshot();
        onVerified?.(matched, shot);
        return "stop";
      }
      return "continue";
    },
    [enrolled, mode, name, onEnrolled, onVerified],
  );

  const camera = useFaceCamera({
    onFrame,
    needsDescriptor: () => wantDescriptor.current,
  });

  /**
   * The way out of a refused camera, when there is a provider to ask.
   *
   * Optional because this component is also rendered by /preview, which has no console
   * layout around it. Without a provider the refusal still reads as a sentence — it just
   * cannot be fixed from here, which is the previous behaviour rather than a regression.
   */
  const permission = useOptionalPermission();

  /**
   * ASK AGAIN, THEN START THE CAMERA AGAIN.
   *
   * Both halves matter. The dialog can get the permission granted, but this hook's start-up
   * effect deliberately runs once — so nothing would happen until the person closed the
   * scanner and pressed CHECK IN a second time, by which point most people have concluded
   * the app does not work. `retry` is what makes "allow" and "the camera comes on" the same
   * action.
   */
  const fixCamera = async () => {
    if (await permission?.reask("camera")) camera.retry();
  };

  useEffect(() => {
    if (camera.phase === "permission") setMessage("Allow camera access to continue.");
    if (camera.phase === "error" && camera.error) setMessage(camera.error);
  }, [camera.phase, camera.error]);

  /**
   * The result hold.
   *
   * The camera is already stopped by the time a result exists, so this only governs
   * how long the outcome stays readable. It ticks once a second and calls `onDone` at
   * zero — and the Done button calls exactly the same thing, so there is one way out
   * whether the person waits or not.
   */
  useEffect(() => {
    if (!result) return;
    setSecondsLeft(RESULT_HOLD_MS / 1000);

    const tick = setInterval(() => setSecondsLeft((n) => (n > 0 ? n - 1 : 0)), 1000);
    const done = setTimeout(() => onDone?.(), RESULT_HOLD_MS);

    return () => {
      clearInterval(tick);
      clearTimeout(done);
    };
  }, [result, onDone]);

  const title =
    mode === "enrol" ? "Set your photo" : direction === "in" ? "Check In" : "Check Out";
  const busy = camera.phase === "loading" || camera.phase === "permission";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink/70 p-4 sm:items-center">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="my-auto w-full max-w-md overflow-hidden rounded-card border border-line bg-surface shadow-xl"
      >
        {/* ---- header ------------------------------------------------------ */}
        <div
          className={`flex items-center gap-3 px-4 py-3.5 ${
            mode === "enrol"
              ? "bg-gradient-to-r from-brand to-brand-ink"
              : direction === "in"
                ? "bg-gradient-to-r from-checkin to-brand-ink"
                : "bg-gradient-to-r from-checkout to-leave-soft"
          }`}
        >
          <span aria-hidden="true" className="text-lg text-white/90">
            {mode === "enrol" ? "◎" : direction === "in" ? "→]" : "[→"}
          </span>
          <h2 className="flex-1 font-display text-lg font-bold text-white">{title}</h2>
          <button
            type="button"
            onClick={() => {
              camera.stop();
              // Closing after the punch is not a cancellation — it already happened.
              if (result) onDone?.();
              else onCancel();
            }}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded bg-white/20 text-white transition-colors hover:bg-white/30"
          >
            <span aria-hidden="true">✕</span>
          </button>
        </div>

        <div className="p-4">
          {/* ---- the feed -------------------------------------------------- */}
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-card bg-ink">
            <video
              ref={camera.video}
              playsInline
              muted
              // Mirrored — an un-mirrored preview makes people move the wrong way.
              className="h-full w-full scale-x-[-1] object-cover"
            />
            {/* Same mirror as the video, so mesh coordinates line up with the face. */}
            <canvas
              ref={overlay}
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full scale-x-[-1]"
            />

            {!result && (
              <>
                <CornerBrackets />
                <HudTitle />
                <LivePill live={isLive} score={liveScore} />
                {greeting && (
                  <GreetingPill text={greeting} confirmed={stage === "VERIFYING"} />
                )}
                <ScanBar stage={stage} progress={progress} />
              </>
            )}

            {busy && (
              <div className="absolute inset-0 flex items-center justify-center bg-ink/70 px-6 text-center text-body text-white">
                {message}
              </div>
            )}

            {/*
             * THE RESULT SITS OVER THE FRAME IT WAS DECIDED ON.
             *
             * The camera is already stopped — the last frame stays painted, so the face
             * that was matched is still visible under the wash. That is what makes the
             * name read as a statement about the person standing there.
             */}
            {result && (
              <ResultWash
                tone={result.tone}
                title={result.title}
                subtitle={result.subtitle}
              />
            )}
          </div>

          {/* ---- status line ----------------------------------------------- */}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span
              className={`shrink-0 rounded px-2 py-1 font-mono text-label font-semibold uppercase tracking-[0.08em] ${
                mode === "enrol"
                  ? "bg-brand-wash text-brand-ink"
                  : direction === "in"
                    ? "bg-brand-wash text-brand-ink"
                    : "bg-leave-soft/18 text-leave"
              }`}
            >
              {mode === "enrol" ? "Photo" : direction === "in" ? "Check in" : "Check out"}
            </span>
            <p
              role="status"
              className={`min-w-0 flex-1 text-body ${
                camera.phase === "error" ? "text-leave" : "text-ink2"
              }`}
            >
              {result ? "Ready for the next person" : message}
            </p>
          </div>

          {/*
           * THE REFUSAL THAT CAN BE UNDONE, offered above the privacy note and above
           * Cancel — because at this point in the dialog there is nothing else worth
           * pressing, and the alternative is a person cancelling out of a punch they are
           * entitled to make.
           *
           * Only for a refusal. A camera that is missing or already in use by another app
           * gets its own sentence in the status line and no button, because no browser
           * setting fixes either.
           */}
          {camera.denied && permission && !result && (
            <button
              type="button"
              onClick={() => void fixCamera()}
              className="btn btn-primary btn-block mt-3"
            >
              Allow the camera
            </button>
          )}

          {!result && (
            <p className="mt-3 text-label text-ink3">
              {mode === "enrol"
                ? "Your face is turned into a numeric template and stored against your record. It is used only to confirm attendance, and you can remove it from your profile at any time."
                : "Checked on this device. Nothing is uploaded except the result and a small photo of the punch."}
            </p>
          )}

          {result ? (
            <button
              type="button"
              onClick={() => onDone?.()}
              className="btn btn-primary btn-block mt-4"
            >
              {/* The count is shown, not hidden: a dialog that closes on its own with
                  no warning is the thing this whole hold exists to avoid. */}
              Done{secondsLeft > 0 ? ` (${secondsLeft})` : ""}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                camera.stop();
                onCancel();
              }}
              className="btn btn-secondary btn-block mt-4"
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

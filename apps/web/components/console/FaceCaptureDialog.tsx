"use client";

import { useCallback, useRef, useState } from "react";
import {
  judgeLiveness,
  createBlinkDetector,
  eyeOpenness,
  faceTriangulation,
  type FaceReading,
} from "../../lib/face";
import {
  useFaceCamera,
  type Frame,
  type FrameOutcome,
} from "../attendance/useFaceCamera";
import {
  CornerBrackets,
  GreetingPill,
  HudTitle,
  LivePill,
  ScanBar,
  paintMesh,
  type ScanStage,
} from "../attendance/FaceHud";
import { useOptionalPermission } from "../ui/PermissionDialog";

/**
 * Taking the profile photo — live, from the camera.
 *
 * WHY THIS DIALOG HAS NO FILE PICKER. This photo stopped being an avatar in 0011: it
 * is the face a punch is matched against. A file chosen from a disk proves nothing
 * about who chose it — the obvious attack is to upload a colleague's portrait and hand
 * them your attendance, and it needs no skill at all. A live capture forces the person
 * enrolling to be in front of the lens while the anti-spoof models are watching, which
 * is why a live photo may be applied at once. A gallery photo is a separate path
 * (ProfilePhoto's "Upload photo", 0043) that always waits for the owner's approval.
 *
 * CAPTURE IS MANUAL, SAVING IS SEPARATE. The camera will not let a bad frame through —
 * the shutter is disabled until a live face is actually detected — but which good
 * frame becomes their photo is the person's own choice, and they can look at it before
 * committing. A screen that silently grabbed a frame and uploaded it would be taking a
 * photograph of somebody without their say-so.
 */

export interface CapturedFace {
  reading: FaceReading;
  photo: Blob;
  /** An object URL for the frozen preview. The caller revokes it. */
  previewUrl: string;
}

export function FaceCaptureDialog({
  title,
  onCaptured,
  onRetake,
  onCancel,
}: {
  title: string;
  /** Fires on Save, never on capture — see the note above. */
  onCaptured: (captured: CapturedFace) => void;
  /**
   * Asks the parent to remount this dialog.
   *
   * A MediaStream that has been stopped cannot be restarted, and the camera is
   * released the moment a frame is frozen. Rebuilding the component is what gets a
   * live one back, so "retake" has to be the parent's decision, not a state change
   * in here.
   */
  onRetake: () => void;
  onCancel: () => void;
}) {
  const overlay = useRef<HTMLCanvasElement | null>(null);
  const blink = useRef(createBlinkDetector());
  const blinked = useRef(false);
  /** The most recent frame good enough to enrol from. Null when it is not. */
  const usable = useRef<FaceReading | null>(null);
  const takeShot = useRef<(() => Promise<Blob | null>) | null>(null);

  const [stage, setStage] = useState<ScanStage>("STANDBY");
  const [message, setMessage] = useState("Loading the face models…");
  const [greeting, setGreeting] = useState<string | null>(null);
  const [liveScore, setLiveScore] = useState(0);
  const [isLive, setIsLive] = useState(false);
  const [ready, setReady] = useState(false);
  const [captured, setCaptured] = useState<CapturedFace | null>(null);
  const [busy, setBusy] = useState(false);

  const onFrame = useCallback(
    ({ reading, human, snapshot }: Frame): FrameOutcome => {
      takeShot.current = snapshot;
      paintMesh(overlay.current, reading, faceTriangulation(human));

      if (!reading) {
        usable.current = null;
        blink.current.reset();
        setReady(false);
        setIsLive(false);
        setStage("STANDBY");
        setGreeting(null);
        setMessage("No face in view — centre yourself in the frame.");
        return "continue";
      }

      setLiveScore(Math.min(reading.liveness, reading.antispoof));
      const verdict = judgeLiveness(reading);

      if (verdict === "reject") {
        usable.current = null;
        blinked.current = false;
        blink.current.reset();
        setReady(false);
        setIsLive(false);
        setStage("ALIGNING");
        setGreeting(null);
        setMessage("That looks like a photo or a screen. Use your own face.");
        return "continue";
      }

      // Borderline: prove it with something a photograph cannot do.
      if (verdict === "blink" && !blinked.current) {
        if (blink.current.feed(eyeOpenness(reading.mesh))) {
          blinked.current = true;
        } else {
          usable.current = null;
          setReady(false);
          setIsLive(false);
          setStage("VERIFYING");
          setGreeting("Blink to confirm");
          setMessage("Blink to confirm you are really there.");
          return "continue";
        }
      }

      usable.current = reading;
      setReady(true);
      setIsLive(true);
      setStage("SCANNING");
      setGreeting("Looking good — take the photo");
      setMessage("Look straight at the camera, then take the photo.");
      return "continue";
    },
    [],
  );

  const camera = useFaceCamera({ onFrame });

  /**
   * The way back from a refused camera — see the same pair in FaceScanner.
   *
   * It matters MORE here than there, which is not obvious. This dialog is where the photo
   * a punch is matched against gets taken, so in face mode a camera blocked on this screen
   * does not merely fail one capture: it leaves the person unenrolled, and an unenrolled
   * person is sent back to this same screen every time they try to punch.
   */
  const permission = useOptionalPermission();

  const fixCamera = async () => {
    if (await permission?.reask("camera")) camera.retry();
  };

  const capture = useCallback(async () => {
    const reading = usable.current;
    const shoot = takeShot.current;
    if (!reading || !shoot) return;

    setBusy(true);
    try {
      const photo = await shoot();
      if (!photo) {
        setMessage("The camera frame could not be read. Try again.");
        return;
      }
      // The camera stops HERE, not on save. Once there is a frame to look at there is
      // nothing left to film, and a recording light burning through a decision is the
      // kind of detail people remember about software they did not trust.
      camera.stop();
      setStage("VERIFIED");
      setCaptured({ reading, photo, previewUrl: URL.createObjectURL(photo) });
    } finally {
      setBusy(false);
    }
  }, [camera]);

  const retake = useCallback(() => {
    if (captured) URL.revokeObjectURL(captured.previewUrl);
    setCaptured(null);
    onRetake();
  }, [captured, onRetake]);

  const loading = camera.phase === "loading" || camera.phase === "permission";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink/70 p-4 sm:items-center">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="my-auto w-full max-w-md overflow-hidden rounded-card border border-line bg-surface shadow-xl"
      >
        <div className="flex items-center gap-3 border-b border-bar-line bg-bar px-4 py-3.5">
          <span aria-hidden="true" className="text-lg text-bar-idle">
            ◎
          </span>
          <h2 className="flex-1 font-display text-lg font-bold text-bar-ink">{title}</h2>
          <button
            type="button"
            onClick={() => {
              camera.stop();
              onCancel();
            }}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-pill bg-bar-button text-bar-ink transition-colors hover:bg-bar-wave"
          >
            <span aria-hidden="true">✕</span>
          </button>
        </div>

        <div className="p-4">
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-card bg-ink">
            {captured ? (
              /*
               * A plain <img>, not next/image: this is an object URL for a Blob that
               * exists only in this tab, which an optimiser cannot fetch or cache.
               */
              <img
                src={captured.previewUrl}
                alt="The photo you just took"
                className="h-full w-full scale-x-[-1] object-cover"
              />
            ) : (
              <>
                <video
                  ref={camera.video}
                  playsInline
                  muted
                  className="h-full w-full scale-x-[-1] object-cover"
                />
                <canvas
                  ref={overlay}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 h-full w-full scale-x-[-1]"
                />
                <CornerBrackets />
                <HudTitle />
                <LivePill live={isLive} score={liveScore} />
                {greeting && <GreetingPill text={greeting} confirmed={ready} />}
                <ScanBar stage={stage} progress={ready ? 1 : liveScore} />
                {loading && (
                  <div className="absolute inset-0 flex items-center justify-center bg-ink/70 px-6 text-center text-body text-white">
                    {camera.phase === "permission"
                      ? "Allow camera access to continue."
                      : message}
                  </div>
                )}
              </>
            )}
          </div>

          <p
            role="status"
            className={`mt-3 text-body ${
              camera.phase === "error" ? "text-absent" : "text-ink2"
            }`}
          >
            {captured
              ? "Happy with it? Save it to your record, or take another."
              : (camera.error ?? message)}
          </p>

          {/* Only for a refusal, which is the only camera failure a setting can undo. */}
          {camera.denied && permission && !captured && (
            <button
              type="button"
              onClick={() => void fixCamera()}
              className="btn btn-primary btn-block mt-3"
            >
              Allow the camera
            </button>
          )}

          <p className="mt-3 text-label text-ink3">
            Taken here, on this device. (A photo uploaded from your gallery instead is
            checked by your employer before attendance uses it.) Your face is also stored
            as a numeric template so attendance can confirm it is you, and you can remove
            it from this page at any time.
          </p>

          {captured ? (
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => onCaptured(captured)}
                className="btn btn-primary flex-1"
              >
                Save
              </button>
              <button type="button" onClick={retake} className="btn btn-secondary flex-1">
                Retake
              </button>
            </div>
          ) : (
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => void capture()}
                // Disabled until a LIVE face is actually in frame. The button is the
                // person's choice of moment; it is not their choice of whether the
                // liveness check applies.
                disabled={!ready || busy}
                className="btn btn-primary flex-1"
              >
                {busy ? "Taking…" : "Take photo"}
              </button>
              <button
                type="button"
                onClick={() => {
                  camera.stop();
                  onCancel();
                }}
                className="btn btn-secondary flex-1"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

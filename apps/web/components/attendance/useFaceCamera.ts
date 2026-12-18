"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Human } from "@vladmandic/human";
import { loadFaceEngine, readFace, type FaceReading } from "../../lib/face";
import { isPermissionDenial } from "../../lib/permissions";

/**
 * The camera, the models, and the loop between them — in one place.
 *
 * Two screens need this now: the punch scanner and the profile capture that sets the
 * photo it matches against. They are different screens with different outcomes, but
 * the hard parts are identical — permission, warm-up, the sampling loop, and above all
 * the teardown — and keeping two copies is how one of them ends up leaving a camera
 * running after the dialog closes.
 *
 * IT STOPS ITSELF. The stream is released when the consumer says it is finished, and
 * again on unmount, by the same idempotent function.
 */

export type CameraPhase = "loading" | "permission" | "live" | "error";

/** What the per-frame callback tells the loop to do next. */
export type FrameOutcome = "continue" | "stop";

/**
 * Everything a frame handler needs, handed to it.
 *
 * The engine and the still-capture come in as arguments rather than being read back
 * off the hook's return value. A handler defined before the hook call would otherwise
 * have to close over a variable declared after it — legal, but the kind of thing that
 * reads as a mistake and invites somebody to "fix" it by reordering.
 */
export interface Frame {
  /**
   * Null when no single usable face was found in this frame.
   *
   * Its `descriptor` is empty when the frame was read with `needsDescriptor` false —
   * the liveness scores are still real, only the embedding was not computed.
   */
  reading: FaceReading | null;
  human: Human;
  /** A still of this frame, JPEG, 400px on the long edge. */
  snapshot: () => Promise<Blob | null>;
}

export interface FaceCamera {
  video: React.RefObject<HTMLVideoElement | null>;
  human: React.RefObject<Human | null>;
  phase: CameraPhase;
  /** Set when phase is "error" — already worded for a person, not a log. */
  error: string | null;
  /**
   * Whether the error was a REFUSAL rather than a broken camera.
   *
   * Kept separate from `error` because the two need different offers: a device with no
   * camera can only be given a sentence, whereas a blocked one can be recovered — the
   * scanner puts the permission dialog behind this flag and calls `retry` when it comes
   * back allowed.
   */
  denied: boolean;
  stop: () => void;
  /**
   * Start over — load, ask, and open the stream again.
   *
   * THE ONLY WAY BACK FROM A REFUSAL. The effect below runs once, on purpose: anything
   * that re-ran it would tear down a working camera mid-scan. So a refusal that is
   * afterwards fixed in browser settings needs an explicit second attempt, and without
   * one the person is left holding a dialog whose camera will never start no matter what
   * they change.
   */
  retry: () => void;
  /** A still from the current frame, JPEG, capped at 400px on the long edge. */
  snapshot: () => Promise<Blob | null>;
}

export function useFaceCamera(options: {
  /**
   * Called for every sampled frame. Returning "stop" ends the loop and releases the
   * camera.
   */
  onFrame: (frame: Frame) => FrameOutcome | Promise<FrameOutcome>;
  /**
   * Whether the NEXT frame needs a face embedding. Defaults to always.
   *
   * Asked once per frame rather than fixed for the session, because the answer changes
   * during a scan: nothing can be compared until the liveness gate has passed, so the
   * embedding computed for those early frames is thrown away unread. Skipping it is the
   * single largest saving available per frame — see `readFace`.
   *
   * Read through a ref so a consumer whose answer depends on state does not restart the
   * camera every time that state changes.
   */
  needsDescriptor?: () => boolean;
}): FaceCamera {
  const { onFrame, needsDescriptor } = options;

  const video = useRef<HTMLVideoElement | null>(null);
  const human = useRef<Human | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const running = useRef(false);

  /*
   * The frame callback lives in a ref.
   *
   * The loop is started once and runs for the life of the component, so it closes over
   * whatever `onFrame` was at mount. A consumer whose callback depends on changing
   * state — a mode, a target descriptor — would otherwise be running last render's
   * version of it forever. Writing it to a ref every render keeps the loop on the
   * current one without restarting the camera.
   */
  const frameHandler = useRef(onFrame);
  frameHandler.current = onFrame;

  /** Same reason as the frame handler: the loop must see the current answer. */
  const wantsDescriptor = useRef(needsDescriptor);
  wantsDescriptor.current = needsDescriptor;

  const [phase, setPhase] = useState<CameraPhase>("loading");
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  /**
   * Bumped by `retry`, and the ONLY dependency of the start-up effect that ever changes.
   *
   * A counter rather than a boolean so a second retry after a second refusal still counts
   * as a change — with a flag, somebody who gets it wrong twice would press a button that
   * does nothing.
   */
  const [attempt, setAttempt] = useState(0);

  const stop = useCallback(() => {
    running.current = false;
    for (const track of stream.current?.getTracks() ?? []) track.stop();
    stream.current = null;
  }, []);

  const snapshot = useCallback(async (): Promise<Blob | null> => {
    const el = video.current;
    if (!el || el.videoWidth === 0) return null;

    const canvas = document.createElement("canvas");
    // Deliberately small. The photo exists so a person can be recognised by eye in a
    // dispute, not to be a portrait, and every byte is kept for the retention period.
    const width = 400;
    canvas.width = width;
    canvas.height = Math.round((el.videoHeight / el.videoWidth) * width);
    canvas.getContext("2d")?.drawImage(el, 0, 0, canvas.width, canvas.height);

    return new Promise((resolve) =>
      canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.72),
    );
  }, []);

  useEffect(() => {
    let cancelled = false;

    /** Yields to the browser between detections so the video keeps painting. */
    const nextFrame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    async function loop() {
      while (running.current && human.current && video.current) {
        const engine = human.current;
        const reading = await readFace(engine, video.current, {
          descriptor: wantsDescriptor.current?.() ?? true,
        });
        const outcome = await frameHandler.current({
          reading,
          human: engine,
          snapshot,
        });
        if (outcome === "stop") {
          stop();
          return;
        }
        await nextFrame();
      }
    }

    /*
     * THE ENGINE AND THE CAMERA START TOGETHER.
     *
     * They used to run one after the other: download and warm the models, and only then ask
     * for the camera. Neither needs the other — and both are slow. Opening a phone's front
     * camera takes most of a second, and on a cold engine the warm-up takes several. Started
     * side by side, the scan waits for the slower of the two instead of their sum.
     *
     * The camera promise is kept so that whichever way this attempt ends — the engine
     * failing, the component unmounting — a stream that opened in the meantime is released.
     */
    let camera: Promise<MediaStream> | null = null;
    const releaseCamera = () => {
      void camera
        ?.then((media) => {
          for (const track of media.getTracks()) track.stop();
        })
        .catch(() => {});
    };

    void (async () => {
      try {
        // Reset on a retry: the previous attempt's refusal must not still be on screen
        // while this one is asking, or the dialog contradicts itself.
        setPhase("loading");
        setError(null);
        setDenied(false);

        let opened = false;
        camera = navigator.mediaDevices
          .getUserMedia({
            video: { facingMode: "user", width: { ideal: 640 } },
            audio: false,
          })
          .then((media) => {
            opened = true;
            return media;
          });
        // A refusal that lands while the engine is still loading is still reported — through
        // Promise.all below — but must not also surface as an unhandled rejection.
        camera.catch(() => {});

        const engine = loadFaceEngine().then((loaded) => {
          // The models are ready and the camera is not: whatever is left is the browser's
          // permission prompt, so say that instead of "Loading the face models…".
          if (!cancelled && !opened) setPhase("permission");
          return loaded;
        });

        // Promise.all settles on the FIRST failure, so a refused camera is reported at once
        // rather than after the models have finished downloading for nothing.
        const [loaded, media] = await Promise.all([engine, camera]);
        // The await above can outlive the component. Without this the tracks leak and
        // the recording light stays on over a screen that is already gone.
        if (cancelled) {
          for (const track of media.getTracks()) track.stop();
          return;
        }

        human.current = loaded;
        stream.current = media;
        if (video.current) {
          video.current.srcObject = media;
          await video.current.play();
        }

        setPhase("live");
        running.current = true;
        void loop();
      } catch (err) {
        // Either half may have failed while the other succeeded: a camera that opened
        // beside an engine that did not is released here, not left recording.
        releaseCamera();
        if (cancelled) return;
        stop();
        setPhase("error");
        /*
         * A REFUSAL IS NOT A BROKEN CAMERA, and the flag is what lets the scanner offer the
         * difference: the way out of a refusal is the browser's own setting, and the way out
         * of a missing camera is another device. `isPermissionDenial` rather than a
         * hand-rolled name check — see lib/permissions for the three shapes this arrives in.
         */
        const refused = isPermissionDenial(err);
        setDenied(refused);
        setError(
          refused
            ? "Camera permission was refused. This needs the camera to confirm who is in front of it."
            : "The camera could not be started on this device.",
        );
      }
    })();

    return () => {
      cancelled = true;
      stop();
      // Unmounted while the camera was still opening: `stop` cannot see a stream that has
      // not arrived yet, so the pending one is released when it does. Stopping a track that
      // `stop` already stopped is a no-op, so this is safe on the normal path too.
      releaseCamera();
    };
    // `stop` and `snapshot` are useCallback([]) — stable for the life of the component — so
    // the only thing that re-runs this is `retry` bumping the attempt. Anything else that
    // re-ran it would tear down a working camera mid-scan and ask for permission again.
  }, [stop, snapshot, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { video, human, phase, error, denied, stop, retry, snapshot };
}

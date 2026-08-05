"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Human } from "@vladmandic/human";
import { loadFaceEngine, readFace, type FaceReading } from "../../lib/face";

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
  stop: () => void;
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

    void (async () => {
      try {
        human.current = await loadFaceEngine();
        if (cancelled) return;

        setPhase("permission");

        const media = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 640 } },
          audio: false,
        });
        // The await above can outlive the component. Without this the tracks leak and
        // the recording light stays on over a screen that is already gone.
        if (cancelled) {
          for (const track of media.getTracks()) track.stop();
          return;
        }

        stream.current = media;
        if (video.current) {
          video.current.srcObject = media;
          await video.current.play();
        }

        setPhase("live");
        running.current = true;
        void loop();
      } catch (err) {
        if (cancelled) return;
        stop();
        setPhase("error");
        setError(
          err instanceof DOMException && err.name === "NotAllowedError"
            ? "Camera permission was refused. This needs the camera to confirm who is in front of it."
            : "The camera could not be started on this device.",
        );
      }
    })();

    return () => {
      cancelled = true;
      stop();
    };
    // Both are useCallback([]) — stable for the life of the component, so this runs
    // once. Anything that re-ran it would tear down a working camera mid-scan and ask
    // for permission again.
  }, [stop, snapshot]);

  return { video, human, phase, error, stop, snapshot };
}

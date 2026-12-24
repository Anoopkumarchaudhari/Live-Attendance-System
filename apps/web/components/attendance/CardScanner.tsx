"use client";

import { useEffect, useRef, useState } from "react";
import { Avatar } from "../console/Avatar";
import { Button } from "../ui/primitives";
import { useOptionalPermission } from "../ui/PermissionDialog";
import { CornerBrackets } from "./FaceHud";
import { ApiError, isOfflineError } from "../../lib/api";
import { currentPosition } from "../../lib/geolocate";
import { isPermissionDenial } from "../../lib/permissions";
import { authedFetch } from "../../lib/useApi";
import {
  employeeIdFromCard,
  recordedOutcome,
  scanClock,
  type ScanOutcome,
  type ScanRecorded,
} from "../../lib/cardScan";

/**
 * The card scanner (0040): the console's camera pointed at an employee's ID card, and
 * a punch recorded for whoever's card it is.
 *
 * A GATE, NOT A DIALOG. The face scanner closes on its result because its result is
 * the end of what one person came to do. This one stays open: the next person is
 * already behind the first, so each scan lands as a line in a list and the camera keeps
 * looking. The most recent line is big enough to read from across a turnstile.
 *
 * THE BACK CAMERA. A phone at a gate points away from whoever is holding it, and a card
 * is read better by the camera that focuses. `environment` is a preference, not a
 * demand — a laptop has one camera and it is the front one, and a scanner that refused
 * to run on it would be a scanner for nobody.
 *
 * WHO DECODES. The browser, where it can (`BarcodeDetector` on Chrome and Android);
 * otherwise jsQR over a downscaled frame, loaded only on the first scan so the Live page
 * pays nothing for a feature most companies have off.
 *
 * ONE PRESENTATION, ONE SCAN. A card held up for three seconds is read on every frame;
 * the same code inside five seconds is ignored here, and the server has its own
 * two-minute rule underneath so a second device at the same gate cannot undo this one.
 */

interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}
type BarcodeDetectorCtor = (new (options?: { formats?: string[] }) => BarcodeDetectorLike) & {
  getSupportedFormats?: () => Promise<string[]>;
};

const SAME_CODE_MS = 5_000;
const FRAME_MS = 160;
const KEEP = 8;

export function CardScanner({
  open,
  onClose,
  timezone,
  onRecorded,
}: {
  open: boolean;
  onClose: () => void;
  /** The company's zone, for the times in the list. */
  timezone: string;
  /** A punch landed — the page behind reloads its roster. */
  onRecorded?: () => void;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const [phase, setPhase] = useState<"loading" | "live" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<ScanOutcome[]>([]);
  const permission = useOptionalPermission();

  /** The scanner's own position, refreshed while open; null when it cannot be had. */
  const coords = useRef<{ lat: number; lng: number; accuracy: number } | null>(null);
  const lastCode = useRef<{ text: string; at: number }>({ text: "", at: 0 });
  const inFlight = useRef(false);

  const push = (outcome: ScanOutcome) => {
    setOutcomes((was) => [outcome, ...was].slice(0, KEEP));
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(outcome.tone === "success" ? 60 : [40, 40, 40]);
    }
  };

  /*
   * The position, quietly. A company that does not check location must not have its
   * gate stopped by a GPS prompt; one that does gets told by the server, with a button
   * below that asks properly. Refreshed each minute so a tablet carried to the other
   * gate is not judged by where it was switched on.
   */
  useEffect(() => {
    if (!open) return;
    let stopped = false;
    const fix = async () => {
      try {
        const position = await currentPosition(60_000);
        if (!stopped) {
          coords.current = {
            lat: position.coords.latitude,
            lng: position.coords.longitude,
            accuracy: position.coords.accuracy,
          };
        }
      } catch {
        /* no fix: the server says whether that matters */
      }
    };
    void fix();
    const timer = setInterval(() => void fix(), 60_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [open]);

  const allowLocation = async () => {
    const read = () => currentPosition(0);
    try {
      const position = permission
        ? await permission.guard("location", read)
        : await read();
      coords.current = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy,
      };
      push({
        tone: "info",
        title: "Location allowed",
        detail: "Scan the card again.",
        at: Date.now(),
      });
    } catch {
      /* the guard has already explained, or the dialog was closed */
    }
  };

  /** What happens when the camera reads a code — the latest version, for the loop. */
  const onCode = useRef<(text: string) => Promise<void>>(async () => undefined);
  onCode.current = async (text: string) => {
    const now = Date.now();
    if (text === lastCode.current.text && now - lastCode.current.at < SAME_CODE_MS) return;
    lastCode.current = { text, at: now };
    if (inFlight.current) return;

    const employeeId = employeeIdFromCard(text);
    if (!employeeId) {
      push({
        tone: "info",
        title: "Not an ID card",
        detail: "That code is not one of this company's cards.",
        at: now,
      });
      return;
    }

    inFlight.current = true;
    setBusy(true);
    try {
      const result = await authedFetch<ScanRecorded>("/owner/live/scan", {
        method: "POST",
        body: { employeeId, coords: coords.current, clientEventId: crypto.randomUUID() },
      });
      push(recordedOutcome(result, timezone, now));
      onRecorded?.();
    } catch (err) {
      if (isOfflineError(err)) {
        push({
          tone: "error",
          title: "No connection",
          detail: "The scan was not recorded. Check the connection and scan the card again.",
          at: now,
        });
      } else {
        push({
          tone: "error",
          title: "Not recorded",
          detail: err instanceof Error ? err.message : "Something went wrong.",
          ...(err instanceof ApiError ? { code: err.code } : {}),
          at: now,
        });
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  /* The camera and the decode loop; `attempt` is how Try again reopens it. */
  useEffect(() => {
    if (!open) return;
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer = 0;
    setPhase("loading");
    setError(null);
    setDenied(false);

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 960 } },
          audio: false,
        });
      } catch (err) {
        if (stopped) return;
        setPhase("error");
        const refused = isPermissionDenial(err);
        setDenied(refused);
        setError(
          refused
            ? "Camera access is blocked for this site. Allow it and try again."
            : "The camera could not be opened on this device.",
        );
        return;
      }
      const element = video.current;
      if (stopped || !element) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      element.srcObject = stream;
      await element.play().catch(() => undefined);
      if (stopped) return;
      setPhase("live");

      /*
       * The browser's own detector, when it genuinely reads QR codes here. Desktop
       * Chrome on Windows and Linux has the constructor and no formats behind it — the
       * instance exists and every detect() rejects — so the formats are asked for first,
       * and jsQR takes over the moment the detector fails on a frame.
       */
      const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
      let detector: BarcodeDetectorLike | null = null;
      if (Detector) {
        try {
          const formats = (await Detector.getSupportedFormats?.()) ?? [];
          if (formats.includes("qr_code")) detector = new Detector({ formats: ["qr_code"] });
        } catch {
          detector = null;
        }
      }
      let decode = detector ? null : (await import("jsqr")).default;
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d", { willReadFrequently: true });

      const tick = async () => {
        if (stopped) return;
        try {
          if (element.readyState >= 2 && element.videoWidth > 0) {
            let text: string | null = null;
            if (detector) {
              try {
                const codes = await detector.detect(element);
                text = codes[0]?.rawValue ?? null;
              } catch {
                detector = null;
                decode = (await import("jsqr")).default;
              }
            } else if (decode && context) {
              const scale = Math.min(1, 640 / element.videoWidth);
              canvas.width = Math.round(element.videoWidth * scale);
              canvas.height = Math.round(element.videoHeight * scale);
              context.drawImage(element, 0, 0, canvas.width, canvas.height);
              const image = context.getImageData(0, 0, canvas.width, canvas.height);
              text =
                decode(image.data, image.width, image.height, { inversionAttempts: "dontInvert" })
                  ?.data ?? null;
            }
            if (text) await onCode.current(text);
          }
        } catch {
          /* a frame that could not be read is a frame; the next one comes in 160ms */
        }
        if (!stopped) timer = window.setTimeout(() => void tick(), FRAME_MS);
      };
      void tick();
    })();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [open, attempt]);

  if (!open) return null;

  const latest = outcomes[0];

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink/70 p-4 sm:items-center">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Scan a card"
        className="my-auto w-full max-w-md overflow-hidden rounded-card border border-line bg-surface shadow-xl"
      >
        <div className="flex items-center gap-3 border-b border-bar-line bg-bar px-4 py-3.5">
          <span aria-hidden="true" className="text-lg text-bar-idle">
            ▣
          </span>
          <h2 className="flex-1 font-display text-lg font-bold text-bar-ink">Scan a card</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-pill bg-bar-button text-bar-ink transition-colors hover:bg-bar-wave"
          >
            <span aria-hidden="true">✕</span>
          </button>
        </div>

        <div className="p-4">
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-card bg-ink">
            <video ref={video} playsInline muted className="h-full w-full object-cover" />
            {phase === "live" && <CornerBrackets />}
            {phase !== "live" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-ink/70 px-6 text-center text-body text-white">
                <span>{phase === "loading" ? "Opening the camera…" : error}</span>
                {phase === "error" && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={async () => {
                      if (denied && permission) {
                        try {
                          await permission.guard("camera", async () => undefined);
                        } catch {
                          return;
                        }
                      }
                      setAttempt((n) => n + 1);
                    }}
                  >
                    Try again
                  </Button>
                )}
              </div>
            )}
          </div>

          <p className="mt-3 text-label text-ink3" role="status">
            {busy
              ? "Recording…"
              : phase === "live"
                ? "Hold the card flat and fill the frame. Each card is read once."
                : " "}
          </p>

          <ScanOutcomeList outcomes={outcomes} timezone={timezone} onAllowLocation={allowLocation} />
          {!latest && phase === "live" && (
            <p className="mt-3 rounded-card border border-dashed border-line px-4 py-6 text-center text-body text-ink3">
              Nothing scanned yet.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

const TONE = {
  success: "border-present bg-present-soft/18 text-present",
  error: "border-absent bg-absent-soft/18 text-absent",
  info: "border-brand bg-brand-wash text-brand-ink",
} as const;

/**
 * The scans so far, latest first and largest. Exported so the gallery can draw the
 * states without a camera.
 */
export function ScanOutcomeList({
  outcomes,
  timezone,
  onAllowLocation,
}: {
  outcomes: readonly ScanOutcome[];
  timezone: string;
  onAllowLocation?: () => void;
}) {
  const [latest, ...earlier] = outcomes;
  if (!latest) return null;
  return (
    <div className="mt-3 space-y-2">
      <div
        role="status"
        aria-live="polite"
        className={`flex items-center gap-3 rounded-card border-l-4 px-4 py-3 ${TONE[latest.tone]}`}
      >
        {latest.employee && (
          <Avatar src={latest.employee.photoUrl} name={latest.employee.name} size="md" />
        )}
        <div className="min-w-0 flex-1">
          {latest.employee && (
            <p className="truncate font-display text-h2 font-bold text-ink">
              {latest.employee.name}
              {latest.employee.employeeCode ? (
                <span className="ml-2 font-mono text-label font-normal text-ink3">
                  {latest.employee.employeeCode}
                </span>
              ) : null}
            </p>
          )}
          <p className="font-semibold">{latest.title}</p>
          <p className="text-label text-ink2">{latest.detail}</p>
          {latest.code === "LOCATION_REQUIRED" && onAllowLocation && (
            <Button variant="secondary" size="sm" className="mt-2" onClick={onAllowLocation}>
              Allow location
            </Button>
          )}
        </div>
      </div>
      {earlier.length > 0 && (
        <ul className="divide-y divide-line rounded-card border border-line">
          {earlier.map((outcome) => (
            <li
              key={outcome.at}
              className="flex items-center justify-between gap-3 px-3 py-2 text-label"
            >
              <span className="min-w-0 truncate text-ink2">
                <span className="font-medium text-ink">
                  {outcome.employee?.name ?? outcome.title}
                </span>
                {outcome.employee ? ` · ${outcome.title}` : ""}
              </span>
              <span className="tnum shrink-0 text-ink3">
                {scanClock(new Date(outcome.at).toISOString(), timezone)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

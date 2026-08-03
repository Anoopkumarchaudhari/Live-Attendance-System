"use client";

import type { FaceReading } from "../../lib/face";

/**
 * The scanner's chrome — brackets, mesh, scan bar, greeting.
 *
 * Presentational only. Nothing here decides anything: it renders what the loop and
 * the server already worked out. That separation is deliberate, because this is the
 * part most likely to be restyled, and a redesign should never be able to change what
 * counts as a match.
 *
 * WHY IT LOOKS LIKE INSTRUMENTATION. A punch is a claim about a person that payroll
 * later pays out on. The chrome states what is happening at each moment — aligning,
 * scanning, matching, verifying — so somebody standing in front of it can tell a slow
 * scan from a stuck one, and so a refusal reads as a decision rather than a failure.
 * The 468-point mesh is not decoration for its own sake either: it is the clearest
 * available proof that the camera is tracking a face and not a photograph on a wall.
 */

/** The stages, in the order they happen. Also the scan-bar label. */
export type ScanStage =
  | "STANDBY"
  | "ALIGNING"
  | "SCANNING"
  | "MATCHING"
  | "VERIFYING"
  | "VERIFIED"
  | "REJECTED";

export type HudTone = "in" | "out" | "neutral";

const CYAN = "34, 211, 238";

/**
 * Paint the mesh onto the overlay canvas.
 *
 * Called from the detection loop, NOT from render. 468 points arriving 20 times a
 * second through React state would re-render the whole dialog on every frame; the
 * canvas is a ref the loop draws into directly, which is what keeps the video smooth.
 *
 * THE COORDINATE PROBLEM, since it is not obvious. The mesh is in the video's own
 * pixel space, but the video is `object-cover`: the browser scales it up until it
 * fills the box and crops the overflow, centred. Drawing raw source coordinates would
 * put the mesh somewhere near the face but never on it. So the same cover transform is
 * reproduced here — scale by the LARGER ratio, then centre — and the canvas carries
 * the same horizontal mirror as the video so the two agree.
 */
export function paintMesh(
  canvas: HTMLCanvasElement | null,
  reading: FaceReading | null,
  triangulation: readonly number[],
): void {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width === 0 || height === 0) return;

  // Resized only when it actually changed: assigning width/height clears the canvas,
  // so doing it unconditionally would blank the frame that was just drawn.
  if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr);
  if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  if (!reading || reading.mesh.length === 0) return;
  const { width: sw, height: sh } = reading.source;
  if (sw === 0 || sh === 0) return;

  const scale = Math.max(width / sw, height / sh);
  const offsetX = (width - sw * scale) / 2;
  const offsetY = (height - sh * scale) / 2;
  const at = (i: number): [number, number] => {
    const point = reading.mesh[i] ?? [0, 0];
    return [point[0] * scale + offsetX, point[1] * scale + offsetY];
  };

  // ---- wireframe -----------------------------------------------------------
  if (triangulation.length >= 3) {
    ctx.strokeStyle = `rgba(${CYAN}, 0.34)`;
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    for (let i = 0; i < triangulation.length; i += 3) {
      const a = triangulation[i];
      const b = triangulation[i + 1];
      const c = triangulation[i + 2];
      if (a === undefined || b === undefined || c === undefined) continue;
      if (a >= reading.mesh.length || b >= reading.mesh.length || c >= reading.mesh.length) {
        continue;
      }
      const [ax, ay] = at(a);
      const [bx, by] = at(b);
      const [cx, cy] = at(c);
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.lineTo(cx, cy);
      ctx.closePath();
    }
    ctx.stroke();
  }

  // ---- points --------------------------------------------------------------
  // Every fourth one. All 468 at this size merge into a solid mask that hides the face
  // underneath, and the face is the thing the person is trying to line up.
  ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
  for (let i = 0; i < reading.mesh.length; i += 4) {
    const [x, y] = at(i);
    ctx.beginPath();
    ctx.arc(x, y, 1.1, 0, Math.PI * 2);
    ctx.fill();
  }

  // ---- tracking box --------------------------------------------------------
  const [bx, by, bw, bh] = reading.box;
  if (bw > 0 && bh > 0) {
    ctx.strokeStyle = `rgba(${CYAN}, 0.55)`;
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 5]);
    ctx.strokeRect(bx * scale + offsetX, by * scale + offsetY, bw * scale, bh * scale);
    ctx.setLineDash([]);
  }
}

/** The four corner brackets that frame the feed. */
export function CornerBrackets() {
  const common = "pointer-events-none absolute h-9 w-9 border-cyan-400/70";
  return (
    <div aria-hidden="true" className="absolute inset-0">
      <span className={`${common} left-2 top-2 border-l-2 border-t-2`} />
      <span className={`${common} right-2 top-2 border-r-2 border-t-2`} />
      <span className={`${common} bottom-2 left-2 border-b-2 border-l-2`} />
      <span className={`${common} bottom-2 right-2 border-b-2 border-r-2`} />
    </div>
  );
}

/** The system label, top right. Decorative — hidden from the reading order. */
export function HudTitle() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute right-3 top-3 text-right font-mono leading-tight"
    >
      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-white/90 sm:text-xs">
        Facial recognition system
      </p>
      <p className="text-[9px] uppercase tracking-[0.16em] text-cyan-300/70 sm:text-[10px]">
        Biometric verification · 468-point mesh
      </p>
    </div>
  );
}

/**
 * The liveness indicator, top left.
 *
 * Shows the two anti-spoof models as one bar because they answer one question — is
 * there a live person here — and a person cannot act on knowing which of them is
 * unhappy. The colour is backed by the bar's LENGTH so it survives being unreadable
 * as a hue.
 */
export function LivePill({ live, score }: { live: boolean; score: number }) {
  const pct = Math.round(Math.min(1, Math.max(0, score)) * 100);
  return (
    <div className="pointer-events-none absolute left-3 top-3 flex items-center gap-2 rounded-full bg-black/55 px-3 py-1.5 backdrop-blur-sm">
      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 text-white/85" aria-hidden="true">
        <path
          fill="currentColor"
          d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5l-8-3Z"
          opacity="0.9"
        />
      </svg>
      <span className="h-1.5 w-10 overflow-hidden rounded-full bg-white/25">
        <span
          className={`block h-full transition-[width] duration-200 ${
            live ? "bg-emerald-400" : "bg-amber-400"
          }`}
          style={{ width: `${pct}%` }}
        />
      </span>
      <span className="text-[11px] font-medium text-white/90">Live check</span>
    </div>
  );
}

/** The greeting, bottom right — the first place the person sees their own name. */
export function GreetingPill({ text, confirmed }: { text: string; confirmed: boolean }) {
  return (
    <div className="pointer-events-none absolute bottom-14 right-3 flex max-w-[85%] items-center gap-2 rounded-full bg-black/65 px-3.5 py-2 backdrop-blur-sm">
      <span aria-hidden="true" className="text-sm text-cyan-300">
        {confirmed ? "✓" : "◉"}
      </span>
      <span className="truncate text-[13px] font-medium text-white">{text}</span>
    </div>
  );
}

/** The stage strip along the bottom: what is happening, and how far through it is. */
export function ScanBar({ stage, progress }: { stage: ScanStage; progress: number }) {
  const pct = Math.round(Math.min(1, Math.max(0, progress)) * 100);
  const bar =
    stage === "VERIFIED"
      ? "bg-emerald-400"
      : stage === "REJECTED"
        ? "bg-rose-400"
        : "bg-cyan-400";

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center gap-3 bg-gradient-to-t from-black/80 to-transparent px-4 pb-3 pt-8">
      <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-cyan-200 sm:text-[11px]">
        {stage}
      </span>
      <span className="h-1 flex-1 overflow-hidden rounded-full bg-white/20">
        <span
          className={`block h-full transition-[width] duration-200 ${bar}`}
          style={{ width: `${pct}%` }}
        />
      </span>
      <span className="tnum font-mono text-[10px] font-semibold text-white/90 sm:text-[11px]">
        {pct}%
      </span>
    </div>
  );
}

/**
 * The outcome, over the frame it was decided on.
 *
 * A WASH, not an opaque card. The face that was just matched stays visible underneath,
 * which is what makes "Anoop Kumar" read as a statement about the person standing
 * there rather than a name the system produced from somewhere.
 */
export function ResultWash({
  tone,
  title,
  subtitle,
}: {
  tone: "success" | "error" | "info";
  title: string;
  subtitle: string;
}) {
  const wash =
    tone === "success"
      ? "bg-emerald-600/70"
      : tone === "error"
        ? "bg-rose-700/70"
        : "bg-[rgb(61_111_165_/_0.72)]";

  return (
    <div
      role="status"
      className={`absolute inset-0 flex flex-col items-center justify-center px-6 text-center backdrop-blur-[1px] ${wash}`}
    >
      <span
        aria-hidden="true"
        className="flex h-20 w-20 items-center justify-center rounded-full border-[3px] border-white/95 text-4xl text-white"
      >
        {tone === "success" ? "✓" : tone === "error" ? "✕" : "i"}
      </span>
      <p className="mt-4 text-xl font-bold text-white drop-shadow sm:text-2xl">{title}</p>
      <p className="mt-1 text-sm text-white/90 sm:text-base">{subtitle}</p>
    </div>
  );
}

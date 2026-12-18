'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * ONE CLOCK, AND EVERYTHING ELSE IS A FUNCTION OF IT.
 *
 * A staged reveal is the classic place where a codebase grows a thicket of chained
 * `setTimeout`s — one per step, each scheduling the next. That shape is wrong in three
 * ways at once and all three bite here:
 *
 *   1. IT CANNOT BE REPLAYED. Restarting means cancelling a tree of pending timers, and
 *      any one that is missed fires into the middle of the next run.
 *   2. IT CANNOT BE SCRUBBED OR RETIMED. "Make it 30% faster" means touching every delay,
 *      and the ones that are sums of earlier delays drift out of step.
 *   3. IT DRIFTS. `setTimeout(fn, 1500)` is a floor, not a promise; ten of them in a row
 *      on a busy main thread land visibly late, and the error accumulates.
 *
 * So instead: a single `requestAnimationFrame` loop publishes ELAPSED SECONDS, and every
 * animated value — opacity, offset, bar height, the number counting up — is a pure
 * function of that one number plus a schedule of times. Replay is then `start = now`,
 * and a speed multiplier is one factor in one expression.
 *
 * The loop CANCELS ITSELF at the end of the timeline rather than spinning forever behind
 * a finished animation, and cancels on unmount. See `useRevealClock`.
 */

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/** Enters, slides and counts. Fast off the mark, long settle — the standard UI ease. */
export function easeOutCubic(p: number): number {
  return 1 - (1 - clamp01(p)) ** 3;
}

/**
 * Pops. Overshoots ~10% past the target and comes back — what makes an avatar land
 * rather than merely arrive. `c1` is the CSS Working Group's `back` constant; leave it
 * alone unless you want a different amount of bounce, which is what `c1` IS.
 */
export function easeOutBack(p: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const x = clamp01(p) - 1;
  return 1 + c3 * x ** 3 + c1 * x ** 2;
}

/**
 * How far into a step the clock is: 0 before it starts, 1 once it has finished.
 *
 * The single primitive the whole timeline is built from. Everything animated on the
 * leaderboard is `ease(progress(t, at, duration))` scaled into some unit.
 */
export function progress(t: number, at: number, duration: number): number {
  if (duration <= 0) return t >= at ? 1 : 0;
  return clamp01((t - at) / duration);
}

/**
 * Counts a number up from zero, KEEPING ITS OWN PRECISION.
 *
 * A score of 49.1 must not tick through 49.13 and land on "49", and a score of 56 must
 * not land on "56.0" — the leaderboard prints whatever the server sent, and a reveal
 * that changes the shape of the figure it is revealing has broken the thing it decorates.
 * So the decimal places are read off the target and every intermediate frame is rendered
 * with exactly that many.
 *
 * Capped at two places because a float that arrives as 49.10000000000001 would otherwise
 * pin the counter to fourteen.
 */
export function countUp(target: number, p: number): string {
  const text = String(target);
  const dot = text.indexOf('.');
  const places = dot === -1 ? 0 : Math.min(2, text.length - dot - 1);
  return (target * easeOutCubic(p)).toFixed(places);
}

/** True when the visitor has asked the system for less movement. SSR-safe. */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export interface RevealClock {
  /** Seconds since the run began, already multiplied by `speed`. */
  t: number;
  /** Restarts from zero. Under reduced motion it is a no-op by construction. */
  replay: () => void;
  /**
   * Jumps to the end: every animated value reads its final state and no further frame
   * is requested. The way out for somebody who opened the page for the answer rather
   * than the ceremony — nineteen seconds is a long time to wait for a number.
   */
  finish: () => void;
}

/**
 * The clock.
 *
 * @param key   Restarts the run whenever it changes. `null` HOLDS the clock at whatever
 *              frame it is on — not zero — which is how a caller says "the data behind
 *              this is in flight, do not move". Before the first run that is zero, which
 *              is nothing revealed; after one it is the finished state, which is the last
 *              good answer left on screen while the next one loads.
 * @param total Length of the timeline in seconds. The loop stops itself here.
 * @param speed Multiplier. 2 plays the whole thing in half the wall-clock time.
 *
 * REDUCED MOTION SKIPS TO THE END rather than shortening the run: `t` is pinned at
 * `total`, every function below reads its final value, and no frame is ever requested.
 * That is stronger than a CSS `motion-reduce:` variant could be here, because the values
 * are computed in JavaScript — there is no stylesheet for the media query to override.
 */
export function useRevealClock(key: string | null, total: number, speed = 1): RevealClock {
  /*
   * STARTS AT ZERO, NOT AT `total`, and the difference is a visible frame.
   *
   * `useEffect` runs AFTER the browser has painted. Seeded with `total`, the first paint
   * would be the finished leaderboard — winner, score and all — and the effect would then
   * blank it and begin the countdown. The one thing the reveal exists to withhold would
   * be the first thing on screen.
   *
   * The reduced-motion case is read in the initialiser instead, so that visitor lands on
   * the final state directly rather than flashing an empty page on the way to it.
   */
  const [t, setT] = useState(() => (prefersReducedMotion() ? total : 0));
  const [nonce, setNonce] = useState(0);
  const frame = useRef<number | null>(null);

  const replay = useCallback(() => setNonce((n) => n + 1), []);
  const finish = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    setT(total);
  }, [total]);

  useEffect(() => {
    if (key === null) return;

    if (prefersReducedMotion()) {
      setT(total);
      return;
    }

    const started = performance.now();
    setT(0);

    const step = (now: number) => {
      const elapsed = ((now - started) / 1000) * speed;
      if (elapsed >= total) {
        // Land exactly on the end and STOP. A loop left running behind a finished
        // animation re-renders the page sixty times a second for nothing.
        setT(total);
        frame.current = null;
        return;
      }
      setT(elapsed);
      frame.current = requestAnimationFrame(step);
    };

    frame.current = requestAnimationFrame(step);

    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [key, nonce, total, speed]);

  return { t, replay, finish };
}

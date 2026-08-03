'use client';

import { LazyMotion, MotionConfig, domAnimation } from 'framer-motion';

/**
 * One provider for every animation on the site.
 *
 * LazyMotion + `domAnimation` rather than importing `motion` directly. The full
 * `motion` component pulls the entire feature set — layout projection, drag, SVG path
 * morphing — into the first load whether or not anything uses it. `domAnimation`
 * carries only transforms, opacity and gestures, which is all this site does, and the
 * components below use `m.*` instead of `motion.*` to stay inside that budget.
 *
 * `reducedMotion="user"` is the important line. It makes Framer read the operating
 * system's setting and drop transform and opacity animations for anyone who asked for
 * less motion — so the accessibility guarantee lives in one place rather than in a
 * `useReducedMotion()` check every component has to remember.
 */
export function MotionProvider({ children }: { children: React.ReactNode }) {
  return (
    <MotionConfig reducedMotion="user" transition={{ duration: 0.5, ease: [0.22, 0.68, 0.24, 1] }}>
      <LazyMotion features={domAnimation} strict>
        {children}
      </LazyMotion>
    </MotionConfig>
  );
}

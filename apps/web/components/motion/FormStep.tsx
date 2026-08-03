"use client";

import { Children, isValidElement } from "react";
import { AnimatePresence, m, type Variants } from "framer-motion";

/**
 * Motion for a multi-step form.
 *
 * `m.*`, never `motion.*` — MotionProvider runs LazyMotion in `strict` mode, so the
 * full component throws rather than silently pulling the whole feature bundle into
 * the first load of a signup page.
 *
 * Everything here inherits `reducedMotion="user"` from that provider, which drops the
 * movement for anyone who asked their OS for less of it. Nothing below is required to
 * read or complete the form.
 */

/**
 * Deliberately small numbers. A signup form is a chore, not a showreel — the motion
 * exists to say "this panel replaced that one", and anything longer than about a
 * quarter of a second starts to feel like waiting rather than responding.
 */
const PANEL: Variants = {
  enter: (direction: number) => ({ opacity: 0, x: direction >= 0 ? 24 : -24 }),
  center: {
    opacity: 1,
    x: 0,
    transition: {
      duration: 0.26,
      ease: [0.16, 1, 0.3, 1],
      staggerChildren: 0.035,
      delayChildren: 0.04,
    },
  },
  exit: (direction: number) => ({
    opacity: 0,
    x: direction >= 0 ? -24 : 24,
    transition: { duration: 0.16, ease: [0.65, 0, 0.35, 1] },
  }),
};

const FIELD: Variants = {
  enter: { opacity: 0, y: 6 },
  center: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.24, ease: [0.16, 1, 0.3, 1] },
  },
  exit: { opacity: 0, transition: { duration: 0.12 } },
};

/**
 * One step of the wizard.
 *
 * Each top-level child is wrapped in a stagger item automatically. Doing it here
 * rather than asking the page to wrap fourteen fields by hand keeps the form markup
 * readable — and means a field added later animates without anyone remembering to.
 *
 * `mode="wait"` so the outgoing panel is gone before the next arrives: cross-fading
 * two forms of different heights makes the page jump as the container resolves.
 */
export function StepPanel({
  step,
  direction = 1,
  className,
  children,
}: {
  /** Changing this is what triggers the transition. */
  step: number | string;
  /** 1 moving forward, -1 going back, so the panel slides the way the user is going. */
  direction?: number;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <AnimatePresence mode="wait" custom={direction} initial={false}>
      <m.div
        key={step}
        custom={direction}
        variants={PANEL}
        initial="enter"
        animate="center"
        exit="exit"
        className={className}
      >
        {Children.map(children, (child) =>
          isValidElement(child) ? (
            <m.div variants={FIELD}>{child}</m.div>
          ) : (
            child
          ),
        )}
      </m.div>
    </AnimatePresence>
  );
}

/**
 * A collapsible section.
 *
 * Height is animated to `auto`, which Framer measures — no layout projection, so it
 * stays inside the `domAnimation` bundle. `overflow-hidden` on the animating element
 * stops the contents spilling out while it is mid-collapse.
 */
export function Collapse({
  open,
  children,
}: {
  open: boolean;
  children: React.ReactNode;
}) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <m.div
          key="content"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{
            duration: 0.28,
            ease: [0.16, 1, 0.3, 1],
            opacity: { duration: 0.18 },
          }}
          className="overflow-hidden"
        >
          {children}
        </m.div>
      )}
    </AnimatePresence>
  );
}

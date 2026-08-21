'use client';

import { AnimatePresence, m, type Variants } from 'framer-motion';

/**
 * Motion for the CONSOLE, as opposed to the marketing site.
 *
 * `Reveal` next door is scroll-driven — `whileInView`, `once: false`, a 3D tilt — which
 * is right for a landing page somebody scrolls through once and wrong for a screen
 * somebody opens forty times a day. Replaying a tilt every time a roster scrolls past
 * is motion sickness with a job title.
 *
 * So everything here is MOUNT-DRIVEN and small: it runs once as the page arrives,
 * moves a few pixels, and never fires again. The purpose is to say "these are separate
 * things and they arrived in this order", which is what makes a dense console page
 * legible on the first glance rather than all at once.
 *
 * `m.*`, never `motion.*` — MotionProvider runs LazyMotion in `strict` mode, so the
 * full component throws rather than silently pulling the whole feature bundle into the
 * first load. Nothing here uses `layout`, for the same reason: layout projection is
 * not in the `domAnimation` feature set.
 *
 * Reduced motion is inherited from MotionProvider's `reducedMotion="user"`, so none of
 * these need to check it themselves.
 */

const ITEM: Variants = {
  hidden: { opacity: 0, y: 10 },
  shown: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.34, ease: [0.16, 1, 0.3, 1] },
  },
};

/**
 * A page's sections, arriving in sequence.
 *
 * The stagger is a parent variant rather than a delay computed per child, so adding a
 * card in the middle does not mean renumbering the ones after it.
 *
 * 0.06s between children, not the marketing site's 0.08: a console page has six or
 * seven sections where a landing page has three, and the same step compounds into a
 * wait by the time it reaches the bottom of the screen.
 */
export function EnterGroup({
  children,
  className,
  stagger = 0.06,
  delay = 0,
  as: Tag = 'div',
}: {
  children: React.ReactNode;
  className?: string;
  stagger?: number;
  delay?: number;
  as?: 'div' | 'ul' | 'ol';
}) {
  const Component = Tag === 'ul' ? m.ul : Tag === 'ol' ? m.ol : m.div;

  return (
    <Component
      data-motion="enter-group"
      className={className}
      initial="hidden"
      animate="shown"
      variants={{
        hidden: {},
        shown: { transition: { staggerChildren: stagger, delayChildren: delay } },
      }}
    >
      {children}
    </Component>
  );
}

/** A child of EnterGroup. Inherits the group's state; carries no timing of its own. */
export function EnterItem({
  children,
  className,
  as: Tag = 'div',
}: {
  children: React.ReactNode;
  className?: string;
  as?: 'div' | 'li' | 'section';
}) {
  const Component = Tag === 'li' ? m.li : Tag === 'section' ? m.section : m.div;

  return (
    <Component data-motion="enter-item" className={className} variants={ITEM}>
      {children}
    </Component>
  );
}

/**
 * One short label crossfading into another — Show/Hide, Copy/Copied, Save/Saving.
 *
 * THE POINT IS THE BOX DOES NOT MOVE. Swapping the text node directly makes a button
 * jump as the word changes width, and on a control somebody is about to press again
 * that jump is what makes them miss. Both words are absolutely positioned over a
 * transparent copy of the longest one, so the button is sized to its widest state and
 * stays there.
 *
 * `mode="popLayout"` is deliberately NOT used: it needs layout projection, which is
 * outside the `domAnimation` bundle MotionProvider is pinned to.
 */
export function SwapText({
  value,
  children,
  widest,
}: {
  /** Changing this is what triggers the crossfade. */
  value: string;
  children: React.ReactNode;
  /**
   * The longest string this control ever shows, which reserves the width. Defaults to
   * the current value, which is right whenever every state is the same length.
   */
  widest?: string;
}) {
  return (
    <span className="relative inline-grid place-items-center">
      {/* Invisible, unannounced, and the only thing with real width. */}
      <span aria-hidden="true" className="invisible col-start-1 row-start-1">
        {widest ?? value}
      </span>
      <AnimatePresence initial={false} mode="wait">
        <m.span
          key={value}
          className="col-start-1 row-start-1"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
        >
          {children}
        </m.span>
      </AnimatePresence>
    </span>
  );
}

/**
 * A message that grows into place instead of shoving the page down.
 *
 * Used for the inline field error, which is the one piece of text in a form that
 * appears while somebody is looking somewhere else — at the next box, usually. An
 * error that pops in instantly moves the control they were about to press; one that
 * arrives over 200ms is seen happening, which is the difference between "the form
 * moved" and "the form told me something".
 *
 * Height to `auto` is measured by Framer rather than projected, so this stays inside
 * the `domAnimation` budget — the same trick `Collapse` uses.
 */
export function MessageSlot({
  show,
  children,
}: {
  show: boolean;
  children: React.ReactNode;
}) {
  return (
    <AnimatePresence initial={false}>
      {show && (
        <m.div
          key="msg"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{
            duration: 0.2,
            ease: [0.16, 1, 0.3, 1],
            opacity: { duration: 0.14 },
          }}
          className="overflow-hidden"
        >
          {children}
        </m.div>
      )}
    </AnimatePresence>
  );
}

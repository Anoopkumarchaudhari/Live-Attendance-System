'use client';

import { m, type Variants } from 'framer-motion';

/**
 * Scroll-driven reveals.
 *
 * These are CLIENT components that take server-rendered children. The markup inside
 * still renders on the server — only the wrapper is interactive — so the page's HTML
 * is complete and the animation is layered on top of it.
 *
 * `once: false` on the viewport, deliberately: the element animates out again when it
 * leaves and back in when it returns, so scrolling UP is animated too rather than
 * leaving a trail of already-finished sections behind you.
 */

const DEPTH: Variants = {
  hidden: {
    opacity: 0,
    y: 42,
    z: -140,
    rotateX: 14,
    scale: 0.965,
  },
  shown: {
    opacity: 1,
    y: 0,
    z: 0,
    rotateX: 0,
    scale: 1,
  },
};

const SOFT: Variants = {
  hidden: { opacity: 0, y: 20, z: -70, rotateX: 6 },
  shown: { opacity: 1, y: 0, z: 0, rotateX: 0 },
};

/**
 * `amount: 0.15` triggers once a sixth of the element is on screen. Waiting for more
 * means a tall card is already half-read before it finishes arriving.
 * `margin` pulls the trigger line up so the reveal starts just before the element
 * reaches the fold rather than after.
 */
const VIEWPORT = { once: false, amount: 0.15, margin: '-40px 0px -40px 0px' } as const;

export function Reveal({
  children,
  soft,
  delay = 0,
  className,
}: {
  children: React.ReactNode;
  /** The gentler depth, for full-width bands where a strong tilt moves the viewport. */
  soft?: boolean;
  delay?: number;
  className?: string;
}) {
  return (
    <m.div
      data-motion="reveal"
      className={className}
      // perspective must live on the animating element itself; without it rotateX
      // flattens into a vertical squash and reads as a glitch rather than depth.
      style={{ perspective: 1200, transformStyle: 'preserve-3d' }}
      variants={soft ? SOFT : DEPTH}
      initial="hidden"
      whileInView="shown"
      viewport={VIEWPORT}
      transition={{ delay, duration: soft ? 0.55 : 0.65 }}
    >
      {children}
    </m.div>
  );
}

/**
 * A container whose children arrive in sequence.
 *
 * Stagger is expressed as a parent variant rather than a delay computed per child, so
 * adding or removing a card does not require renumbering anything.
 */
export function RevealGroup({
  children,
  className,
  stagger = 0.08,
  as: Tag = 'div',
}: {
  children: React.ReactNode;
  className?: string;
  stagger?: number;
  as?: 'div' | 'ul' | 'ol';
}) {
  const Component = Tag === 'ul' ? m.ul : Tag === 'ol' ? m.ol : m.div;

  return (
    <Component
      data-motion="group"
      className={className}
      style={{ perspective: 1200 }}
      initial="hidden"
      whileInView="shown"
      viewport={VIEWPORT}
      variants={{
        hidden: {},
        shown: { transition: { staggerChildren: stagger } },
      }}
    >
      {children}
    </Component>
  );
}

/** A child of RevealGroup. Inherits the group's state; carries no viewport of its own. */
export function RevealItem({
  children,
  className,
  as: Tag = 'div',
}: {
  children: React.ReactNode;
  className?: string;
  as?: 'div' | 'li';
}) {
  const Component = Tag === 'li' ? m.li : m.div;

  return (
    <Component data-motion="item" className={className} variants={DEPTH} style={{ transformStyle: 'preserve-3d' }}>
      {children}
    </Component>
  );
}

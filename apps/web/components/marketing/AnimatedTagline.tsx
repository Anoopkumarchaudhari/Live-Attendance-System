'use client';

import { Fragment } from 'react';
import { m, type Variants } from 'framer-motion';
import { TAGLINE_GRADIENT } from '@liveattendance/config/tailwind';

/**
 * The tagline, assembled out of scattered characters — now driven by Framer Motion.
 *
 * Every glyph starts from its own position in 3-D space — displaced in x, y and
 * depth, rotated on all three axes, at a different scale — and converges on its place
 * in the sentence. Framer's `staggerChildren` sequences them, so the delay chain is
 * declared once on the parent rather than computed per character.
 *
 * TWO THINGS THAT MUST NOT REGRESS
 *
 * 1. Each glyph carries its OWN solid colour, sampled from the gradient ramp. The
 *    first version used `bg-clip-text text-transparent` on the container and the
 *    headline rendered broken: every character has its own transform, which promotes
 *    it to its own compositing layer, and a parent's clipped background cannot paint
 *    into a child layer. The text was transparent over nothing.
 *
 * 2. Opacity reaches 1 in the first fifth of each glyph's animation. This is the
 *    largest text on the page and therefore the LCP element — if it stayed invisible
 *    for the whole animation, the Largest Contentful Paint would be pushed out by the
 *    full stagger chain. The glyphs are visible almost immediately and finish
 *    travelling afterwards.
 *
 * Accessibility: the parent carries aria-label with the whole sentence and every span
 * is aria-hidden, so a screen reader announces one phrase rather than thirty letters.
 * `MotionConfig reducedMotion="user"` in the provider drops the movement entirely for
 * anyone who asked for less motion.
 */

/**
 * Deterministic pseudo-random, seeded by character position.
 *
 * Deliberately not Math.random(): this component is server-rendered as part of the
 * static page, and a random scatter would differ between builds, making every rebuild
 * a visual diff.
 */
function noise(seed: number, salt: number): number {
  const value = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453;
  return value - Math.floor(value);
}

/** -1..1 */
const signed = (seed: number, salt: number) => noise(seed, salt) * 2 - 1;

/**
 * Samples the gradient at 0..1, interpolating between adjacent stops.
 *
 * Returns the COMMA form, `rgb(r, g, b)`, not the modern space-separated syntax.
 *
 * Both are valid CSS and identical to a browser, but Framer Motion parses every colour
 * it is handed and re-serialises it through its own colour type, which emits commas.
 * The server render writes whatever we pass; the first client render writes Framer's
 * normalisation. Handing it the space form therefore produced a hydration mismatch on
 * all thirty glyphs — `rgb(49 94 141)` against `rgb(49, 94, 141)` — for two strings
 * that mean the same thing. Emitting the canonical form is idempotent through Framer,
 * so both passes now agree.
 */
function gradientAt(position: number): string {
  const stops = TAGLINE_GRADIENT;
  const clamped = Math.min(1, Math.max(0, position));
  const scaled = clamped * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.floor(scaled));
  const t = scaled - index;

  const from: string = stops[index] ?? stops[0];
  const to: string = stops[index + 1] ?? stops[stops.length - 1] ?? stops[0];

  const channel = (hex: string, offset: number) =>
    Number.parseInt(hex.slice(1 + offset * 2, 3 + offset * 2), 16);
  const mix = (offset: number) =>
    Math.round(channel(from, offset) + (channel(to, offset) - channel(from, offset)) * t);

  return `rgb(${mix(0)}, ${mix(1)}, ${mix(2)})`;
}

const CONTAINER: Variants = {
  hidden: {},
  shown: { transition: { staggerChildren: 0.026 } },
};

function glyphVariants(index: number): Variants {
  return {
    hidden: {
      opacity: 0,
      // em-relative rather than viewport-relative: displacement scales with the type
      // size and stays local to the headline. An earlier version used 42vw and flung
      // glyphs across the screen, which also extended the scrollable area and
      // produced a horizontal scrollbar mid-animation.
      x: `${(signed(index, 1) * 5).toFixed(2)}em`,
      y: `${(signed(index, 2) * 3).toFixed(2)}em`,
      // Depth both toward and away from the viewer, biased backward — glyphs rushing
      // past the camera read as aggressive.
      z: signed(index, 3) * 260 - 120,
      rotateX: signed(index, 4) * 80,
      rotateY: signed(index, 5) * 80,
      rotateZ: signed(index, 6) * 55,
      scale: 0.35 + noise(index, 7) * 0.45,
    },
    shown: {
      opacity: 1,
      x: 0,
      y: 0,
      z: 0,
      rotateX: 0,
      rotateY: 0,
      rotateZ: 0,
      scale: 1,
      transition: {
        duration: 0.78,
        ease: [0.18, 0.72, 0.24, 1.06],
        // Opacity finishes in the first ~18% so the glyph is painted early; the
        // travel continues underneath it. This is what keeps LCP honest.
        opacity: { duration: 0.14 },
      },
    },
  };
}

export function AnimatedTagline({ text, className }: { text: string; className?: string }) {
  // Collapse whitespace runs before splitting. HTML collapses them when rendering
  // anyway, so a double space in the configured tagline would otherwise produce an
  // empty animated span and an aria-label that does not match what is on screen.
  const normalised = text.replace(/\s+/g, ' ').trim();
  const words = normalised.split(' ');
  const totalCharacters = Math.max(1, normalised.replace(/ /g, '').length - 1);

  // Accumulates across the whole sentence, not per word, so the assembly reads as one
  // continuous convergence rather than restarting at each space.
  let characterIndex = 0;

  return (
    <m.span
      aria-label={normalised}
      className={`char-stage ${className ?? ''}`}
      variants={CONTAINER}
      initial="hidden"
      animate="shown"
    >
      {words.map((word, wordIndex) => (
        <Fragment key={`${word}-${wordIndex}`}>
          <span className="char-word" aria-hidden="true">
            {[...word].map((character, index) => {
              const variants = glyphVariants(characterIndex);
              const color = gradientAt(characterIndex / totalCharacters);
              characterIndex += 1;
              return (
                <m.span
                  key={`${character}-${index}`}
                  className="char"
                  style={{ color }}
                  variants={variants}
                  /*
                   * Framer writes `opacity:0` into the server HTML and `opacity:"0"` on
                   * the first client render — a number against the string form of the
                   * same number, produced by its own style serialiser, on every one of
                   * the thirty glyphs.
                   *
                   * There is no way to make the two agree from outside the library: the
                   * variant takes a number because that is what an animation
                   * interpolates. The values are semantically identical and the DOM is
                   * correct either way, which is precisely the case this attribute
                   * exists for.
                   *
                   * Scoped to the glyph rather than the container on purpose. It
                   * silences every mismatch on this element, so it must cover as little
                   * as possible — the colour is NOT relying on it, and is emitted in
                   * Framer's canonical form so that it genuinely matches.
                   */
                  suppressHydrationWarning
                >
                  {character}
                </m.span>
              );
            })}
          </span>
          {/*
           * The space lives BETWEEN the word spans, not inside them.
           *
           * `.char-word` is an inline-block, and a browser trims whitespace at the
           * end of an inline-block box — so a space placed as the last child is
           * simply deleted, and every word runs into the next
           * ("Liveattendance,honestlyrecorded."). Between two inline-blocks it is
           * ordinary inline content and renders normally.
           *
           * A real space, not &nbsp;, so the line can still wrap here and the text
           * copies to the clipboard correctly.
           */}
          {wordIndex < words.length - 1 ? ' ' : null}
        </Fragment>
      ))}
    </m.span>
  );
}

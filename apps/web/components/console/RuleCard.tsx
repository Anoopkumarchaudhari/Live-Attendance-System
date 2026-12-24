'use client';

import { useId } from 'react';
import { Collapse } from '../motion/FormStep';

/**
 * A Rules card that folds shut.
 *
 * NINE CARDS, EACH A SCREEN TALL once it has a group or two, and an owner who came to
 * change the paid-leave allowance scrolled past all of them to find it. Folded, a card
 * is its heading and one line saying what the rule currently is — the whole page fits
 * on a phone — and opening it is where the fields and the explanations live.
 *
 * The same ivory chrome as `Card`, which is every card in the Android app.
 *
 * THE WHOLE HEADING IS THE BUTTON, with aria-expanded and aria-controls, so it works
 * from a keyboard and announces its state. The "Unsaved" mark sits in the heading so a
 * card folded with changes inside it cannot look finished.
 */
export function RuleCard({
  title,
  meta,
  summary,
  open,
  onToggle,
  dirty = false,
  children,
}: {
  title: string;
  /** Right-aligned mono annotation, e.g. "Rule 01". */
  meta: string;
  /** What the rule currently says, in one line — shown whether open or shut. */
  summary: string;
  open: boolean;
  onToggle: () => void;
  /** Changes inside that have not been saved. */
  dirty?: boolean;
  children: React.ReactNode;
}) {
  const bodyId = useId();

  return (
    <section
      className="relative rounded-card border border-line/60 bg-surface shadow-card lg:shadow-none"
    >
      <h2 className="m-0">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={bodyId}
          className={`flex w-full items-start justify-between gap-4 border-b px-5 pb-3 pt-4 text-left ${
            open ? 'border-hairline' : 'border-b-transparent'
          }`}
        >
          <span className="min-w-0 flex-1">
            <span className="block font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
              {title}
            </span>
            <span className="mt-0.5 block text-label text-ink2">{summary}</span>
          </span>
          <span className="flex shrink-0 items-center gap-3 pt-0.5">
            {dirty && (
              <span className="rounded-pill bg-warn-soft/18 px-2 py-0.5 text-label font-medium text-warn">
                Unsaved
              </span>
            )}
            <span className="tnum hidden font-mono text-label uppercase tracking-[0.12em] text-brand-ink sm:inline">
              {meta}
            </span>
            <Chevron open={open} className="h-5 w-5" />
          </span>
        </button>
      </h2>

      <Collapse open={open}>
        <div id={bodyId} className="p-5">
          {children}
        </div>
      </Collapse>
    </section>
  );
}

/**
 * The fold mark: a chevron pointing down when shut, up when open. One glyph for the
 * cards and for the groups inside them, so the two folds read as the same gesture.
 */
export function Chevron({
  open,
  className = 'h-5 w-5',
}: {
  open: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block text-ink3 transition-transform duration-base ease-out motion-reduce:transition-none ${
        open ? 'rotate-180' : ''
      } ${className}`}
    >
      <svg viewBox="0 0 20 20" className="h-full w-full">
        <path
          d="M5 8l5 5 5-5"
          className="stroke-current"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      </svg>
    </span>
  );
}

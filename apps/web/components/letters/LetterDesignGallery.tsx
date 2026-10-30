'use client';

import { LetterDocument, LETTER_DESIGNS, type LetterDocumentProps } from './LetterDocument';
import { ScaledLetter } from './ScaledLetter';

/**
 * The ten designs, each drawn with THIS company's letter.
 *
 * NOT TEN PICTURES OF A SAMPLE COMPANY. Every thumbnail is the real document component,
 * given the owner's own logo, name and wording — so what they are choosing between is ten
 * versions of their letter, and the one they pick looks exactly like its thumbnail,
 * because it is the same code at a different scale.
 *
 * A RADIOGROUP, because that is the question being asked: exactly one of these. Each tile
 * is a real button, so the choice is reachable from a keyboard and announced as
 * "Classic, 1 of 10, selected".
 */
export function LetterDesignGallery({
  letter,
  selected,
  onSelect,
  disabled = false,
}: {
  /** Everything a design is drawn with, except which design. */
  letter: Omit<LetterDocumentProps, 'design' | 'maxPages'>;
  selected: number;
  onSelect: (design: number) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Letter design"
      className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-5"
    >
      {LETTER_DESIGNS.map((design) => {
        const active = design.id === selected;
        return (
          <button
            key={design.id}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onSelect(design.id)}
            className={`group rounded-card border p-2 text-left transition-colors duration-micro focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-sub/40 ${
              active
                ? 'border-brand bg-brand-wash'
                : 'border-line bg-surface hover:border-brand-sub/60'
            }`}
          >
            {/*
             * `pointer-events-none`, so the sheet inside cannot swallow the click meant
             * for the tile — and so nobody can select the letter's text out of a
             * thumbnail a quarter of its size.
             */}
            <div className="pointer-events-none overflow-hidden rounded-ctl border border-line bg-white">
              <ScaledLetter firstSheetOnly>
                <LetterDocument {...letter} design={design.id} maxPages={1} />
              </ScaledLetter>
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2 px-1">
              <span className="font-display text-body font-semibold uppercase tracking-wide text-ink">
                {design.name}
              </span>
              <span className="tnum font-mono text-label text-ink3">
                {String(design.id).padStart(2, '0')}
              </span>
            </div>
            <p className="px-1 text-label text-ink3">{design.blurb}</p>
            {/* Said in words as well as colour: the tint alone is not a state a
                colour-blind owner, or a greyscale print of this screen, can read. */}
            <p
              className={`mt-1 px-1 text-label font-medium ${
                active ? 'text-brand-ink' : 'invisible'
              }`}
            >
              ✓ Selected
            </p>
          </button>
        );
      })}
    </div>
  );
}

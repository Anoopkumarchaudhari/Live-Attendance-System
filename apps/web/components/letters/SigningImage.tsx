'use client';

import { useRef } from 'react';

/**
 * One uploaded mark on a letter — the owner's signature, the company stamp, or an
 * employee's signature — with the buttons to set and remove it.
 *
 * A FILE, NOT A DRAWING PAD. A signature drawn with a finger on a phone screen is not the
 * signature on anybody's bank mandate, and a stamp cannot be drawn at all. What a company
 * actually has is a photo or a scan of each, so that is what this takes.
 *
 * IT DOES NOT UPLOAD. What happens to the file is the caller's business: the owner's two
 * are stored (components/letters/LetterDesigner), an employee's is used for the one letter
 * on screen and kept nowhere. This is only the well and the two buttons, so the three
 * look and behave alike.
 */

const ACCEPT = 'image/png,image/jpeg,image/webp';

export function SigningImage({
  title,
  description,
  url,
  busy,
  onPick,
  onRemove,
}: {
  title: string;
  description: string;
  /** What is set now, or null. */
  url: string | null;
  busy: boolean;
  onPick: (file: File) => void;
  onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);

  return (
    <div className="flex flex-wrap items-center gap-4">
      {/*
       * A CHEQUERED WELL, for the reason the logo has one: it is the only way to SEE that
       * the paper around the mark was made transparent. On a plain white tile a signature
       * with a white box behind it looks identical to one without.
       */}
      <div
        className="flex h-24 w-36 shrink-0 items-center justify-center overflow-hidden rounded-ctl border border-line"
        style={{
          backgroundImage:
            'linear-gradient(45deg, rgb(128 128 128 / 0.18) 25%, transparent 25%, transparent 75%, rgb(128 128 128 / 0.18) 75%), linear-gradient(45deg, rgb(128 128 128 / 0.18) 25%, transparent 25%, transparent 75%, rgb(128 128 128 / 0.18) 75%)',
          backgroundSize: '12px 12px',
          backgroundPosition: '0 0, 6px 6px',
        }}
      >
        {url ? (
          <img src={url} alt={title} className="h-full w-full object-contain p-2" />
        ) : (
          <span className="text-label text-ink3">Not set</span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <p className="font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-label text-ink3">{description}</p>

        <div className="mt-3 flex flex-wrap gap-2">
          {/* Kept out of the layout but focusable — see CompanyLogo for why `sr-only`. */}
          <input
            ref={input}
            type="file"
            accept={ACCEPT}
            className="sr-only"
            aria-label={`${title} image`}
            onChange={(event) => {
              const file = event.target.files?.[0];
              // Cleared immediately, so picking the SAME file again after a failure
              // still fires a change event.
              event.target.value = '';
              if (file) onPick(file);
            }}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => input.current?.click()}
            className="btn btn-secondary btn-sm"
          >
            {busy ? 'Working…' : url ? 'Replace' : 'Upload'}
          </button>
          {url && (
            <button
              type="button"
              disabled={busy}
              onClick={onRemove}
              className="btn btn-ghost btn-sm"
            >
              Remove
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

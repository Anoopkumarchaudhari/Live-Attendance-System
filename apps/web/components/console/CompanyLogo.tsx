'use client';

import { useRef, useState } from 'react';
import { authedFetch } from '../../lib/useApi';
import { useAlert } from '../ui/AlertDialog';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { env } from '../../lib/env';

/**
 * The company's own logo, set by the owner (§8.2).
 *
 * A FILE, NOT A CAMERA — the one image in this product that is uploaded. A profile photo
 * is taken live because it is the face attendance is matched against, and a file from a
 * disk says nothing about who chose it. A logo is the opposite kind of thing: a document
 * the company already owns, drawn months ago by somebody who is not in the room. Asking
 * for it to be photographed with a webcam would be absurd.
 *
 * THE BYTES NEVER TOUCH THE API (invariant 9). The same three-step pipeline every punch
 * photo uses: ask for a presigned URL, PUT the image straight to storage, then send the
 * server the key it generated. What differs is the last step's route and the fact that
 * the file is a PNG.
 */

/**
 * The longest edge, in pixels.
 *
 * The logo is drawn at 28px in the console header and about 90px on the payslip, so 512
 * is already generous — it covers a 3× retina payslip print with room over. Beyond that
 * every extra pixel is bytes nobody sees, and a 4000px master from a designer would blow
 * the upload ceiling for no visible gain.
 */
const MAX_EDGE = 512;

/** Matches MAX_LOGO_BYTES in the API's storage service, which is what actually rejects. */
const MAX_BYTES = 768 * 1024;

const ACCEPT = 'image/png,image/jpeg,image/webp';

/**
 * Re-encodes whatever was picked into a bounded PNG.
 *
 * PNG BECAUSE OF THE ALPHA CHANNEL. A logo is usually flat colour on transparency, and
 * it has to sit on the navy console header AND on white payslip paper. Re-encoding to
 * JPEG — which has no alpha — fills the transparent pixels, and the result is invisible
 * on paper and a white brick in the header. The same reason the canvas is never filled.
 *
 * Doing this in the browser rather than server-side keeps invariant 9 intact: there is
 * no size at which the API has to receive image bytes to shrink them.
 */
async function toBoundedPng(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser could not process the image.');
    // No fillRect first: the canvas starts fully transparent, and that is the point.
    context.drawImage(bitmap, 0, 0, width, height);

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) =>
          blob
            ? resolve(blob)
            : reject(new Error('The image could not be read. Try a PNG or JPEG.')),
        'image/png',
      );
    });
  } finally {
    // Frees the decoded bitmap immediately rather than at the next GC. A 4000px source
    // is ~64 MB of RGBA, and an owner trying three files in a row would hold all three.
    bitmap.close();
  }
}

export function CompanyLogo({
  logoUrl,
  companyName,
  onChanged,
}: {
  logoUrl: string | null;
  companyName: string;
  /** Called once the server has the new key, so the page can refetch its own copy. */
  onChanged: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  /**
   * Removing the logo asks first. It is one tap on a small button, and what it changes
   * is every payslip and every printed attendance sheet from that moment on — documents
   * that leave the building with the company's mark on them, or now without it.
   */
  const [confirming, setConfirming] = useState(false);
  const alert = useAlert();

  async function upload(file: File) {
    setBusy(true);
    /*
     * `alert.run` rather than a hand-rolled try/catch, so the server's own wording — the
     * size ceiling, the rejected key — reaches the owner instead of being flattened into
     * "could not save".
     */
    await alert.run(async () => {
      const png = await toBoundedPng(file);

      /*
       * CHECKED HERE TOO, though the server is what enforces it. Failing before a
       * 700 KB upload is kinder than failing after one, and this is the only place that
       * can say "the logo is still too big AFTER we shrank it", which points at the
       * right fix: a photographic logo, not a flat one.
       */
      if (png.size > MAX_BYTES) {
        throw new Error(
          `That image is still ${Math.round(png.size / 1024)} KB after resizing, over the ` +
            `${Math.floor(MAX_BYTES / 1024)} KB limit. A logo saved as flat colour rather ` +
            `than a photograph will be a fraction of this.`,
        );
      }

      const issued = await authedFetch<{ url: string; photoKey: string }>(
        '/attendance/upload-url',
        // `logo`, so the server keys it under logos/ — outside the punches/ prefix that
        // is purged daily, and signed as a PNG rather than a JPEG.
        { method: 'POST', body: { purpose: 'logo', contentLength: png.size } },
      );

      const put = await fetch(issued.url, {
        method: 'PUT',
        body: png,
        // Must match what the server signed, or storage rejects the PUT outright.
        headers: { 'Content-Type': 'image/png' },
      });
      if (!put.ok) throw new Error('The logo could not be uploaded. Try again.');

      await authedFetch('/owner/company/logo', {
        method: 'PUT',
        body: { photoKey: issued.photoKey },
      });

      onChanged();
      alert.show({
        tone: 'success',
        title: 'Logo saved',
        message: 'It now appears on the console header and on every payslip.',
      });
    });
    setBusy(false);
  }

  async function remove() {
    setConfirming(false);
    setBusy(true);
    await alert.run(async () => {
      await authedFetch('/owner/company/logo', { method: 'DELETE' });
      onChanged();
      alert.show({
        tone: 'success',
        title: 'Logo removed',
        message: 'Screens go back to showing the app mark.',
      });
    });
    setBusy(false);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-4">
        {/*
         * A CHEQUERED WELL behind the mark, not a plain surface. A logo with a
         * transparent background looks identical to one with a white background on a
         * white card — and they are not identical anywhere else in the product. This is
         * the only screen that can show the difference before it turns up on a navy
         * header as a white brick.
         */}
        <div
          className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-ctl border border-line"
          style={{
            backgroundImage:
              'linear-gradient(45deg, rgb(128 128 128 / 0.18) 25%, transparent 25%, transparent 75%, rgb(128 128 128 / 0.18) 75%), linear-gradient(45deg, rgb(128 128 128 / 0.18) 25%, transparent 25%, transparent 75%, rgb(128 128 128 / 0.18) 75%)',
            backgroundSize: '12px 12px',
            backgroundPosition: '0 0, 6px 6px',
          }}
        >
          {logoUrl ? (
            /*
             * A plain <img>, not next/image: the source is a short-lived signed link to
             * a private bucket, which is exactly the thing next/image cannot fetch and
             * cache from. `object-contain`, never cover — a cropped logo is a defaced one.
             */
            <img
              src={logoUrl}
              alt={`${companyName} logo`}
              className="h-full w-full object-contain p-1.5"
            />
          ) : (
            <img
              src={env.NEXT_PUBLIC_APP_LOGO_URL}
              alt=""
              className="h-8 w-auto opacity-40"
            />
          )}
        </div>

        <div className="min-w-0">
          <p className="text-body text-ink2">
            {logoUrl
              ? 'Shown in the console header and on every payslip.'
              : `No logo set — screens show the ${env.NEXT_PUBLIC_APP_NAME} mark instead.`}
          </p>
          <p className="mt-1 text-label text-ink3">
            PNG, JPEG or WebP. It is resized to {MAX_EDGE}px and stored as a PNG, so a
            transparent background stays transparent.
          </p>

          <div className="mt-3 flex flex-wrap gap-2">
            {/*
             * A real <input type="file">, kept out of the layout and driven by the
             * button. Hidden with `sr-only` rather than display:none, so it is still
             * focusable and a keyboard user can reach the picker.
             */}
            <input
              ref={input}
              type="file"
              accept={ACCEPT}
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                // Cleared immediately, so picking the SAME file again after a failure
                // still fires a change event.
                event.target.value = '';
                if (file) void upload(file);
              }}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => input.current?.click()}
              className="btn btn-primary btn-sm"
            >
              {busy ? 'Working…' : logoUrl ? 'Replace logo' : 'Upload logo'}
            </button>

            {logoUrl && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirming(true)}
                className="btn btn-secondary btn-sm"
              >
                Remove
              </button>
            )}
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={confirming}
        destructive
        title="Remove the company logo?"
        message={
          'The console header and every payslip and attendance sheet go back to the app mark.' +
          '\n\nThe file is deleted, so putting it back means uploading it again.'
        }
        confirmLabel="Remove"
        busy={busy}
        busyLabel="Removing…"
        onConfirm={() => void remove()}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}

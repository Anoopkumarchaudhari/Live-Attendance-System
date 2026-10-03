import { authedFetch } from '../../lib/useApi';
import { toBoundedPng } from '../../lib/boundedPng';

/**
 * A signature or a stamp, from the file somebody picked to a PNG a letter can print.
 *
 * 640px ON THE LONGEST EDGE. The widest either is ever drawn is 50mm, which is about 600
 * dots on an office printer — so this is the size past which more pixels are bytes nobody
 * can see, and it keeps a phone photo of a signature from arriving at four megabytes.
 */
const MAX_EDGE = 640;

/** Matches MAX_LOGO_BYTES in the API's storage service, which is what actually rejects. */
const MAX_BYTES = 768 * 1024;

/** Resized, and with the paper around the mark made transparent — see lib/boundedPng. */
export async function letterImagePng(file: File): Promise<Blob> {
  const png = await toBoundedPng(file, { maxEdge: MAX_EDGE, clearPaper: true });

  // Checked here too, though the server enforces it: failing before the upload is kinder
  // than failing after it, and this is the only place that can say what to do instead.
  if (png.size > MAX_BYTES) {
    throw new Error(
      `That image is still ${Math.round(png.size / 1024)} KB after resizing, over the ` +
        `${Math.floor(MAX_BYTES / 1024)} KB limit. Crop it closer to the signature or ` +
        `stamp, so there is less blank paper around it.`,
    );
  }
  return png;
}

/**
 * Stores one of the owner's letter images and returns the key the server generated.
 *
 * THE BYTES NEVER TOUCH THE API (invariant 9) — the logo's three steps, with `letter` as
 * the purpose: ask for a presigned URL, PUT the PNG straight to storage, and hand the
 * caller the key to claim. Claiming it is the caller's step, because that is the request
 * that says WHICH of the two images this is.
 */
export async function uploadLetterImage(file: File): Promise<string> {
  const png = await letterImagePng(file);

  const issued = await authedFetch<{ url: string; photoKey: string }>(
    '/attendance/upload-url',
    { method: 'POST', body: { purpose: 'letter', contentLength: png.size } },
  );

  const put = await fetch(issued.url, {
    method: 'PUT',
    body: png,
    // Must match what the server signed, or storage rejects the PUT outright.
    headers: { 'Content-Type': 'image/png' },
  });
  if (!put.ok) throw new Error('The image could not be uploaded. Try again.');

  return issued.photoKey;
}

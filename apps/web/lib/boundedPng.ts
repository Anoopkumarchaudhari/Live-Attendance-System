/**
 * Re-encodes whatever was picked into a bounded PNG, in the browser.
 *
 * PNG BECAUSE OF THE ALPHA CHANNEL. A logo is usually flat colour on transparency, and
 * it has to sit on the navy console header AND on white payslip paper. Re-encoding to
 * JPEG — which has no alpha — fills the transparent pixels, and the result is invisible
 * on paper and a white brick in the header. The same reason the canvas is never filled.
 *
 * Doing this in the browser rather than server-side keeps invariant 9 intact: there is
 * no size at which the API has to receive image bytes to shrink them.
 *
 * SHARED, because a letter's signature and stamp are uploaded the same way as the logo
 * (components/console/CompanyLogo.tsx, components/letters/SigningImage.tsx) and two copies
 * of the resize would be two places to free the bitmap, or to forget to.
 */
export async function toBoundedPng(
  file: File,
  options: {
    /** The longest edge of the result, in pixels. Never scaled UP to it. */
    maxEdge: number;
    /**
     * Turn the paper the image was scanned on transparent — see `clearPaper`. For a
     * signature or a stamp. NEVER for a logo, which may be white on purpose.
     */
    clearPaper?: boolean;
  },
): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, options.maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser could not process the image.');
    // No fillRect first: the canvas starts fully transparent, and that is the point.
    context.drawImage(bitmap, 0, 0, width, height);

    if (options.clearPaper) {
      const image = context.getImageData(0, 0, width, height);
      clearPaper(image.data);
      context.putImageData(image, 0, 0);
    }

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

/** At or above this, a pixel is paper and becomes fully transparent. */
const PAPER = 232;
/** Below this, a pixel is ink and is left exactly as it is. */
const INK = 184;

/**
 * Makes the white paper around a signature or a stamp transparent, in place.
 *
 * WHY. Nobody has a signature as a transparent PNG. They have a photo of a signature on a
 * sheet of paper, or a scan of a rubber stamp — an image whose background is a white
 * rectangle. Printed as it is, that rectangle is invisible on a blank page and a white
 * box the moment it overlaps anything, which is exactly what a stamp is supposed to do:
 * sit half across the signature and the line under it.
 *
 * HOW. The DARKEST of a pixel's three channels decides. Blue ballpoint and red stamp ink
 * are each bright in one channel, so an average would call them paper; the minimum does
 * not, because ink of any colour is dark in at least one. Between the two thresholds the
 * alpha is ramped rather than cut, which is what keeps the soft edge of a pen stroke
 * from turning into a staircase.
 *
 * AN IMAGE THAT ALREADY HAS TRANSPARENCY IS LEFT ALONE. Somebody who went to the trouble
 * of preparing one knows what they want, and its white parts may be deliberate.
 *
 * Exported for the test: `data` is the RGBA array of an ImageData, four bytes a pixel.
 */
export function clearPaper(data: Uint8ClampedArray): void {
  for (let i = 3; i < data.length; i += 4) {
    if ((data[i] ?? 255) < 250) return;
  }

  for (let i = 0; i < data.length; i += 4) {
    const darkest = Math.min(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0);
    if (darkest >= PAPER) {
      data[i + 3] = 0;
    } else if (darkest > INK) {
      data[i + 3] = Math.round((255 * (PAPER - darkest)) / (PAPER - INK));
    }
  }
}

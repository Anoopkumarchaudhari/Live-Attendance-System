/**
 * Printing a document that has a letterhead on it.
 *
 * The browser's own "Save as PDF" is this app's download path — no PDF library in the
 * bundle, no server-side renderer to keep in step with the markup — and that puts one
 * awkward constraint on every printable document: the logo is fetched from a signed
 * URL, and a browser asked to print while that image is still in flight prints the GAP
 * where it should have been, on every one of the sheets behind it.
 */

/**
 * Resolves once the logo has loaded, failed, or taken too long.
 *
 * RESOLVED ON ERROR, NEVER REJECTED, and capped at three seconds. A logo that 404s or a
 * link that hangs must cost the download its letterhead — never the download itself.
 * Somebody waiting on a month of attendance does not care that the mark is missing;
 * they care a great deal if pressing the button did nothing.
 */
export function whenLogoReady(src: string | null | undefined): Promise<void> {
  if (!src) return Promise.resolve();

  return new Promise((resolve) => {
    const image = new Image();
    const timer = setTimeout(resolve, 3000);
    const finish = () => {
      clearTimeout(timer);
      resolve();
    };
    image.onload = finish;
    image.onerror = finish;
    image.src = src;
  });
}

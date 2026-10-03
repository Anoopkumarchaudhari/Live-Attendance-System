import { whenLogoReady } from '../../lib/print';

/**
 * Sends the letter that is mounted in <LetterPrintHost> to the printer — which, for
 * nearly everybody, means "Save as PDF".
 *
 * SHARED, because a letter is downloaded from two places: the screen that makes it and
 * the list of saved ones. Both have the same two things to get right, and a second copy
 * of this would be the one that forgot one of them.
 *
 * WAIT FOR EVERY IMAGE THE LETTER PRINTS. A browser asked to print while a signed link is
 * still in flight prints the gap where the image should be — and on a letter that gap is
 * the signature. `whenLogoReady` never rejects and gives up after three seconds, so a
 * missing image costs the letter that image and never the download.
 *
 * THE TAB'S TITLE IS THE PDF'S FILE NAME. "Save as PDF" offers whatever the document is
 * called, and thirty letters all saved as the console's page title is thirty files nobody
 * can tell apart. It is put back as soon as the dialog closes.
 */
export async function printLetter(
  title: string,
  images: readonly (string | null | undefined)[],
): Promise<void> {
  await Promise.all(images.map((src) => whenLogoReady(src)));

  const previous = document.title;
  document.title = title;
  const restore = () => {
    document.title = previous;
    window.removeEventListener('afterprint', restore);
  };
  window.addEventListener('afterprint', restore);

  window.print();
}

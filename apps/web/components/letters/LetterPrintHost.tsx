'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Where the letter that will be printed lives until it is.
 *
 * LIKE <PrintSheet>, AND DIFFERENT IN ONE WAY THAT MATTERS. Both portal a document to the
 * body so that no `print:hidden` ancestor can switch it off. PrintSheet keeps its document
 * `display: none` until print — which is right for a payslip, whose layout does not depend
 * on anything it has to find out about itself.
 *
 * A letter's does. Each page MEASURES ITSELF and tightens its type until it fits on one
 * sheet (see `LetterSheet`), and an element that is `display: none` has no size to
 * measure. Under PrintSheet the copy that is printed could not fit itself: it fell back
 * to an estimate, the estimate was a line out, and a page that looked right in the
 * preview came out of the printer with its page number on a sheet of its own.
 *
 * So this copy is LAID OUT, off the left edge of the window and invisible, from the
 * moment there is a letter to print. It measures and fits exactly as the preview does —
 * same width, same fonts, same answer — and print only has to bring it into view.
 * The geometry is in globals.css (`.letter-print-host`), where the print rules live.
 *
 * `aria-hidden`: it is a second copy of the letter already on screen, and a screen reader
 * should not read the whole letter out twice.
 */
export function LetterPrintHost({ children }: { children: React.ReactNode }) {
  /*
   * MOUNTED FROM AN EFFECT, not on the first render. A portal has no counterpart in the
   * server's HTML, so rendering one during hydration is a mismatch — React throws the
   * whole tree away and builds it again on the client. Waiting one effect means the
   * first render is `null` on both sides and the portal arrives afterwards, as an
   * ordinary update. It also covers the server render itself, where there is no
   * document to portal into.
   */
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  return createPortal(
    <div className="letter-print-host" aria-hidden="true">
      {children}
    </div>,
    document.body,
  );
}

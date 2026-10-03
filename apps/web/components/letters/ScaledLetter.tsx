'use client';

import { useLayoutEffect, useRef, useState } from 'react';

/**
 * A sheet of A4, shrunk to fit whatever column it is put in.
 *
 * THE LETTER IS LAID OUT AT ITS REAL SIZE AND THEN SCALED, never laid out small. A preview
 * drawn at a narrower width would wrap its lines in different places from the page that
 * comes out of the printer, and the one promise a preview makes is that it does not. So
 * the document inside is always 210mm wide, and the only thing that changes is a
 * transform — which moves pixels and leaves the layout alone.
 *
 * WHY THE OUTER BOX IS GIVEN A HEIGHT. A transform does not change the space an element
 * takes up: a sheet scaled to a quarter still reserves its full height, and the gallery
 * would be ten thumbnails a metre apart. The inner layer is taken out of the flow, and
 * the outer one is set to the height the scaled letter actually covers.
 */
export function ScaledLetter({
  children,
  firstSheetOnly = false,
}: {
  children: React.ReactNode;
  /**
   * Hold the box to one sheet's proportions whatever is inside it — for a thumbnail,
   * which must stay the same shape as its neighbours even when a design runs long.
   */
  firstSheetOnly?: boolean;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ scale: number; height: number } | null>(null);

  useLayoutEffect(() => {
    const frame = outer.current;
    const sheet = inner.current;
    if (!frame || !sheet) return;

    const measure = () => {
      // offsetWidth/Height are LAYOUT sizes: they ignore the transform, so reading them
      // back after scaling does not feed the scale into itself.
      if (sheet.offsetWidth === 0) return;
      const scale = frame.clientWidth / sheet.offsetWidth;
      setFit({ scale, height: sheet.offsetHeight * scale });
    };

    measure();
    // Both: the column narrows when the rail opens, and the letter grows as it is typed.
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(sheet);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={outer}
      className="relative w-full overflow-hidden"
      style={
        firstSheetOnly
          ? { aspectRatio: '210 / 296' }
          : fit
            ? { height: `${fit.height}px` }
            : undefined
      }
    >
      <div
        ref={inner}
        className="absolute left-0 top-0 origin-top-left"
        style={{
          transform: `scale(${fit?.scale ?? 1})`,
          // Hidden until measured, so the first paint is not a full-size sheet that
          // then snaps down to fit.
          visibility: fit ? 'visible' : 'hidden',
        }}
      >
        {children}
      </div>
    </div>
  );
}

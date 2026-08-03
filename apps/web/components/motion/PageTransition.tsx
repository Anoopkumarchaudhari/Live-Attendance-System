'use client';

import { m } from 'framer-motion';
import { usePathname } from 'next/navigation';

/**
 * Whole-page entrance, re-run on every route change.
 *
 * Keyed on the pathname, so navigating from /terms to /privacy remounts the wrapper
 * and replays the animation. Without the key the element persists across routes and
 * only ever animates once, on first load.
 *
 * Deliberately NOT AnimatePresence with an exit animation. An exit would have to
 * finish before the next route is allowed to paint, which adds real latency to every
 * navigation and — worse — fights Next's own scroll restoration, leaving the new page
 * arriving at the previous page's scroll offset. A one-way entrance costs nothing and
 * has neither problem.
 *
 * The movement is small on purpose: this fires on every navigation, and an effect you
 * see fifty times a session should be barely noticeable.
 */
export function PageTransition({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  return (
    <m.div
      data-motion="page"
      key={pathname}
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: [0.22, 0.68, 0.24, 1] }}
    >
      {children}
    </m.div>
  );
}

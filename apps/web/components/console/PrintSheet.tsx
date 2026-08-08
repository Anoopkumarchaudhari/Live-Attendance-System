"use client";

import { createPortal } from "react-dom";

/**
 * A document that exists only for the printer, mounted at the top of the body.
 *
 * WHY A PORTAL RATHER THAN A SIBLING. The screen it belongs to is wrapped in
 * `print:hidden`, which is `display: none` at print time — and that hides every
 * descendant no matter what they ask for. A `print:block` document nested anywhere
 * inside that subtree is simply not printed, and the failure is invisible until somebody
 * presses the button and gets a blank sheet.
 *
 * Rendering to the body sidesteps the whole question: the sheet has no ancestor that can
 * switch it off, now or after the next refactor of the page around it. The dialogs in
 * this app escape their parents the same way, for the same reason.
 */
export function PrintSheet({ children }: { children: React.ReactNode }) {
  /*
   * No document during the server render and the client's first pass. Unreachable in
   * practice — this only mounts once somebody has pressed Download — but createPortal
   * throws rather than degrading, and a crashed render is a blank page.
   */
  if (typeof document === "undefined") return null;

  return createPortal(
    <div className="hidden print:block">{children}</div>,
    document.body,
  );
}

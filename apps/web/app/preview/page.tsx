import type { Metadata } from "next";
import { PreviewClient } from "./PreviewClient";

/**
 * DESIGN_PROMPT.md §8 — "Build each component with a /preview route rendering every
 * state — default, hover, focus, active, disabled, loading, empty, error — before
 * wiring any of it to real data."
 *
 * noindex because this is a real route on a real domain, and a gallery of fake
 * attendance data is not what should come back when someone searches the product name.
 */
export const metadata: Metadata = {
  title: "Component preview — LiveAttendance",
  robots: { index: false, follow: false },
};

export default function PreviewPage() {
  return <PreviewClient />;
}

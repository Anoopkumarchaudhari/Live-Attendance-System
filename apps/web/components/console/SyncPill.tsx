"use client";

import { useEffect, useState } from "react";
import { authedFetch } from "../../lib/useApi";

/**
 * §4.5 — the header sync pill.
 *
 *   green  Synced      orange  3 pending      red  Sync error
 *
 * Every state carries a WORD as well as a colour. Red and green are the pair roughly
 * 8% of men cannot distinguish, and "is my attendance saved?" is not a question to
 * answer with hue alone.
 */

interface SyncStatus {
  state: "synced" | "pending" | "error";
  outboxDepth: number;
  failed: number;
  lastSuccessAt: string | null;
}

const STYLES = {
  synced: "bg-present-soft/10 text-present",
  pending: "bg-absent-soft/10 text-absent",
  error: "bg-leave-soft/10 text-leave",
} as const;

/**
 * The same pill, on the phone header's dark brand band.
 *
 * WHY IT CANNOT REUSE THE ABOVE. `text-present` and friends are chosen against the page
 * SURFACE — a near-white card on the light theme. Measured on the band, light-mode
 * `--present` (#35765B) against the old #3D6FA5 came out at **1.03:1**: the word
 * "Synced" was, in the most literal sense, invisible. It went unnoticed because the
 * band is a phone-only element and the light theme is the one nobody develops in.
 *
 * So the label goes white — 14.3:1 on #042D45 — and the STATE moves to the dot, which
 * keeps its `-soft` value. That is not colour-as-only-cue: the label already spells the
 * state out in words ("Synced", "3 pending", "Sync error"), and role="status" announces
 * it. The dot is reinforcement, which is what colour should be.
 */
const ON_FILL_DOT = {
  synced: "bg-present-soft",
  pending: "bg-absent-soft",
  error: "bg-leave-soft",
} as const;

/**
 * ONE POLL, however many pills are on screen.
 *
 * The shell renders a pill in the phone header and another in the desktop one. They
 * are different markup, not one element restyled, and `lg:hidden` is CSS — both mount,
 * both run their effects, so a per-component interval meant every console page asked
 * the server twice every thirty seconds, forever, for an answer that is identical.
 *
 * Subscribers share a single timer and a single request. The timer starts with the
 * first listener and is cleared with the last, so nothing keeps polling after the
 * console unmounts. `latest` is replayed to a new subscriber immediately, so a second
 * pill renders the known state instead of blinking through null.
 */
const listeners = new Set<(status: SyncStatus) => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let latest: SyncStatus | null = null;

async function pollOnce(): Promise<void> {
  try {
    latest = await authedFetch<SyncStatus>("/sync/status");
    for (const listener of listeners) listener(latest);
  } catch {
    // A failed poll is not itself a sync error — the pill keeps its last known state
    // rather than flashing red because one request was slow.
  }
}

function subscribe(listener: (status: SyncStatus) => void): () => void {
  listeners.add(listener);
  if (latest) listener(latest);

  if (timer === null) {
    void pollOnce();
    timer = setInterval(() => void pollOnce(), 30_000);
  }

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
      // Dropped too: on the next sign-in the first pill must show that session's
      // state, not the previous one's.
      latest = null;
    }
  };
}

export function SyncPill({
  /**
   * True when this pill sits on the phone header's brand band rather than on a page
   * surface. Both are rendered — `lg:hidden` is CSS, so both mount — and the two
   * backgrounds have no colour treatment in common.
   */
  onFill = false,
  /** True in the collapsed sidebar rail, where 68px leaves no room for the word. */
  compact = false,
}: {
  onFill?: boolean;
  compact?: boolean;
} = {}) {
  const [status, setStatus] = useState<SyncStatus | null>(latest);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => subscribe(setStatus), []);

  if (!status) return null;

  const label =
    status.state === "synced"
      ? "Synced"
      : status.state === "error"
        ? "Sync error"
        : `${status.outboxDepth} pending`;

  /*
   * THE COLLAPSED RAIL.
   *
   * 68px has no room for the word, so on screen the dot carries the state alone. That
   * would be colour-as-only-cue if the word were simply dropped — it is not: `title`
   * surfaces it on hover and the sr-only span keeps role="status" announcing "Synced",
   * "3 pending" or "Sync error" exactly as the full pill does.
   *
   * Retry is dropped rather than shrunk. There is no button legible at this width, and
   * the state that needs it is one click on the rail toggle away from being readable.
   */
  if (compact) {
    return (
      <span
        role="status"
        title={label}
        className={`mx-auto flex h-7 w-7 items-center justify-center ${STYLES[status.state]}`}
      >
        {/* Larger than the 6px dot on the full pill: here it is the entire visual. */}
        <span aria-hidden="true" className="h-2 w-2 rounded-pill bg-current" />
        <span className="sr-only">{label}</span>
      </span>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <span
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-label font-medium ${
          onFill ? "bg-white/10 text-white" : STYLES[status.state]
        }`}
        // Announced when it changes, so a backlog appearing is not sighted-only.
        role="status"
      >
        {/*
         * A drawn circle, not a "●" glyph.
         *
         * The state colour belongs on a FILL, which is what the -soft tokens are for and
         * what the lint rule enforces — as text they fail AA, and a bullet character is
         * text however decorative it looks. As a 6px filled dot it is a non-text
         * graphic, needing 3:1 (WCAG 1.4.11), which it clears comfortably on the band.
         * It also renders at a consistent size instead of at the font's mercy.
         */}
        <span
          aria-hidden="true"
          // The hairline ring is on the band only. Measured on #042D45 the amber and
          // green dots clear 1.4.11's 3:1 comfortably, but the red lands at 2.91 — so
          // close that it is not worth arguing about. A white/40 ring gives every dot a
          // defined edge against the field regardless of its own hue.
          className={`h-1.5 w-1.5 shrink-0 rounded-pill ${
            onFill
              ? `${ON_FILL_DOT[status.state]} ring-1 ring-white/40`
              : "bg-current"
          }`}
        />
        {label}
      </span>

      {status.state !== "synced" && (
        <button
          type="button"
          disabled={retrying}
          onClick={() => {
            setRetrying(true);
            void authedFetch("/sync/retry", { method: "POST" })
              .catch(() => {})
              // Re-read straight away rather than leaving the old count on screen for
              // up to thirty seconds after the person asked for it to be cleared.
              .then(() => pollOnce())
              .finally(() => setRetrying(false));
          }}
          /*
           * `btn-on-fill` ONLY on the band. It forces a white label, which is correct
           * over the brand field and invisible over the desktop header's pale surface —
           * where this pill also renders. It was unconditional.
           */
          className={`btn btn-ghost btn-sm ${onFill ? "btn-on-fill" : ""}`}
        >
          {retrying ? "Retrying…" : "Retry now"}
        </button>
      )}
    </div>
  );
}

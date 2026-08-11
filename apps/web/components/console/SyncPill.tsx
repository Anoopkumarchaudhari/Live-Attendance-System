"use client";

import { useEffect, useState } from "react";
import { authedFetch } from "../../lib/useApi";
import { RAIL_ICON, RAIL_ROW } from "./railRow";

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
  pending: "bg-warn-soft/10 text-warn",
  error: "bg-leave-soft/10 text-leave",
} as const;

/**
 * THE DOT'S FILL, on any surface — the brand band, the rail row, the page.
 *
 * A `-soft` token, and deliberately: §1.1 forbids these as text because they fail AA at
 * 4.5:1, but a 6px filled circle is a non-text graphic held to 3:1 (WCAG 1.4.11), which
 * every one of them clears. The word beside it carries the state for anyone reading, so
 * the dot is never the only cue.
 */
const DOT = {
  synced: "bg-present-soft",
  pending: "bg-warn-soft",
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

/**
 * The current sync state, for anything that needs it without drawing a pill.
 *
 * WHY THIS IS EXPORTED. The rail folds sync away behind Settings, so the one caller that
 * has to know the state is the Settings row itself — it badges its own icon when sync is
 * not clean, which is the whole reason hiding the status is safe (see RailSettings).
 *
 * It also keeps the poll alive. A subscriber here holds the shared timer open whether or
 * not the panel below it is open, so unfolding Settings shows the CURRENT state instead
 * of a pill that has to blink through null and wait up to thirty seconds for its first
 * answer.
 */
export function useSyncStatus(): SyncStatus | null {
  const [status, setStatus] = useState<SyncStatus | null>(latest);
  useEffect(() => subscribe(setStatus), []);
  return status;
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
  /**
   * The expanded rail foot, where this is one row in a list rather than a chip floating
   * in a footer.
   *
   * NO CHIP BACKGROUND HERE, and that is the point of the variant rather than an
   * oversight. Beside two account ACTIONS built as plain rows, a filled pill is the one
   * thing in the block that looks pressable — and it is the one thing that is not. The
   * dot still carries the state and the row still announces it; what is dropped is the
   * affordance it never earned.
   */
  row = false,
}: {
  onFill?: boolean;
  compact?: boolean;
  row?: boolean;
} = {}) {
  const [status, setStatus] = useState<SyncStatus | null>(latest);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => subscribe(setStatus), []);

  /** Flush the outbox now. Shared by both variants — one behaviour, two shapes. */
  const retry = () => {
    setRetrying(true);
    return authedFetch("/sync/retry", { method: "POST" })
      .catch(() => {})
      // Re-read straight away rather than leaving the old count on screen for up to
      // thirty seconds after the person asked for it to be cleared.
      .then(() => pollOnce())
      .finally(() => setRetrying(false));
  };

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

  /*
   * THE RAIL ROW.
   *
   * Same geometry as the nav items above and the two account rows below, so the dot
   * lands in the icon column and "Synced" lands in the label column. The state colour
   * moves to the dot alone — as a 6px non-text graphic it needs 3:1 rather than 4.5:1,
   * and it is the only thing here that has to change colour at all.
   *
   * Retry drops to its OWN line rather than sitting beside a label. "3 pending" plus a
   * "Retry now" button does not fit across 232px minus the rail's padding, and the old
   * footer solved that by wrapping — which is what left the whole block ragged.
   */
  if (row) {
    return (
      <div className="flex flex-col">
        <span role="status" className={`${RAIL_ROW} text-ink2`}>
          <span className={RAIL_ICON} aria-hidden="true">
            <span className={`h-2 w-2 rounded-pill ${DOT[status.state]}`} />
          </span>
          <span className="truncate">{label}</span>
        </span>

        {status.state !== "synced" && (
          <button
            type="button"
            disabled={retrying}
            onClick={() => void retry()}
            // Indented to the label column, so it reads as belonging to the line above
            // rather than as a fourth item in the footer.
            className="btn btn-ghost btn-sm mx-2 ml-10 mr-auto"
          >
            {retrying ? "Retrying…" : "Retry now"}
          </button>
        )}
      </div>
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
          // The hairline ring is on the band only. It was measured against the old navy
          // (#042D45), where amber and green cleared 1.4.11's 3:1 comfortably and red
          // landed at 2.91 — close enough not to argue about. The band is now the
          // machined black (#16191D), which is darker still, so every dot gains contrast
          // rather than losing it. The white/40 ring stays: it gives each dot a defined
          // edge against the field regardless of its own hue.
          className={`h-1.5 w-1.5 shrink-0 rounded-pill ${
            onFill
              ? `${DOT[status.state]} ring-1 ring-white/40`
              : "bg-current"
          }`}
        />
        {label}
      </span>

      {status.state !== "synced" && (
        <button
          type="button"
          disabled={retrying}
          onClick={() => void retry()}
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

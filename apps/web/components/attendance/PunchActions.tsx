"use client";

/**
 * §3.4 — the punch pair.
 *
 * Two buttons, Check In and Check Out, side by side and always both visible. Exactly
 * one is ever enabled (see `enabledAction`), and the enabled one broadcasts: concentric
 * waves radiate out of its icon, the way a hotspot signals it is live. The other sits
 * inert and quiet.
 *
 * WHY BOTH ARE DRAWN. A single button that relabels itself is smaller and was the
 * earlier design, but it hides the shape of the day — you cannot see that checking out
 * is what comes next, only that one button currently says something. Showing the pair
 * makes the sequence legible, and disabling rather than hiding the unavailable half
 * keeps the layout still: nothing moves under a thumb when the state changes.
 *
 * WHY THE WAVE. §9 forbids a disabled control with no visible reason, and colour alone
 * cannot carry "this one is live" for the roughly one man in twelve who cannot separate
 * the navy from the red. The motion is a second, non-colour channel — and the caller
 * still renders the reason in words underneath.
 */

export type PunchDirection = "in" | "out";

/**
 * The hotspot mark: a solid centre with two arcs either side, the shape people already
 * read as "broadcasting". Inline SVG for the same reason as the nav icons — no request,
 * no dependency, and it inherits `currentColor` so the disabled state needs no variant.
 */
function HotspotIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
      <path d="M8.4 8.4a5 5 0 0 0 0 7.2M15.6 15.6a5 5 0 0 0 0-7.2" />
      <path d="M5.6 5.6a9 9 0 0 0 0 12.8M18.4 18.4a9 9 0 0 0 0-12.8" />
    </svg>
  );
}

/**
 * The rings. Three, staggered, so the emission reads as continuous rather than a blink.
 *
 * EXPLICITLY SQUARE, and centred on the icon by translate — never `inset-0`.
 *
 * A 999px radius only draws a circle on a square box. Stretched to its container it
 * becomes a stadium, which is how these first rendered as a rounded rectangle around
 * the whole button. Pinning the size here means the shape cannot depend on whatever
 * box the rings happen to resolve against: 48px square, so 999px is always a circle.
 */
function Waves() {
  return (
    <>
      {[0, 600, 1200].map((delay) => (
        <span
          key={delay}
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 top-1/2 h-12 w-12 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/70 animate-[punch-wave_1.8s_ease-out_infinite] motion-reduce:animate-none motion-reduce:opacity-0"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </>
  );
}

const ENABLED: Record<PunchDirection, string> = {
  // Navy for arriving, maroon-red for leaving — the §1.2 punch tokens, unchanged.
  in: "btn-checkin",
  out: "btn-checkout",
};

export function PunchActions({
  enabled,
  busy,
  onPunch,
  /** Why nothing is tappable, when nothing is. §9: never a dead control in silence. */
  disabledReason,
}: {
  enabled: PunchDirection | null;
  busy: boolean;
  onPunch: (direction: PunchDirection) => void;
  disabledReason?: string | undefined;
}) {
  return (
    <div>
      {/* overflow-visible is load-bearing: the waves scale past the button's box. */}
      <div className="grid grid-cols-2 gap-3">
        <PunchButton
          direction="in"
          label="Check in"
          enabled={enabled === "in"}
          busy={busy && enabled === "in"}
          onPunch={onPunch}
        />
        <PunchButton
          direction="out"
          label="Check out"
          enabled={enabled === "out"}
          busy={busy && enabled === "out"}
          onPunch={onPunch}
        />
      </div>

      {enabled === null && disabledReason && (
        <p className="mt-2 text-label text-ink3">{disabledReason}</p>
      )}
    </div>
  );
}

function PunchButton({
  direction,
  label,
  enabled,
  busy,
  onPunch,
}: {
  direction: PunchDirection;
  label: string;
  enabled: boolean;
  busy: boolean;
  onPunch: (direction: PunchDirection) => void;
}) {
  return (
    <button
      type="button"
      disabled={!enabled || busy}
      onClick={() => onPunch(direction)}
      // The label already says which action this is; the state is announced by
      // `disabled`, which a screen reader reads out without extra markup.
      className={`
        btn btn-tile h-28 gap-2 uppercase tracking-[0.06em]
        ${
          enabled
            ? ENABLED[direction]
            : // Same geometry, flat surface. `btn-inert` is why it does not fade to
              // the 45% disabled treatment — see globals.css.
              "btn-inert"
        }
      `}
    >
      {/* The icon and its rings share one box, so the waves stay concentric with the
          mark they come out of however the button is sized. */}
      <span className="relative flex h-12 w-12 shrink-0 items-center justify-center">
        {enabled && !busy && <Waves />}
        <HotspotIcon
          className={`relative h-9 w-9 ${
            enabled
              ? "text-white"
              : // The inert one keeps its own hue at low emphasis, so the pair still
                // reads as "navy = in, red = out" when neither is available.
                direction === "in"
                ? "text-checkin/45"
                : "text-checkout/45"
          }`}
        />
      </span>
      <span className="relative">{busy ? "Recording…" : label}</span>
    </button>
  );
}

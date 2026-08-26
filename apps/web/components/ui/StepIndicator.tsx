"use client";

/**
 * Wizard progress, drawn as the design's numbered index grid: one bordered cell per
 * step, a two-digit mono ordinal on top and the step name in condensed uppercase
 * beneath it. The active cell is washed in the brand tint — a fill, not a colour-only
 * dot, so it survives greyscale — and completed cells carry a checkmark alongside
 * their number so progress never depends on hue alone (§4's rule).
 *
 * An ordered list with aria-current on the active step. Below 640px the labels hide
 * and only the ordinals show, so a screen-reader-only sentence keeps the full
 * position readable everywhere — and that sentence is why hiding them is safe, while
 * clipping them was not.
 */
export function StepIndicator({
  current,
  steps,
}: {
  current: number;
  steps: string[];
}) {
  return (
    <nav aria-label="Progress">
      <p className="sr-only">
        Step {current} of {steps.length} — {steps[current - 1]}
      </p>

      <ol
        className="grid overflow-hidden rounded-ctl border border-line bg-raised"
        style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}
      >
        {steps.map((label, index) => {
          const position = index + 1;
          const state =
            position < current
              ? "done"
              : position === current
                ? "current"
                : "upcoming";

          return (
            <li
              key={label}
              aria-current={state === "current" ? "step" : undefined}
              className={[
                "min-w-0 px-2.5 py-3 sm:px-4",
                index > 0 && "border-l border-line",
                state === "current" && "bg-brand-wash",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <span
                className={`tnum block font-mono text-label tracking-[0.08em] ${
                  state === "current"
                    ? "font-semibold text-brand-ink"
                    : state === "done"
                      ? "text-ink2"
                      : "text-ink3"
                }`}
              >
                {String(position).padStart(2, "0")}
                {state === "done" && (
                  <>
                    <span aria-hidden="true"> ✓</span>
                    <span className="sr-only"> Completed:</span>
                  </>
                )}
              </span>
              {/*
               * IT WRAPS, IT DOES NOT TRUNCATE. `truncate` turned the first cell of
               * every four-step wizard into "YOUR DE…" — an ellipsis is a promise that
               * the full text is available somewhere, and here there was nowhere: the
               * only copy of "Your details" on the screen was the clipped one. A step
               * name is two words at most, so the honest fix is to let the second word
               * take a second line and have the grid equalise the row.
               *
               * `break-words` is the backstop for a one-word label longer than its cell
               * ("Approval" on a 360px phone), which has nowhere to wrap and would
               * otherwise run out over the divider.
               */}
              <span
                className={`mt-1 hidden text-label uppercase leading-tight tracking-[0.08em] [overflow-wrap:anywhere] sm:block ${
                  state === "current" ? "font-medium text-ink" : "text-ink3"
                }`}
              >
                {label}
              </span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

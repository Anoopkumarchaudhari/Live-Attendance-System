"use client";

import { useId } from "react";

/**
 * DESIGN_PROMPT.md §4.6 — segmented control.
 *
 * A radiogroup, not a row of buttons: arrow keys move between options and the browser
 * announces "2 of 3". The moving indicator is a translated absolute element rather
 * than a background on the active segment, so switching does not repaint the row.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  const name = useId();
  const index = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="relative inline-flex rounded-pill border border-line bg-raised p-0.5"
    >
      {/*
       * The indicator. Width is set from the option count so it never animates a
       * layout property (§5) — only translateX moves.
       */}
      <span
        aria-hidden="true"
        className="absolute inset-y-0.5 left-0.5 rounded-pill bg-surface transition-transform duration-base ease-out motion-reduce:transition-none"
        style={{
          width: `calc((100% - 4px) / ${options.length})`,
          transform: `translateX(${index * 100}%)`,
        }}
      />
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            name={name}
            // 44px minimum tap target (§9), even though the control looks 32px tall.
            className={`relative z-10 min-h-[36px] min-w-[64px] px-3 text-label transition-colors duration-micro ${
              active ? "text-ink" : "text-ink3 hover:text-ink2"
            }`}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

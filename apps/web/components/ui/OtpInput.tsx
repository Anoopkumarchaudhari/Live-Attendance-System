"use client";

import { useEffect, useId, useRef } from "react";

/**
 * §3.3 — six single-character inputs, with paste support.
 *
 * Six boxes rather than one field because that is what a code from an SMS or email
 * looks like on every other site, and because it makes a mistyped digit obvious.
 * Paste is explicitly handled: the overwhelmingly common action is copying the whole
 * code, and without an onPaste handler that drops five of the six digits.
 */
export function OtpInput({
  value,
  onChange,
  length = 6,
}: {
  value: string;
  onChange: (value: string) => void;
  length?: number;
}) {
  const groupId = useId();
  const refs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    // Focus the first empty box when the component appears or is cleared after a
    // wrong code, so the user never has to click to retype.
    const index = Math.min(value.length, length - 1);
    refs.current[index]?.focus();
  }, [value, length]);

  const setDigit = (index: number, digit: string) => {
    const next = value.split("");
    next[index] = digit;
    onChange(next.join("").replace(/\D/g, "").slice(0, length));
  };

  return (
    <fieldset>
      <legend className="block text-body font-medium text-ink2">
        Verification code
      </legend>
      <div
        className="mt-2 flex gap-2"
        role="group"
        aria-describedby={`${groupId}-hint`}
      >
        {Array.from({ length }, (_, index) => (
          <input
            key={index}
            ref={(element) => {
              refs.current[index] = element;
            }}
            // One-character boxes still need names a screen reader can read out.
            aria-label={`Digit ${index + 1} of ${length}`}
            inputMode="numeric"
            autoComplete={index === 0 ? "one-time-code" : "off"}
            maxLength={1}
            value={value[index] ?? ""}
            onChange={(event) =>
              setDigit(index, event.target.value.replace(/\D/g, ""))
            }
            onKeyDown={(event) => {
              // Backspace on an empty box steps back, which is what people expect
              // and what makes correcting a typo bearable.
              if (event.key === "Backspace" && !value[index] && index > 0) {
                event.preventDefault();
                refs.current[index - 1]?.focus();
                setDigit(index - 1, "");
              }
            }}
            onPaste={(event) => {
              event.preventDefault();
              const pasted = event.clipboardData
                .getData("text")
                .replace(/\D/g, "");
              if (pasted) onChange(pasted.slice(0, length));
            }}
            className="h-12 w-full border border-line bg-surface text-center font-mono text-lg font-semibold text-ink focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand-sub/30"
          />
        ))}
      </div>
      <p id={`${groupId}-hint`} className="mt-1.5 text-label text-ink3">
        Paste the whole code if you prefer.
      </p>
    </fieldset>
  );
}

"use client";

import { useEffect, useId, useRef } from "react";

/**
 * §3.3 — six single-character inputs, with paste support.
 *
 * Six boxes rather than one field because that is what a code from an SMS or email
 * looks like on every other site, and because it makes a mistyped digit obvious.
 * Paste is explicitly handled: the overwhelmingly common action is copying the whole
 * code, and without an onPaste handler that drops five of the six digits.
 *
 * THE VALUE IS POSITIONAL. Clearing the third box of "123456" used to produce "12456"
 * — every later digit slid one box left, and the person retyping a single wrong digit
 * had to retype the rest. A cleared box now leaves a gap (a space in the string, an
 * empty box on screen) and the digits after it stay where they were. Callers already
 * test the code with /^\d{6}$/ before sending it, so a gap simply keeps the button
 * disabled until it is filled.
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

  /*
   * Focus the FIRST box when the component appears or is cleared after a wrong code, so
   * the user never has to click to retype. Only then: it used to run on every change and
   * jump to the end of the code, which threw focus to the sixth box whenever a middle
   * digit was corrected.
   */
  useEffect(() => {
    if (value === "") refs.current[0]?.focus();
  }, [value]);

  /** The boxes as an array exactly `length` long; a space is an empty box. */
  const chars = Array.from({ length }, (_, i) => (value[i] ?? " ").replace(/\D/, " "));

  const commit = (next: string[]) => {
    // Trailing empties are dropped so a half-typed code has the length typed so far;
    // inner gaps are kept as spaces so nothing shifts.
    onChange(next.join("").replace(/\s+$/, ""));
  };

  const setDigit = (index: number, digit: string) => {
    const next = [...chars];
    next[index] = digit === "" ? " " : digit;
    commit(next);
    if (digit !== "") refs.current[Math.min(index + 1, length - 1)]?.focus();
  };

  const fill = (digits: string) => {
    const clean = digits.replace(/\D/g, "").slice(0, length);
    if (!clean) return;
    onChange(clean);
    refs.current[Math.min(clean.length, length - 1)]?.focus();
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
            value={chars[index]?.trim() ?? ""}
            onChange={(event) => {
              const typed = event.target.value.replace(/\D/g, "");
              // The SMS autofill on a phone drops the WHOLE code into the first box in
              // one change, maxLength notwithstanding. Treat it as the paste it is.
              if (typed.length > 1) fill(typed);
              else setDigit(index, typed);
            }}
            onKeyDown={(event) => {
              // Backspace on an empty box steps back, which is what people expect
              // and what makes correcting a typo bearable.
              if (event.key === "Backspace" && chars[index]?.trim() === "" && index > 0) {
                event.preventDefault();
                refs.current[index - 1]?.focus();
                setDigit(index - 1, "");
              }
              if (event.key === "ArrowLeft" && index > 0) {
                event.preventDefault();
                refs.current[index - 1]?.focus();
              }
              if (event.key === "ArrowRight" && index < length - 1) {
                event.preventDefault();
                refs.current[index + 1]?.focus();
              }
            }}
            onFocus={(event) => event.target.select()}
            onPaste={(event) => {
              event.preventDefault();
              fill(event.clipboardData.getData("text"));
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

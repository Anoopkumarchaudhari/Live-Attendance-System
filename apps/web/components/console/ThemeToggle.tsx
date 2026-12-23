"use client";

import { useEffect, useState } from "react";
import { RAIL_ICON, RAIL_ROW } from "./railRow";

/**
 * Light, Dark, or whatever the phone is set to.
 *
 * WHY THIS EXISTS. The app read `prefers-color-scheme` and obeyed it with no way to
 * disagree. That is the wrong default for this product specifically: a shared tablet
 * mounted by a factory door is in a bright room whatever the tablet's own setting says,
 * and the person punching in on it never opened the settings app. The choice now
 * belongs to whoever is looking at the screen — the app opens LIGHT, and dark is a
 * decision rather than an inheritance.
 *
 * STORED ON THE DEVICE, deliberately, not on the account. Somebody signing in on the
 * door tablet at 6am and on their own phone at 6pm is in two different rooms; a
 * preference that followed them would be wrong in one of them every day. It also costs
 * no migration, no route and no round trip — the choice applies before the next paint
 * rather than after the next fetch.
 *
 * THE ATTRIBUTE IS THE SOURCE OF TRUTH, and it is set twice: here on a click, and by
 * the blocking script in the root layout on every page load. Both write the same thing,
 * which is why a reload does not flash the old theme before catching up.
 */
type Choice = "light" | "dark" | "system";

const KEY = "la.theme";

const OPTIONS: { value: Choice; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

/** Writes the attribute the stylesheet keys on. Kept beside the layout's copy. */
function apply(choice: Choice): void {
  const dark =
    choice === "dark" ||
    (choice === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  if (dark) document.documentElement.setAttribute("data-theme", "dark");
  else document.documentElement.removeAttribute("data-theme");
}

export function ThemeToggle({
  sheet = false,
  /**
   * Just the three segments — no icon, no "Appearance" label, no row padding.
   *
   * FOR A PAGE WITH NO SETTINGS SHEET TO PUT THIS IN. The developer console is the one
   * screen in the product outside both consoles: it has no rail, no More menu and no
   * AppShell, so the two variants above have nowhere to sit. Adding a third rendering
   * beats copying the logic into that page — what must never drift is the localStorage
   * key and the `system` media-query listener below, not the markup around them.
   *
   * The label moves to `aria-label` on the group, so the control is still named for a
   * screen reader when the visible word is gone.
   */
  compact = false,
}: {
  sheet?: boolean;
  compact?: boolean;
}) {
  /*
   * Starts on light (the default when nothing is saved) and corrects itself after mount rather than reading
   * localStorage during render — the server has no idea what this browser chose, and
   * rendering the wrong segment as selected is a hydration mismatch React resolves by
   * throwing the markup away.
   */
  const [choice, setChoice] = useState<Choice>("light");

  useEffect(() => {
    const saved = window.localStorage.getItem(KEY);
    if (saved === "light" || saved === "dark" || saved === "system") {
      setChoice(saved);
    }
  }, []);

  /*
   * WHILE ON 'SYSTEM', THE SYSTEM CAN STILL CHANGE — at sunset, on a schedule, or when
   * somebody flips the switch in another app. Without this listener the page would keep
   * whatever the OS was set to when it loaded, which makes "System" mean "the system,
   * once" and looks like the setting silently stopped working.
   */
  useEffect(() => {
    if (choice !== "system") return;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => apply("system");
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [choice]);

  const pick = (next: Choice) => {
    setChoice(next);
    window.localStorage.setItem(KEY, next);
    apply(next);
  };

  /*
   * The segments, shared by all three renderings. Extracted rather than duplicated
   * because this is the part that carries the behaviour — a second copy is a second
   * place for the `aria-checked` state to fall out of step with `choice`.
   */
  const segments = (
    <div
      role="radiogroup"
      aria-label="Appearance"
      className={`flex rounded-ctl border border-line ${compact ? "p-px" : "p-0.5"}`}
    >
      {OPTIONS.map((option) => {
        const active = choice === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => pick(option.value)}
            className={`rounded-[8px] text-label transition-colors duration-micro ${
              // 28px rather than 36, and sized to its text rather than stretched: this
              // one sits in a page header beside a button, not in a full-width row.
              compact ? "min-h-[28px] px-2.5" : "min-h-[36px] flex-1 px-2"
            } ${
              // The unselected two answer the pointer with a fill, not only a shade of
              // text: on a three-way switch the question is "which one am I about to
              // pick", and a label going slightly darker did not say. The selected one
              // is left alone — pressing it changes nothing, so it promises nothing.
              active
                ? "bg-brand-wash font-medium text-brand-ink"
                : "text-ink3 hover:bg-raised hover:text-ink"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );

  if (compact) return segments;

  return (
    <div className={sheet ? "py-2" : `${RAIL_ROW} !mx-2 flex-col !items-stretch gap-2`}>
      <div className="flex items-center gap-3">
        <span className={sheet ? undefined : RAIL_ICON}>
          {/* Half-filled disc — the one glyph that reads as "light or dark" without a
              sun and a moon, which need two icons and a state to choose between them. */}
          <svg
            viewBox="0 0 20 20"
            className="h-5 w-5 shrink-0 text-ink3"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            aria-hidden="true"
          >
            <circle cx="10" cy="10" r="7" />
            <path d="M10 3a7 7 0 0 0 0 14z" fill="currentColor" stroke="none" />
          </svg>
        </span>
        <span className="text-body text-ink2">Appearance</span>
      </div>

      {/*
       * A radiogroup, not a switch. Three states cannot be a toggle, and the third is
       * the one worth having: "System" is how somebody says they want this to keep
       * following their phone rather than pinning it today and forgetting why it never
       * changes again.
       */}
      {segments}
    </div>
  );
}

import { DAY_STATUS_LETTER } from "@liveattendance/config/tailwind";
import type { DayStatus } from "@liveattendance/shared";

/**
 * DESIGN_PROMPT.md §4 — the primitives.
 *
 * Server components where they can be. Only the ones that need state (Drawer, Toast,
 * Segmented) are client components, and they live in their own files.
 */

/**
 * §4.1 Card — a panel of the sheet: square corners, hairline border, condensed
 * uppercase title with an optional mono annotation on the right of the header rule
 * ("Sheet 01"). Colours are unchanged; only the chrome is.
 */
/**
 * THE COLOURS A PANEL MAY WEAR — every one an existing design token, never a new value.
 *
 * A card with a `tone` gets two things that agree with each other by construction: a
 * hairline in that colour and a low-contrast wash behind its heading. Both read one
 * custom property, so there is no way for them to drift apart, and dark mode is free —
 * the token's channels swap with the theme.
 *
 * The line that runs the border on hover is NOT one of them any more. It is the same
 * five-colour sweep everywhere (`--rim-sweep` in globals.css), because a per-panel colour
 * meant a blue panel's buttons swept blue on blue and the effect vanished exactly where
 * it was least wanted.
 *
 * The list is closed deliberately. "Pick a colour per card" is exactly the decision that
 * ends with fourteen near-identical blues if the type allows any string.
 */
export const CARD_TONES = {
  brand: "var(--brand)",
  accent: "var(--accent)",
  present: "var(--present)",
  holiday: "var(--holiday)",
  leave: "var(--leave)",
  warn: "var(--warn)",
  bronze: "var(--bronze)",
  checkin: "var(--checkin)",
  weekoff: "var(--weekoff)",
} as const;

export type CardTone = keyof typeof CARD_TONES;

const TONE_ORDER = Object.keys(CARD_TONES) as CardTone[];

/**
 * A colour for a panel that did not ask for one — DERIVED FROM ITS TITLE, not drawn at
 * random.
 *
 * Every card in both consoles now carries the hover rim, and one blue line on all of
 * them would have been the dullest possible reading of "a colour per box". So an
 * untitled-by-tone card gets a hue from a cheap hash of its own heading: varied across a
 * screen, and — the part a random pick cannot give — THE SAME EVERY TIME. A card that
 * changed colour between renders would flicker on every re-fetch, and one that differed
 * between the server render and the client's would be a hydration mismatch.
 *
 * It is a sum of char codes rather than anything cleverer because the requirement is
 * only "spread nine ways and never move", and a real hash would imply a guarantee about
 * distribution that nothing here depends on.
 */
function toneFromTitle(title: string | undefined): CardTone {
  if (!title) return "brand";
  let sum = 0;
  for (let i = 0; i < title.length; i += 1) sum += title.charCodeAt(i);
  return TONE_ORDER[sum % TONE_ORDER.length] ?? "brand";
}

export function Card({
  title,
  meta,
  actions,
  children,
  className,
  tone,
}: {
  title?: string;
  /** Right-aligned mono annotation in the header, e.g. "Sheet 01". */
  meta?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  /**
   * Give this panel a colour of its own — its heading wash, its border, and the line
   * that runs that border on hover.
   *
   * OPTIONAL, NOT OPT-IN, and the difference is what changed. THE RIM IS NOW ON EVERY
   * CARD IN BOTH CONSOLES; a card with no `tone` still gets one, picked from its title
   * (see toneFromTitle) so a screen of panels is not a screen of identical blue lines.
   *
   * What `tone` still decides is the QUIET part — the tinted heading band and the
   * coloured hairline. Those are a navigational aid for a screen of many similar panels
   * that people return to and find by memory, which is the Rules page; applying them
   * everywhere would repaint every heading in the product to no purpose.
   */
  tone?: CardTone;
}) {
  const rim = CARD_TONES[tone ?? toneFromTitle(title)];

  return (
    // Rounded on every screen, and flat from lg up: a phone reads as an app, a desktop
    // as the drafting sheet. The corner used to drop with the shadow — the sheet went
    // hard-edged above lg — but a square card holding rounded fields was the one place
    // the two idioms met and disagreed. The lift is what separates them now; the shape
    // is constant.
    <section
      /*
       * `--rim` is set HERE and read by all three effects in globals.css. An inline
       * style rather than a class per tone: the value is a token reference, so this is
       * the one thing a component may legitimately write into the cascade — a class
       * would mean nine near-identical rules whose only difference is the variable they
       * assign.
       */
      style={{ "--rim": rim } as React.CSSProperties}
      className={`rim-run rounded-card border bg-surface p-5 shadow-card lg:shadow-none ${
        tone ? "tone-card" : "border-line/60"
      } ${className ?? ""}`}
    >
      {title && (
        <header
          className={`mb-4 flex items-center justify-between gap-4 border-b pb-3 ${
            tone
              ? // Pulled out to the panel's own edges and given its top corners back —
                // a tinted strip inset by the card's padding leaves a frame of white
                // above it that reads as a background having failed to load.
                "tone-head -mx-5 -mt-5 border-transparent px-5 pb-3 pt-4"
              : "border-line"
          }`}
        >
          <h2 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
            {title}
          </h2>
          {meta && !actions && (
            <span className="tnum shrink-0 font-mono text-label uppercase tracking-[0.12em] text-brand-ink">
              {meta}
            </span>
          )}
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

/**
 * §4.2 KPI tile. The whole tile is a button opening a drawer (§6.1).
 *
 * `.tnum` on the number is not cosmetic: the dashboard refreshes every 30 s, and
 * proportional digits change width as the values change, which reads as the page
 * reloading (§9: zero layout shift on refresh).
 */
export function KpiTile({
  label,
  value,
  delta,
  onClick,
}: {
  label: string;
  value: string | number;
  delta?: { value: string; direction: "up" | "down" } | undefined;
  onClick?: (() => void) | undefined;
}) {
  const body = (
    <>
      <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
        {label}
      </span>
      <span className="tnum mt-2 block text-kpi text-ink">{value}</span>
      {delta && (
        <span
          className={`mt-1 inline-flex items-center gap-1 rounded-pill px-2 py-0.5 text-label ${
            delta.direction === "up"
              ? "bg-present-soft/18 text-present"
              : "bg-leave-soft/18 text-leave"
          }`}
        >
          <span aria-hidden="true">{delta.direction === "up" ? "▲" : "▼"}</span>
          {delta.value}
        </span>
      )}
    </>
  );

  /*
   * On a phone each tile is its own rounded card, the way an app presents a stat. From
   * lg up the border and radius drop away and the tiles sit in the dashboard's joined
   * grid instead, where the hairlines between cells come from the grid — exactly like
   * the step boxes on the signup forms.
   *
   * `lg:rounded-none` SURVIVED THE ROUND-EVERYTHING PASS, and deliberately: a cell in a
   * joined sheet is not a card. The GRID carries the radius and clips its corner cells
   * (see KPI_GRID on the dashboard); rounding each tile as well would bite four notches
   * out of the sheet and break every hairline it meets.
   */
  const skin =
    "min-h-[96px] rounded-card border border-line/60 bg-surface p-4 shadow-card " +
    "lg:rounded-none lg:border-0 lg:shadow-none";

  if (!onClick) {
    return <div className={skin}>{body}</div>;
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className={`${skin} w-full text-left transition-colors duration-micro ease-out hover:bg-raised`}
    >
      {body}
    </button>
  );
}

/**
 * §4.3 Status chip.
 *
 * Background is the -soft value at 18% alpha; the label and the 6px leading dot are
 * the INK value. ALWAYS paired with a letter — roughly one man in twelve cannot
 * separate the green from the red, and the calendar leans on exactly that pair.
 */
const CHIP: Record<DayStatus, string> = {
  present: "bg-present-soft/18 text-present",
  half_day: "bg-half-soft/18 text-half",
  absent: "bg-absent-soft/18 text-absent",
  leave: "bg-leave-soft/18 text-leave",
  weekend: "bg-weekoff/18 text-ink2",
  holiday: "bg-holiday/18 text-holiday",
};

/**
 * Exported so anything that NAMES a status in prose uses the same words the chip does.
 * A correction that reports "now Present" beside a chip reading anything else is two
 * sources of truth for one fact.
 */
export const DAY_STATUS_LABEL: Record<DayStatus, string> = {
  present: "Present",
  half_day: "Half day",
  absent: "Absent",
  leave: "Leave",
  weekend: "Week off",
  holiday: "Holiday",
};

export function StatusChip({
  status,
  showLabel = true,
}: {
  status: DayStatus;
  showLabel?: boolean;
}) {
  return (
    <span
      // A pill, like every other chip in the app — the status chips were the last
      // square ones, and they sit inside rounded cards next to rounded pills.
      className={`inline-flex items-center gap-1.5 rounded-pill border border-line px-2 py-0.5 text-label font-medium ${CHIP[status]}`}
    >
      {/* The letter is the signal; the dot and the tint reinforce it. */}
      <span aria-hidden="true" className="text-[10px] leading-none">
        ●
      </span>
      <span aria-hidden="true">{DAY_STATUS_LETTER[status]}</span>
      {showLabel && <span>{DAY_STATUS_LABEL[status]}</span>}
      {!showLabel && <span className="sr-only">{DAY_STATUS_LABEL[status]}</span>}
    </span>
  );
}

/**
 * §4.6 Buttons.
 *
 * The whole appearance — pill, metal rim, gloss, bloom, press — is the `.btn` stack in
 * globals.css. This component only chooses which variant and size class to hand it, so
 * a button cannot be restyled at a call site and drift from the rest of the set.
 */
type Variant =
  | "primary"
  | "secondary"
  | "ghost"
  | "checkin"
  | "checkout"
  | "leave"
  | "warn"
  | "success";

const VARIANT: Record<Variant, string> = {
  primary: "btn-primary",
  secondary: "btn-secondary",
  ghost: "btn-ghost",
  checkin: "btn-checkin",
  checkout: "btn-checkout",
  // "leave" is the request-side name for the danger colour; both point at --leave.
  leave: "btn-danger",
  /**
   * Amber. The third thing between commit and destroy: an action that takes something
   * away and gives it back on the next tap — deactivating an account, pausing a rule.
   * Blue understates it; red is what the irreversible neighbour wears, and the two must
   * not be confused at a glance.
   */
  warn: "btn-warn",
  success: "btn-success",
};

const SIZE = {
  sm: "btn-sm",
  md: "",
  lg: "btn-lg",
} as const;

export function Button({
  variant = "primary",
  size = "md",
  block = false,
  icon = false,
  disabled,
  disabledReason,
  className,
  children,
  ...rest
}: {
  variant?: Variant;
  size?: keyof typeof SIZE;
  /** Full width — the form-submit shape, and the default on a phone sheet. */
  block?: boolean;
  /** Icon-only: a circle rather than a stadium around a single glyph. */
  icon?: boolean;
  /**
   * §4.6 / §9 — a disabled button NEVER renders without a visible reason.
   * "Check Out" being inert with no explanation is the most common complaint in
   * attendance apps, so the reason is a required prop rather than an optional one.
   */
  disabledReason?: string;
  children: React.ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      disabled={disabled}
      title={disabled ? disabledReason : undefined}
      aria-describedby={undefined}
      className={`btn ${VARIANT[variant]} ${SIZE[size]} ${block ? "btn-block" : ""} ${
        icon ? "btn-icon" : ""
      } ${className ?? ""}`}
    >
      {children}
    </button>
  );
}

/**
 * §5 — loading is skeletons, never spinners, matching the real element's shape and
 * radius. A spinner tells you nothing is ready; a skeleton tells you what is coming.
 */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={`skeleton bg-line/25 ${className ?? "h-4 w-full"}`}
    />
  );
}

export function KpiSkeleton() {
  return (
    // Matches KpiTile's skin exactly, or the page visibly reshapes as data lands.
    <div className="min-h-[96px] rounded-card border border-line/60 bg-surface p-4 shadow-card lg:rounded-none lg:border-0 lg:shadow-none">
      <Skeleton className="h-3 w-20" />
      <Skeleton className="mt-3 h-7 w-16" />
    </div>
  );
}

/** A labelled value pair, used across profile and summary panels. */
export function Field({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-label text-ink3">{label}</dt>
      <dd className="tnum text-body font-medium text-ink">{value}</dd>
    </div>
  );
}

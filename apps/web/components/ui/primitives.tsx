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
 * A CARD'S BORDER DOES NOT ANIMATE. Every card used to run a five-colour line round its
 * edge on hover; that is gone, and so is the rim the buttons ran — a hover is one
 * step of the fill now (`.btn` in globals.css).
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
   * Give this panel a colour of its own — its heading wash and its border.
   *
   * OPT-IN. The tinted heading band and the coloured hairline are a navigational aid for
   * a screen of many similar panels that people return to and find by memory, which is
   * the Rules page; applying them everywhere would repaint every heading in the product
   * to no purpose.
   */
  tone?: CardTone;
}) {
  return (
    // Rounded on every screen, and flat from lg up: a phone reads as an app, a desktop
    // as the drafting sheet. The corner used to drop with the shadow — the sheet went
    // hard-edged above lg — but a square card holding rounded fields was the one place
    // the two idioms met and disagreed. The lift is what separates them now; the shape
    // is constant.
    <section
      /*
       * `--rim` is set HERE and read by `.tone-card` and `.tone-head` in globals.css. An
       * inline style rather than a class per tone: the value is a token reference, so
       * this is the one thing a component may legitimately write into the cascade — a
       * class would mean nine near-identical rules whose only difference is the variable
       * they assign.
       */
      style={tone ? ({ "--rim": CARD_TONES[tone] } as React.CSSProperties) : undefined}
      // `relative` is what the removed hover rim used to supply; children that position
      // themselves against the card still depend on it.
      className={`relative rounded-card border bg-surface p-5 shadow-card lg:shadow-none ${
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
  hint,
  delta,
  onClick,
}: {
  label: string;
  value: string | number;
  /** A denominator or qualifier beside the number — "of 48", "person-days". */
  hint?: string | undefined;
  delta?: { value: string; direction: "up" | "down" } | undefined;
  onClick?: (() => void) | undefined;
}) {
  const body = (
    <>
      <span className="block font-mono text-label uppercase tracking-[0.08em] text-ink3">
        {label}
      </span>
      <span className="mt-2 flex items-baseline gap-1.5">
        <span className="tnum block text-kpi text-ink">{value}</span>
        {hint && <span className="tnum text-label text-ink3">{hint}</span>}
      </span>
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
  variant?: Variant | undefined;
  size?: keyof typeof SIZE | undefined;
  /** Full width — the form-submit shape, and the default on a phone sheet. */
  block?: boolean | undefined;
  /** Icon-only: a circle rather than a stadium around a single glyph. */
  icon?: boolean | undefined;
  /**
   * §4.6 / §9 — a disabled button NEVER renders without a visible reason.
   * "Check Out" being inert with no explanation is the most common complaint in
   * attendance apps, so the reason is a required prop rather than an optional one.
   *
   * `| undefined` because callers compute it: `saving ? 'Saving…' : blockedBecause`
   * is `string | undefined`, which exactOptionalPropertyTypes refuses to pass into a
   * plain `?: string`.
   */
  disabledReason?: string | undefined;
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

/**
 * A column of row-shaped placeholders — the loading state for any list or table.
 *
 * ONE SHAPE FOR EVERY LIST, so a page never has to invent its own and so none falls
 * back to the word "Loading…", which tells somebody that nothing is ready and nothing
 * about what is coming. The optional `label` is announced once to a screen reader.
 */
export function ListSkeleton({
  rows = 5,
  rowClassName = "h-16",
  label,
  className,
}: {
  rows?: number;
  rowClassName?: string;
  label?: string;
  className?: string;
}) {
  return (
    <div className={className}>
      <div className="space-y-3" aria-hidden="true">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className={`w-full ${rowClassName}`} />
        ))}
      </div>
      {label && (
        <span role="status" className="sr-only">
          {label}
        </span>
      )}
    </div>
  );
}

/**
 * A failure the page can live with: one line, in the error ink, with the way back.
 *
 * FOR THE RELOAD THAT FAILED, NOT THE FIRST LOAD. A page that already has data on screen
 * must keep it when a refetch fails — swapping a whole table for one red sentence takes
 * away the filters the person would use to recover, and reads as the app having lost
 * their records. This sits above the content instead, and offers the retry right there.
 */
export function ErrorNote({
  message,
  onRetry,
  retrying = false,
  className,
}: {
  message: string;
  onRetry?: (() => void) | undefined;
  retrying?: boolean;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={`flex flex-wrap items-center justify-between gap-3 border-l-4 border-leave bg-leave-soft/18 px-4 py-3 text-body text-leave ${className ?? ""}`}
    >
      <span className="min-w-0 flex-1">{message}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="btn btn-secondary btn-sm shrink-0"
        >
          {retrying ? "Trying…" : "Try again"}
        </button>
      )}
    </div>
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

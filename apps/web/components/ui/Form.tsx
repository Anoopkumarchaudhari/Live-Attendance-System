"use client";

import Link from "next/link";
import { useId, useState } from "react";
import type { ComponentProps } from "react";
import { Collapse } from "../motion/FormStep";
import { MessageSlot, SwapText } from "../motion/Enter";

/**
 * The shared form primitives, in the "technical drawing" language: squared corners,
 * flat fills, hairline rules, condensed uppercase headings, mono annotations and
 * crosshair registration marks on the card and the primary action.
 *
 * Every field is a real <label for> pair rather than a placeholder pretending to be
 * one, and every error is associated with its input through aria-describedby. That is
 * what makes the forms usable with a screen reader and is most of what an
 * accessibility audit checks on a page like this.
 */

/**
 * One control skin, shared by <input>, <select> and <textarea>.
 *
 * The fill is the point. The card is the lightest surface on the page, and the wells
 * sit one step darker (`surface`) with a hairline — the boundary and the "you type
 * here" invitation in one move. Corners are square: this design draws its chrome like
 * a drafting sheet, and a rounded input is the one shape that would break it.
 *
 * 44px tall, which is the §9 tap target, and the same height for both element types
 * so a row mixing an input and a select does not step up and down.
 */
/**
 * The skin without its label gap — for a field that sits in a toolbar row, or under a
 * label that already carries its own margin.
 */
export const CONTROL_BARE =
  "h-11 w-full border border-line bg-surface px-3 text-body text-ink " +
  "transition-colors duration-micro placeholder:text-ink3 " +
  "hover:border-brand-sub/60 " +
  "focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand-sub/40 " +
  "aria-[invalid=true]:border-absent aria-[invalid=true]:ring-absent/20";

export const CONTROL = `mt-1.5 ${CONTROL_BARE}`;

/** The multi-line sibling: the same skin, grown to three lines and padded for them. */
export const CONTROL_AREA = `${CONTROL} h-auto min-h-[88px] py-2.5`;

/**
 * The reveal control that sits inside a password well.
 *
 * A WORD, NOT AN EYE. The rest of the sheet draws its own glyphs, but "Show" / "Hide"
 * is the one label nobody has to decode — and the people filling these forms in are
 * warehouse and site staff on a phone, not an audience for a struck-through eyeball.
 * It reads as a mono annotation, which is how this design already writes the small
 * print on a drawing.
 *
 * It is a real `aria-pressed` toggle, so a screen reader says "Show password, not
 * pressed" rather than leaving the state of the box a mystery, and it is `bottom-0`
 * rather than `inset-y-0` because the well carries `mt-1.5` for its label gap and a
 * full-height overlay would centre the word against the margin instead of the box.
 */
export function RevealToggle({
  shown,
  onToggle,
  controls,
}: {
  shown: boolean;
  onToggle: () => void;
  /** Id of the input it reveals, so the pairing is announced and not just visual. */
  controls?: string | undefined;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={shown}
      aria-controls={controls}
      aria-label={shown ? "Hide password" : "Show password"}
      className="absolute bottom-0 right-0 flex h-11 items-center px-3 font-mono text-label uppercase tracking-[0.12em] text-ink3 transition-colors duration-micro hover:text-brand-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-sub/40 focus-visible:text-brand-ink"
    >
      {/*
       * Crossfaded rather than replaced. "Show" and "Hide" are the same width in this
       * face, but the swap still has to be SEEN to register as the same control
       * changing state rather than as two controls — and the fade is what carries that.
       */}
      <SwapText value={shown ? "hide" : "show"}>{shown ? "Hide" : "Show"}</SwapText>
    </button>
  );
}

function Label({
  htmlFor,
  children,
  required,
  optional,
}: {
  htmlFor: string;
  children: React.ReactNode;
  // `| undefined` on every optional prop: the workspace runs
  // exactOptionalPropertyTypes, so `required?: boolean` refuses an explicitly-passed
  // `undefined` — which is exactly what forwarding an optional prop does.
  required?: boolean | undefined;
  optional?: boolean | undefined;
}) {
  return (
    <label htmlFor={htmlFor} className="block text-label font-medium text-ink2">
      {children}
      {required && (
        <span className="ml-1 text-absent" aria-hidden="true">
          *
        </span>
      )}
      {/*
       * "Optional" is stated on the field rather than the required ones being starred
       * and the rest left ambiguous. On a form where most fields are required, the
       * short list is the optional one.
       */}
      {optional && (
        <span className="ml-1.5 font-normal text-ink3">optional</span>
      )}
    </label>
  );
}

export function Field({
  label,
  type = "text",
  value,
  onChange,
  error,
  hint,
  required,
  optional,
  autoComplete,
  inputMode,
  maxLength,
  placeholder,
}: {
  label: string;
  type?: string | undefined;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
  hint?: string | undefined;
  required?: boolean | undefined;
  optional?: boolean | undefined;
  autoComplete?: string | undefined;
  inputMode?: "text" | "numeric" | "email" | "tel" | undefined;
  maxLength?: number | undefined;
  placeholder?: string | undefined;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  /*
   * A password box gets a Show control. Hiding what you type protects you from the
   * person behind you, and on a phone in a yard there is nobody behind you — what
   * there is, is a thumb keyboard and a password you cannot check. Every wrong
   * sign-in that follows reads to the person as "the system has locked me out".
   *
   * Revealed state is local and starts closed, so it never persists past the field.
   */
  const isPassword = type === "password";
  const [revealed, setRevealed] = useState(false);

  return (
    <div>
      <Label htmlFor={id} required={required} optional={optional}>
        {label}
      </Label>
      <div className={isPassword ? "relative" : undefined}>
        <input
          id={id}
          type={isPassword && revealed ? "text" : type}
          value={value}
          required={required}
          autoComplete={autoComplete}
          inputMode={inputMode}
          maxLength={maxLength}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={
            [error ? errorId : null, hint ? hintId : null]
              .filter(Boolean)
              .join(" ") || undefined
          }
          // Room for the word, so a long password does not slide under it.
          className={isPassword ? `${CONTROL} pr-16` : CONTROL}
        />
        {isPassword && (
          <RevealToggle
            shown={revealed}
            onToggle={() => setRevealed((v) => !v)}
            controls={id}
          />
        )}
      </div>
      {/*
       * The hint sits BELOW the control, not between the label and it. Above, it
       * pushes every input down by a line and makes a column of fields with mixed
       * hints look ragged; below, it reads as a note on what you just typed.
       *
       * Both slots GROW rather than appear. An error arrives while the person is
       * already looking at the next box, and one that pops in instantly moves the
       * control they were reaching for.
       */}
      <MessageSlot show={Boolean(hint) && !error}>
        <p id={hintId} className="mt-1.5 text-label text-ink3">
          {hint}
        </p>
      </MessageSlot>
      <MessageSlot show={Boolean(error)}>
        <p id={errorId} className="mt-1.5 text-label text-absent">
          {error}
        </p>
      </MessageSlot>
    </div>
  );
}

/** The multi-line sibling of `Field`, for addresses and anything else that wraps. */
export function Textarea({
  label,
  value,
  onChange,
  hint,
  required,
  optional,
  autoComplete,
  rows = 3,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string | undefined;
  required?: boolean | undefined;
  optional?: boolean | undefined;
  autoComplete?: string | undefined;
  rows?: number | undefined;
  maxLength?: number | undefined;
}) {
  const id = useId();
  const hintId = `${id}-hint`;

  return (
    <div>
      <Label htmlFor={id} required={required} optional={optional}>
        {label}
      </Label>
      <textarea
        id={id}
        value={value}
        required={required}
        autoComplete={autoComplete}
        rows={rows}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        aria-describedby={hint ? hintId : undefined}
        // The shared skin, minus the fixed height a one-line control gets.
        className={`${CONTROL} h-auto min-h-[88px] py-2.5`}
      />
      <MessageSlot show={Boolean(hint)}>
        <p id={hintId} className="mt-1.5 text-label text-ink3">
          {hint}
        </p>
      </MessageSlot>
    </div>
  );
}

/**
 * The same label/aria contract as `Field`, for a fixed set of choices.
 *
 * A free-text state box invites "Karnataka", "karnataka" and "KA" into the same
 * column, and nothing downstream can tell they are one place.
 */
export function Select({
  label,
  value,
  onChange,
  options,
  placeholder,
  required,
  optional,
  hint,
  autoComplete,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Either bare values, or {value,label} when the two differ. */
  options: readonly (string | { value: string; label: string })[];
  /**
   * The empty first row's text — or `false` for no empty row at all, on a choice that
   * always has a value. Offering "Select one" there only invites picking nothing.
   */
  placeholder?: string | false | undefined;
  required?: boolean | undefined;
  optional?: boolean | undefined;
  hint?: string | undefined;
  autoComplete?: string | undefined;
}) {
  const id = useId();
  const hintId = `${id}-hint`;

  return (
    <div>
      <Label htmlFor={id} required={required} optional={optional}>
        {label}
      </Label>
      <select
        id={id}
        value={value}
        required={required}
        autoComplete={autoComplete}
        onChange={(event) => onChange(event.target.value)}
        aria-describedby={hint ? hintId : undefined}
        className={CONTROL}
      >
        {placeholder !== false && <option value="">{placeholder ?? "Select one"}</option>}
        {options.map((option) => {
          const item =
            typeof option === "string"
              ? { value: option, label: option }
              : option;
          return (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          );
        })}
      </select>
      <MessageSlot show={Boolean(hint)}>
        <p id={hintId} className="mt-1.5 text-label text-ink3">
          {hint}
        </p>
      </MessageSlot>
    </div>
  );
}

/**
 * A titled block of related fields.
 *
 * The heading is the design's section rule: condensed uppercase title, a hairline
 * underneath, and an optional mono annotation ("STEP 1 / 4") on the right end of the
 * rule — the way a drawing carries its sheet number in the title block. The heading
 * also gives a screen reader something to navigate by.
 */
export function FormSection({
  title,
  description,
  meta,
  children,
}: {
  title: string;
  description?: string;
  /** Right-aligned mono annotation on the heading rule, e.g. "Step 1 / 4". */
  meta?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-4">
      <div>
        <div className="flex items-baseline justify-between gap-4 border-b border-line pb-2">
          <h2 className="font-display text-lg font-semibold uppercase tracking-wide text-brand-ink">
            {title}
          </h2>
          {meta && (
            <span className="tnum shrink-0 font-mono text-label uppercase tracking-[0.12em] text-brand-ink">
              {meta}
            </span>
          )}
        </div>
        {description && (
          <p className="mt-1.5 text-label text-ink3">{description}</p>
        )}
      </div>
      {children}
    </section>
  );
}

/** Side-by-side from 480px up, stacked below it. Never a fixed two columns. */
export function FieldRow({ children }: { children: React.ReactNode }) {
  return <div className="grid gap-4 sm:grid-cols-2">{children}</div>;
}

/**
 * An optional block, closed until asked for.
 *
 * Drawn with a dashed hairline — the drafting convention for "not part of the
 * built thing yet" — and an uppercase condensed label. The fields are one tap away
 * and still announced, because the disclosure is a real button with aria-expanded and
 * aria-controls rather than a div that hides things.
 */
export function Disclosure({
  label,
  description,
  defaultOpen = false,
  children,
}: {
  label: string;
  description?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();

  return (
    <div className="rounded-ctl border border-dashed border-line">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={id}
        className="flex min-h-[52px] w-full items-center justify-between gap-3 px-4 text-left transition-colors duration-micro hover:bg-surface"
      >
        <span>
          <span className="block font-display text-body font-semibold uppercase tracking-wide text-ink">
            {label}
          </span>
          {description && (
            <span className="block text-label text-ink3">{description}</span>
          )}
        </span>
        <span
          aria-hidden="true"
          className={`shrink-0 text-ink3 transition-transform duration-base ease-out motion-reduce:transition-none ${
            open ? "rotate-45" : ""
          }`}
        >
          {/* A plus that rotates into a cross — one glyph, two states, no icon set. */}
          <svg viewBox="0 0 20 20" className="h-5 w-5">
            <path
              d="M10 4v12M4 10h12"
              className="stroke-current"
              strokeWidth="1.75"
              strokeLinecap="round"
              fill="none"
            />
          </svg>
        </span>
      </button>

      <Collapse open={open}>
        <div id={id} className="space-y-4 border-t border-dashed border-line p-4">
          {children}
        </div>
      </Collapse>
    </div>
  );
}

export function SubmitButton({
  children,
  pending,
}: {
  children: React.ReactNode;
  pending?: boolean;
}) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="btn btn-primary btn-lg btn-block"
    >
      {pending ? "Working…" : children}
    </button>
  );
}

/**
 * The way OUT of a form, for the people who are on the wrong one.
 *
 * A signup sheet is where somebody who already has an account most often lands — they
 * came back a week later, tapped the same link they used the first time, and the page
 * in front of them is asking for a password they already chose. Until now the only way
 * across was the browser's back button, which on the owner wizard means leaving mid-flow
 * with no sign that sign-in was ever an option.
 *
 * IT IS A SENTENCE, NOT A BUTTON. It briefly was one — a full-width pill in the aurora
 * gradient — and that was wrong twice over: the gradient washed out under the button
 * stack's own shading, and a second full-width pill under the primary submit reads as a
 * second thing to press rather than as a way out. Two large controls stacked is a choice
 * being offered; a line of prose with a coloured link in it is an escape hatch, which is
 * what this is. It matches the cross-links the login pages already carry.
 */
export function AuthSwitch({
  prompt,
  href,
  label,
}: {
  /** The sentence before the link, e.g. "Already have an account?" */
  prompt: string;
  /* Typed routes are on, so this is Link's own href type rather than a bare string —
     a typo in a destination is a build error, not a 404 somebody finds in production. */
  href: ComponentProps<typeof Link>["href"];
  label: string;
}) {
  return (
    <p className="text-body text-ink3">
      {prompt}{" "}
      <Link href={href} className="link-aurora">
        {label}
      </Link>
    </p>
  );
}

/**
 * role="alert" so a screen reader announces a failed submission immediately. Without
 * it the message appears silently and a non-sighted user is left wondering why
 * nothing happened.
 */
export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-2 border-l-4 border-absent bg-absent-soft/18 px-4 py-3 text-body text-absent"
    >
      <span aria-hidden="true" className="font-semibold">
        !
      </span>
      <span>{message}</span>
    </div>
  );
}

export function AuthCard({
  title,
  subtitle,
  back,
  wide,
  children,
}: {
  title: string;
  subtitle?: string;
  /** A BackButton. Placed here so it sits in the same spot on every auth screen. */
  back?: React.ReactNode;
  /**
   * Roomier column for forms that lay their sections out side by side. A login has
   * four controls and looks lost at this width, so it stays the default.
   */
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    /*
     * ASYMMETRIC PADDING, and the top half is the deliberate one. It was `py-5 sm:py-6`
     * — even top and bottom — which stacked 24px of its own on top of the back control's
     * 6px and the 8px above the heading, opening a band of empty canvas between the navy
     * header and the title on every auth screen. A gap that size reads as the page
     * having failed to load its first element rather than as breathing room.
     *
     * The BOTTOM keeps its original value: that one is doing a real job, holding the
     * card off the footer.
     */
    <div className="w-full px-4 pb-5 pt-[30px] sm:px-6 sm:pb-6">
      {/* The back control sits at the page's left edge, outside the centred column —
          where the eye goes to leave, not where the form happens. */}
      {back}
      <div
        className={`mx-auto w-full ${back ? "mt-2" : ""} ${wide ? "max-w-4xl" : "max-w-md"}`}
      >
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-brand-ink sm:text-4xl">
          {title}
        </h1>
        {subtitle && <p className="mt-2 text-body text-ink3">{subtitle}</p>}
        {/*
         * The sheet itself: the lightest surface on the page, a hairline border, a
         * rounded corner. No shadow — flat is the point.
         */}
        <div className="mt-5 space-y-6 rounded-card border border-line bg-raised p-5 sm:p-6">
          {children}
        </div>
      </div>
    </div>
  );
}

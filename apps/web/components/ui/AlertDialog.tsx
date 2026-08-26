"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { describeError, humanisePath, type PresentableError } from "../../lib/errors";

/**
 * The one place a failure is shown.
 *
 * WHY A MODAL RATHER THAN THE INLINE RED LINE IT REPLACES. The old pattern put a
 * sentence somewhere on the page — often below the fold, often in a card the person
 * had already scrolled past. A punch that failed, a photo that would not save and a
 * rules form that 400'd all announced themselves to an empty screen. A dialog cannot
 * be missed, and it can carry the field-by-field detail the server actually sent,
 * which a one-line banner never had room for.
 *
 * WHAT STAYS INLINE, deliberately: per-field validation next to its input. "Enter a
 * valid phone number" belongs beside the phone number, not in a box over the top of
 * it — moving that into a modal would make correcting a typo a two-step ceremony.
 * This is for OPERATIONS that failed, not for fields that are not filled in yet.
 *
 * The dialog semantics are hand-rolled rather than using <dialog>, for the same
 * reason as Drawer: older Android WebViews render a native <dialog> inline and leave
 * the page behind it interactive.
 */

export type AlertTone = "error" | "success" | "info";

export interface AlertOptions {
  title?: string;
  message: string;
  tone?: AlertTone;
  issues?: { path: string; message: string }[];
  code?: string | null;
  /** Runs when the person chooses "Try again". Its presence adds the button. */
  onRetry?: (() => void) | undefined;
  /**
   * Runs when the dialog is CLOSED without retrying — the Close button, Escape, or the
   * scrim. Unlike `onRetry` it adds no button; it is what the caller wants to happen
   * once the person has finished reading.
   *
   * It exists for the load-failure case. A screen whose data did not arrive is sitting
   * behind this dialog with nothing on it, so closing the dialog and leaving it that
   * way asks somebody to work out for themselves that they should reload the page.
   */
  onDismiss?: (() => void) | undefined;
}

interface AlertEntry extends AlertOptions {
  id: number;
  tone: AlertTone;
}

interface AlertApi {
  /** Show a failure. Accepts anything that was thrown — see describeError. */
  showError: (
    err: unknown,
    options?: { title?: string; onRetry?: () => void; onDismiss?: () => void },
  ) => void;
  /** Show a confirmation or a note. */
  show: (options: AlertOptions) => void;
  /**
   * Wrap an async action.
   *
   * Returns the action's value, or `undefined` if it threw — and shows the dialog
   * either way. This is the shape almost every handler wants: it removes the
   * try/catch AND makes it impossible to forget the catch, which is how an async
   * failure becomes an unhandled rejection nobody sees.
   */
  run: <T>(
    action: () => Promise<T>,
    options?: { title?: string; onRetry?: () => void; onDismiss?: () => void },
  ) => Promise<T | undefined>;
  dismiss: () => void;
}

const Ctx = createContext<AlertApi | null>(null);

export function useAlert(): AlertApi {
  const api = useContext(Ctx);
  // A no-op fallback would hide a missing provider until the day something needed to
  // report a failure and silently did not.
  if (!api) throw new Error("useAlert must be used inside <AlertProvider>");
  return api;
}

/**
 * The same thing, but null outside a provider.
 *
 * For shared code that must work on every screen — `useApi` is used by the marketing
 * pages and the preview harness as well as the consoles. Throwing there would turn
 * "this page has no error dialog" into "this page does not render", which is a much
 * worse failure than the one it was trying to report.
 *
 * Application code should use `useAlert`: a screen that genuinely cannot show a
 * failure is a bug worth finding at mount rather than at the moment of the failure.
 */
export function useOptionalAlert(): AlertApi | null {
  return useContext(Ctx);
}

const TONE = {
  error: {
    bar: "bg-leave",
    chip: "bg-leave-soft/18 text-leave",
    glyph: "!",
  },
  success: {
    bar: "bg-present",
    chip: "bg-present-soft/18 text-present",
    glyph: "✓",
  },
  info: {
    bar: "bg-brand",
    chip: "bg-brand-wash text-brand-ink",
    glyph: "i",
  },
} as const;

export function AlertProvider({ children }: { children: React.ReactNode }) {
  const [entry, setEntry] = useState<AlertEntry | null>(null);
  const nextId = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  const restoreTo = useRef<HTMLElement | null>(null);

  /**
   * The last thing shown, so a repeat does not stack.
   *
   * The Live page reloads every 30 seconds. Without this, a network drop reopens the
   * same dialog on every tick — and each reopen steals focus, so the person cannot
   * even read it before it is replaced by an identical copy.
   */
  const lastKey = useRef<string | null>(null);

  const show = useCallback((options: AlertOptions) => {
    const tone = options.tone ?? "error";
    const key = `${tone}:${options.title ?? ""}:${options.message}`;
    if (lastKey.current === key) return;
    lastKey.current = key;
    setEntry({ ...options, tone, id: nextId.current++ });
  }, []);

  /**
   * The live entry, mirrored into a ref.
   *
   * `dismiss` is handed to Escape, to the scrim and to the Close button, and it has to
   * stay referentially stable — the focus-trap effect depends on it, so rebuilding it
   * whenever the entry changes would tear down and re-run the trap mid-dialog. Reading
   * the current entry's `onDismiss` from a ref keeps the callback stable while still
   * letting it see which dialog is actually open.
   */
  const entryRef = useRef<AlertEntry | null>(null);
  useEffect(() => {
    entryRef.current = entry;
  }, [entry]);

  /**
   * `runOnDismiss` is false on exactly one path: the "Try again" button, which closes
   * the dialog and then runs `onRetry`. Both callbacks usually mean "fetch it again",
   * so firing them together would send two requests for one press.
   */
  const close = useCallback((runOnDismiss = true) => {
    const onDismiss = entryRef.current?.onDismiss;
    lastKey.current = null;
    entryRef.current = null;
    setEntry(null);
    if (runOnDismiss) onDismiss?.();
  }, []);

  const dismiss = useCallback(() => close(true), [close]);

  const showError = useCallback<AlertApi["showError"]>(
    (err, options) => {
      const described: PresentableError = describeError(err);
      show({
        title: options?.title ?? described.title,
        message: described.message,
        tone: "error",
        issues: described.issues,
        code: described.code,
        // Only offered when retrying could plausibly work. A "Try again" on a 403 is
        // an invitation to do the same thing and be refused identically.
        onRetry: described.retryable ? options?.onRetry : undefined,
        // NOT gated on `retryable`. Closing is not retrying: a screen that failed to
        // load still needs picking up off the floor afterwards, and whether the caller
        // wants that is the caller's decision rather than this classifier's.
        onDismiss: options?.onDismiss,
      });
    },
    [show],
  );

  const run = useCallback<AlertApi["run"]>(
    async (action, options) => {
      try {
        return await action();
      } catch (err) {
        showError(err, options);
        return undefined;
      }
    },
    [showError],
  );

  /**
   * THE LAST LINE: failures nobody caught.
   *
   * An unhandled rejection is, by definition, a path where the catch was forgotten —
   * so it is exactly the failure a user would otherwise experience as a button that
   * does nothing. Surfacing it is not tidiness: silence here is what makes people
   * press the button again, which is how one failed punch becomes two.
   *
   * The listeners are on `window` rather than an error boundary because a rejected
   * promise never reaches React at all.
   */
  useEffect(() => {
    const onRejection = (event: PromiseRejectionEvent) => {
      showError(event.reason, { title: "Something went wrong" });
    };
    const onError = (event: ErrorEvent) => {
      // Resource load failures (an <img> 404) also fire this, and they carry no
      // `error`. They are not worth a modal over somebody's work.
      if (!event.error) return;
      showError(event.error, { title: "Something went wrong" });
    };

    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener("error", onError);
    return () => {
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("error", onError);
    };
  }, [showError]);

  // Focus in on open, restore on close, Escape to dismiss, Tab kept inside.
  useEffect(() => {
    if (!entry) return;

    restoreTo.current = document.activeElement as HTMLElement | null;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        dismiss();
        return;
      }
      if (e.key !== "Tab" || !panel.current) return;

      const focusable = panel.current.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;

      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const raf = requestAnimationFrame(() => panel.current?.focus());

    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      cancelAnimationFrame(raf);
      restoreTo.current?.focus();
    };
  }, [entry, dismiss]);

  const api = useMemo(
    () => ({ show, showError, run, dismiss }),
    [show, showError, run, dismiss],
  );

  const tone = entry ? TONE[entry.tone] : null;

  return (
    <Ctx.Provider value={api}>
      {children}

      {entry && tone && (
        // Rendered by the provider, which sits OUTSIDE the shell — so a page's own
        // print:hidden never covers it either. A dialog does not belong on paper.
        <div className="fixed inset-0 z-[70] flex items-end justify-center p-0 print:hidden sm:items-center sm:p-4">
          <button
            type="button"
            aria-label="Dismiss"
            onClick={dismiss}
            className="absolute inset-0 h-full w-full cursor-default bg-ink/50"
          />

          <div
            ref={panel}
            /*
             * alertdialog, not dialog: it tells a screen reader this interrupted the
             * user with something that needs acknowledging, which is the difference
             * between it being read now and being read whenever they get to it.
             */
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={`alert-title-${entry.id}`}
            aria-describedby={`alert-message-${entry.id}`}
            tabIndex={-1}
            // max-h + scroll: a VALIDATION_FAILED carries one line per bad field, so
            // this panel is not always short, and its buttons must stay reachable.
            className="relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-card border border-line bg-surface shadow-lift outline-none animate-[enter-card_200ms_cubic-bezier(0.16,1,0.3,1)] motion-reduce:animate-none sm:rounded-card"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            {/* A colour bar AND a glyph AND a word — colour is never the only channel. */}
            <div aria-hidden="true" className={`h-1 w-full ${tone.bar}`} />

            <div className="p-5">
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-card text-lg font-bold ${tone.chip}`}
                >
                  {tone.glyph}
                </span>
                <div className="min-w-0 flex-1">
                  <h2
                    id={`alert-title-${entry.id}`}
                    className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink"
                  >
                    {entry.title ?? "Something went wrong"}
                  </h2>
                  <p
                    id={`alert-message-${entry.id}`}
                    className="mt-1 text-body text-ink2"
                  >
                    {entry.message}
                  </p>
                </div>
              </div>

              {/*
               * THE FIELD-BY-FIELD DETAIL.
               *
               * The server already says which value it rejected and why. Every screen
               * used to throw this away and show only the summary sentence, which is
               * how "Some of the values sent are not valid" became a message nobody
               * could act on.
               */}
              {entry.issues && entry.issues.length > 0 && (
                <dl className="mt-4 divide-y divide-line overflow-hidden rounded-ctl border border-line">
                  {entry.issues.map((issue, index) => (
                    <div
                      key={`${issue.path}-${index}`}
                      className="flex flex-wrap gap-x-3 gap-y-0.5 px-3 py-2"
                    >
                      {issue.path && (
                        <dt className="font-mono text-label uppercase tracking-[0.08em] text-ink3">
                          {humanisePath(issue.path)}
                        </dt>
                      )}
                      <dd className="min-w-0 flex-1 text-label text-ink2">
                        {issue.message}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}

              <div className="mt-5 flex flex-wrap items-center gap-2">
                {entry.onRetry && (
                  <button
                    type="button"
                    onClick={() => {
                      const retry = entry.onRetry;
                      close(false);
                      retry?.();
                    }}
                    className="btn btn-primary"
                  >
                    Try again
                  </button>
                )}
                <button
                  type="button"
                  onClick={dismiss}
                  className={entry.onRetry ? "btn btn-secondary" : "btn btn-primary"}
                >
                  {entry.onRetry ? "Close" : "OK"}
                </button>

                {/* Nobody can help with "it said an error". */}
                {entry.code && (
                  <span className="ml-auto font-mono text-label text-ink3">
                    {entry.code}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}

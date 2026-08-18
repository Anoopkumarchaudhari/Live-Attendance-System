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
import { createPortal } from "react-dom";
import { StepList } from "../pwa/StepList";
import {
  askPermission,
  isPermissionDenial,
  PERMISSION_COPY,
  PermissionBlockedError,
  permissionStanding,
  unblockStepsForThisDevice,
  watchPermission,
  type PermissionKind,
  type PermissionStanding,
} from "../../lib/permissions";

/**
 * THE SECOND ASK.
 *
 * A permission is granted or refused once, in a native dialog nobody asked for, under a
 * thumb that was already moving towards a button. Refuse it by accident and the browser
 * never asks again — `getCurrentPosition` starts rejecting instantly, `getUserMedia`
 * throws, and the app becomes a screen with a button that does nothing. There is no API to
 * re-open that dialog; a page cannot undo the block.
 *
 * What a page CAN do is everything in this file: notice the block before running the
 * action, interrupt with an explanation, offer the native prompt again (it still works more
 * often than people assume — see `askPermission`), print the exact route to the switch for
 * the device in hand, and then WATCH — so that the moment the switch is flipped, in another
 * tab or in the Settings app, the interrupted punch carries on by itself.
 *
 * WHY IT IS A PROVIDER AND NOT A COMPONENT PER SCREEN. The permission is discovered deep
 * inside an action — inside `punch`, inside the face gate, inside a "use my location"
 * handler — and every one of those is a plain async function, not a render path. `guard`
 * lets them await the recovery in place, which is the only shape that can resume the
 * action afterwards. It is the same reasoning as AlertProvider, whose dialog this one is
 * deliberately modelled on.
 */

export interface PermissionApi {
  /**
   * Clear a permission before acting on it. Resolves true when the action may proceed.
   *
   * False means the person read the explanation and chose not to fix it — they have
   * already been told why nothing will happen, so a caller that simply stops here is not
   * failing silently.
   */
  ensure: (kind: PermissionKind) => Promise<boolean>;
  /**
   * The same recovery, driven by a failure that already happened.
   *
   * For the browsers that will not answer `permissions.query` — Safari for the camera,
   * Firefox likewise — where a block is only discoverable by being refused. Returns false
   * for a failure that was not a refusal at all, so the caller re-throws it unchanged.
   */
  recover: (kind: PermissionKind, err: unknown) => Promise<boolean>;
  /**
   * Open the recovery dialog unconditionally, whatever the standing says.
   *
   * For the call sites that have already discovered the refusal for themselves and have
   * nothing to hand it to — the face scanner, whose camera failed inside a hook, and the
   * notifications switch, which is looking at a 'denied' it read itself. Resolves true once
   * the permission is granted.
   */
  reask: (kind: PermissionKind) => Promise<boolean>;
  /**
   * Both halves around one action, which is what almost every caller wants.
   *
   * Checks first; runs; and if the run is refused ANYWAY — a stale standing, a browser
   * that does not report one — recovers and runs it exactly once more. Throws
   * PermissionBlockedError when the person leaves it blocked, and re-throws anything that
   * was not a permission problem untouched.
   */
  guard: <T>(kind: PermissionKind, action: () => Promise<T>) => Promise<T>;
}

const Ctx = createContext<PermissionApi | null>(null);

/**
 * Throws outside a provider, for the same reason `useAlert` does: a screen that cannot
 * recover a blocked permission is a bug worth finding at mount, not at the gate.
 */
export function usePermission(): PermissionApi {
  const api = useContext(Ctx);
  if (!api) throw new Error("usePermission must be used inside <PermissionProvider>");
  return api;
}

/**
 * The same thing, or null.
 *
 * For shared code that has to work on screens that may not have a provider — the /preview
 * harness renders the punch card and the face gate in isolation. A gate that throws there
 * would turn "this harness cannot recover a permission" into "this harness does not
 * render", which is a worse failure than the one it was avoiding.
 */
export function useOptionalPermission(): PermissionApi | null {
  return useContext(Ctx);
}

export function PermissionProvider({ children }: { children: React.ReactNode }) {
  /** The permission being recovered right now, or null when nothing is on screen. */
  const [request, setRequest] = useState<PermissionKind | null>(null);

  /**
   * The waiting caller's `resolve`, in a ref rather than in the request object.
   *
   * It must be callable from the dialog's buttons AND from a permission-change event that
   * fires while those buttons are being rendered, and it must not be part of a state
   * update — resolving inside a `setState` updater runs a side effect that React is free
   * to invoke twice.
   */
  const waiting = useRef<((allowed: boolean) => void) | null>(null);

  const open = useCallback(
    (kind: PermissionKind) =>
      new Promise<boolean>((resolve) => {
        /*
         * A second request while one is open releases the first as "not allowed" rather
         * than queueing it. Two of these cannot be answered at once — there is one screen —
         * and a queued caller would sit on a promise nothing was going to settle.
         */
        waiting.current?.(false);
        waiting.current = resolve;
        setRequest(kind);
      }),
    [],
  );

  const settle = useCallback((allowed: boolean) => {
    const resolve = waiting.current;
    waiting.current = null;
    setRequest(null);
    resolve?.(allowed);
  }, []);

  const ensure = useCallback<PermissionApi["ensure"]>(
    async (kind) => {
      const standing = await permissionStanding(kind);

      /*
       * ONLY 'denied' INTERRUPTS. 'prompt' is left alone deliberately: the action about to
       * run will trigger the browser's own dialog, and putting a dialog of ours in front of
       * that would make the ordinary first-time path a two-step ceremony. 'unsupported'
       * means this browser would not say — see the type's note — and 'granted' needs
       * nothing.
       */
      if (standing !== "denied") return true;
      return open(kind);
    },
    [open],
  );

  const recover = useCallback<PermissionApi["recover"]>(
    async (kind, err) => {
      if (!isPermissionDenial(err)) return false;
      return open(kind);
    },
    [open],
  );

  const reask = useCallback<PermissionApi["reask"]>((kind) => open(kind), [open]);

  const guard = useCallback<PermissionApi["guard"]>(
    async (kind, action) => {
      if (!(await ensure(kind))) throw new PermissionBlockedError(kind);

      try {
        return await action();
      } catch (err) {
        // Not a refusal: the caller's own error path is the right one, unchanged.
        if (!(await recover(kind, err))) throw err;
        /*
         * Fixed, so the action runs again — ONCE. The person allowed the permission
         * expressly to make this happen, and making them press the button a second time
         * after they have just followed three steps is the point at which people give up.
         * A second refusal is thrown as itself rather than recovered again, which is what
         * stops this being a loop.
         */
        return await action();
      }
    },
    [ensure, recover],
  );

  const api = useMemo(
    () => ({ ensure, recover, reask, guard }),
    [ensure, recover, reask, guard],
  );

  return (
    <Ctx.Provider value={api}>
      {children}
      {request && (
        <PermissionSheet
          /*
           * Keyed BY KIND so a second request for a different permission mounts a fresh
           * panel. Without it React reuses this instance and the new panel opens carrying
           * the previous one's "your browser would not ask again" state — a warning about
           * the camera, over an explanation about location.
           */
          key={request}
          kind={request}
          onAllowed={() => settle(true)}
          onGiveUp={() => settle(false)}
        />
      )}
    </Ctx.Provider>
  );
}

/** A padlock. Drawn rather than a glyph, so it takes the tone colour and needs no font. */
function LockIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="9" width="12" height="8" rx="1.5" />
      <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
    </svg>
  );
}

/**
 * The dialog itself.
 *
 * THE ORDER ON SCREEN IS THE ORDER OF EFFORT: what is wrong, why it is needed, the one-tap
 * ask, and only then the four steps. Somebody whose browser will still prompt never has to
 * read the steps at all.
 */
function PermissionSheet({
  kind,
  onAllowed,
  onGiveUp,
}: {
  kind: PermissionKind;
  onAllowed: () => void;
  onGiveUp: () => void;
}) {
  const copy = PERMISSION_COPY[kind];
  // Read once, on mount: it depends on the device, which does not change while a dialog is
  // open, and re-deriving it on every render would rebuild the array for nothing.
  const steps = useMemo(() => unblockStepsForThisDevice(kind), [kind]);

  const [asking, setAsking] = useState(false);
  /** Set once an ask has come back refused, so the copy stops offering it as the answer. */
  const [askFailed, setAskFailed] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const restoreTo = useRef<HTMLElement | null>(null);

  /*
   * Held in a ref so the watcher and the focus trap below do not tear down and re-arm every
   * time the parent re-renders with a fresh inline callback — the same reasoning as
   * ConfirmDialog's `cancelRef`. Here it matters more: re-arming the watcher would drop the
   * change event this dialog exists to catch.
   */
  const allowed = useRef(onAllowed);
  allowed.current = onAllowed;
  const giveUp = useRef(onGiveUp);
  giveUp.current = onGiveUp;

  /**
   * THE PART THAT CLOSES THIS BY ITSELF.
   *
   * Two signals, because no single one covers the devices this runs on:
   *
   *   change      Chromium and Firefox fire it on the PermissionStatus the moment the
   *               setting is altered, including from another tab.
   *   focus       iOS, where the switch lives in the Settings app and this page was in the
   *               background when it moved, so no event was ever delivered. Also the
   *               desktop case where the user changed it and the change event was not
   *               implemented for that permission name.
   *
   * A re-check on return is cheap and it is the difference between "it just worked" and a
   * dialog that insists the permission is blocked while the phone's settings say otherwise.
   */
  useEffect(() => {
    let done = false;
    const accept = (standing: PermissionStanding) => {
      if (done || standing !== "granted") return;
      done = true;
      allowed.current();
    };

    const stopWatching = watchPermission(kind, accept);
    const recheck = () => {
      if (document.visibilityState === "hidden") return;
      void permissionStanding(kind).then(accept);
    };

    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);

    return () => {
      stopWatching();
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [kind]);

  // Focus in on open, restore on close, Escape to give up, Tab kept inside — the same
  // treatment as AlertProvider's panel, for the same reasons.
  useEffect(() => {
    restoreTo.current = document.activeElement as HTMLElement | null;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        giveUp.current();
        return;
      }
      if (e.key !== "Tab" || !panel.current) return;

      const focusable = panel.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [tabindex]:not([tabindex="-1"])',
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
    // Empty, and the callback is read through a ref above — the same treatment as
    // ConfirmDialog's. Re-arming this would throw focus back out of the dialog every time
    // the provider re-rendered, and it would restore body scrolling under an open modal.
  }, []);

  const ask = async () => {
    setAsking(true);
    const standing = await askPermission(kind);
    setAsking(false);

    /*
     * 'unsupported' PASSES. It means the ask could not be put — no camera on the device, no
     * Notification API — which is not something the person can fix in settings either.
     * Releasing the caller lets the real action run and report the real problem in its own
     * words, rather than leaving somebody staring at steps that cannot help.
     */
    if (standing === "granted" || standing === "unsupported") {
      onAllowed();
      return;
    }
    setAskFailed(true);
  };

  if (typeof document === "undefined") return null;

  /**
   * PORTALLED, AND z-[80] — ABOVE THE OTHER TWO DIALOGS ON PURPOSE.
   *
   * The scanner overlay is z-50 and the alert and confirm dialogs are z-[70]. A camera
   * refusal is discovered while the scanner is on screen, and a location refusal can be
   * discovered from inside a flow that has an alert queued behind it — so this has to
   * paint above both or it is a modal nobody can reach. The portal is what makes the number
   * mean anything at all; see the long note in ConfirmDialog.
   */
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center p-0 print:hidden sm:items-center sm:p-4">
      <button
        type="button"
        aria-label="Not now"
        onClick={onGiveUp}
        className="absolute inset-0 h-full w-full cursor-default bg-ink/50"
      />

      <div
        ref={panel}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="permission-title"
        aria-describedby="permission-why"
        tabIndex={-1}
        // max-h + scroll: four steps and an explanation is not a short panel on a 5-inch
        // screen, and the buttons at the bottom of it must stay reachable.
        className="relative max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-card border border-line bg-surface shadow-lift outline-none animate-[enter-card_200ms_cubic-bezier(0.16,1,0.3,1)] motion-reduce:animate-none sm:rounded-card"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        {/* A colour bar AND a glyph AND words — colour is never the only channel. Warn
            rather than leave-red: nothing has gone wrong yet, and nothing is lost. */}
        <div aria-hidden="true" className="h-1 w-full bg-warn" />

        <div className="p-5">
          <div className="flex items-start gap-3">
            <span
              aria-hidden="true"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-card bg-warn-soft/18 text-warn"
            >
              <LockIcon />
            </span>
            <div className="min-w-0 flex-1">
              <h2
                id="permission-title"
                className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink"
              >
                {copy.title}
              </h2>
              <p id="permission-why" className="mt-1 text-body text-ink2">
                {copy.why}
              </p>
            </div>
          </div>

          {/*
           * THE ASK COMES FIRST, and it is a real button rather than a link to settings.
           *
           * On a permission that was dismissed rather than blocked — and in Firefox, where
           * a refusal is not remembered unless the box was ticked — this re-opens the
           * browser's own dialog and the whole thing is over in one tap. It is only after
           * that has visibly failed that anybody should be reading steps.
           */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={asking}
              onClick={() => void ask()}
              className="btn btn-primary"
            >
              {asking ? "Asking…" : askFailed ? "Ask again" : "Allow now"}
            </button>
            <button type="button" onClick={onGiveUp} className="btn btn-secondary">
              Not now
            </button>
          </div>

          {askFailed && (
            <p
              role="status"
              className="mt-3 border-l-4 border-warn bg-warn-soft/18 px-4 py-3 text-body text-warn"
            >
              Your browser would not ask again — once {copy.setting.toLowerCase()} is
              blocked, only its settings can change it. The steps below do it, and this
              screen notices as soon as you have.
            </p>
          )}

          <div className="mt-5 border-t border-line pt-4">
            <h3 className="font-display text-label font-semibold uppercase tracking-[0.06em] text-ink3">
              {steps.title}
            </h3>
            <div className="mt-3">
              {/*
               * The install steps' own list, reused rather than re-styled. Numbered,
               * second-person, one instruction per line — the shape is the point, and two
               * variants of it would drift apart the first time either was edited.
               */}
              <StepList steps={steps} />
            </div>
          </div>

          {/* Says the quiet part out loud: nobody has to find this dialog again. */}
          <p role="status" className="mt-4 text-label text-ink3">
            Leave this screen open. As soon as {copy.setting.toLowerCase()} is allowed, this
            closes on its own and carries on where you left off.
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}

"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";

/**
 * DESIGN_PROMPT.md §4 / §5 — Toast.
 *
 * Bottom-centre on mobile, bottom-right on desktop, above the tab bar and clear of the
 * safe-area inset. Enters on translateY + opacity only.
 *
 * The live region is rendered ALWAYS, empty when there is nothing to say. A region
 * inserted at the same moment as its content is not announced by most screen readers —
 * they only watch regions that existed when the mutation happened.
 */

export type ToastTone = "info" | "success" | "error";

interface Toast {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastApi {
  show: (message: string, tone?: ToastTone) => void;
}

const Ctx = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const api = useContext(Ctx);
  // A no-op fallback would hide a missing provider until the day something needed to
  // report a failure and silently did not.
  if (!api) throw new Error("useToast must be used inside <ToastProvider>");
  return api;
}

const TONE: Record<ToastTone, string> = {
  info: "border-line bg-raised text-ink",
  success: "border-present/40 bg-present-soft/18 text-present",
  error: "border-absent/40 bg-absent-soft/18 text-absent",
};

const ICON: Record<ToastTone, string> = { info: "i", success: "✓", error: "!" };

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);

  const show = useCallback((message: string, tone: ToastTone = "info") => {
    const id = nextId.current++;
    setToasts((all) => [...all, { id, message, tone }]);
    // Errors hold longer: they usually ask the user to do something about it.
    setTimeout(
      () => setToasts((all) => all.filter((t) => t.id !== id)),
      tone === "error" ? 7000 : 4000,
    );
  }, []);

  const api = useMemo(() => ({ show }), [show]);

  return (
    <Ctx.Provider value={api}>
      {children}
      <div
        // assertive would interrupt whatever the user is reading; a punch confirmation
        // is not worth that. Errors still get through, just at the next pause.
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex flex-col items-center gap-2 px-4 pb-[calc(env(safe-area-inset-bottom)+72px)] sm:items-end sm:pb-6"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex max-w-[90vw] items-center gap-2 border px-4 py-3 text-body shadow-lift sm:max-w-[380px] ${TONE[t.tone]} animate-[enter-card_200ms_cubic-bezier(0.16,1,0.3,1)] motion-reduce:animate-none`}
          >
            <span aria-hidden="true" className="font-semibold">
              {ICON[t.tone]}
            </span>
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

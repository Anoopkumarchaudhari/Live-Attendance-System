"use client";

import { useEffect, useState } from "react";

/**
 * "Send a new code", under a code box.
 *
 * A code expires in ten minutes and a mail can take longer than that to arrive, or go
 * to spam, or be typed in one digit wrong three times. Until now the only way to another
 * one was Back, the password again, and Continue — which is where somebody who is not
 * sure what went wrong gives up. This asks the server for a fresh code in place.
 *
 * THE COOLDOWN IS THE SERVER'S, SHOWN HERE. Issuance is rate-limited per address; a
 * button that could be pressed again at once would mostly collect refusals. Thirty
 * seconds is the resend interval the OTP service applies, so the countdown says when
 * the next press will actually do something. A refusal is reported by the caller's own
 * error dialog, like every other failed request.
 */
export function ResendCode({
  onResend,
  cooldownSeconds = 30,
}: {
  /** Asks for a fresh code. Rejections are shown by the caller; resolve on success. */
  onResend: () => Promise<void>;
  cooldownSeconds?: number;
}) {
  const [left, setLeft] = useState(cooldownSeconds);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    if (left <= 0) return;
    const timer = window.setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [left]);

  const resend = async () => {
    setSending(true);
    setSent(false);
    try {
      await onResend();
      setSent(true);
      setLeft(cooldownSeconds);
    } catch {
      // Reported by the caller (its alert); nothing to add here. The button simply
      // becomes pressable again.
    } finally {
      setSending(false);
    }
  };

  const waiting = left > 0;
  return (
    <p className="text-label text-ink3">
      Did not get it?{" "}
      <button
        type="button"
        onClick={() => void resend()}
        disabled={waiting || sending}
        className="font-medium text-brand-ink underline underline-offset-2 disabled:no-underline disabled:opacity-70"
      >
        {sending ? "Sending…" : waiting ? `Send a new code in ${left}s` : "Send a new code"}
      </button>
      {sent && (
        <span role="status" className="ml-2 text-present">
          Sent.
        </span>
      )}
    </p>
  );
}

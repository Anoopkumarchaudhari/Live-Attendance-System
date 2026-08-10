"use client";

import { useState } from "react";
import { Drawer } from "../ui/Drawer";
import { Button } from "../ui/primitives";
import { useAlert } from "../ui/AlertDialog";
import { apiFetch } from "../../lib/api";
import { authedFetch } from "../../lib/useApi";
import { RAIL_ICON, RAIL_ROW } from "./railRow";

/**
 * Changing your password from inside the console — the sidebar's counterpart to the
 * "forgot password" link on the sign-in screen.
 *
 * THREE THINGS ARE REQUIRED, and each covers a different way this could be abused:
 *
 *   the current password   proves the person at the keyboard is the account holder and
 *                          not somebody who found a screen left unlocked. Without it,
 *                          an unattended laptop is a permanent account takeover.
 *   a code from your email proves control of the mailbox — the same second factor the
 *                          account already signs in with, applied to the one change
 *                          that would let an intruder keep the account.
 *   the new password       what it says.
 *
 * The reset flow on the sign-in page asks for only the second, because its whole
 * premise is that the first is not known. These are different situations and the forms
 * are deliberately not shared.
 *
 * WHAT IT DOES NOT DO is sign this browser out. The person is standing here and has
 * proved both factors; ending the session they are looking at teaches people that
 * changing a password is disruptive, which is how they stop doing it. Every OTHER
 * device is signed out, which is the part that matters.
 */
export function ChangePasswordButton({ compact = false }: { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [code, setCode] = useState("");
  const alert = useAlert();

  /**
   * Asks for the code, to the address on the account.
   *
   * Pressed rather than fired on open: opening a drawer to see what it does should not
   * put an email in somebody's inbox, and a code that arrives before it is wanted is
   * one that has expired by the time it is typed.
   */
  const sendCode = async () => {
    setSending(true);
    await alert.run(async () => {
      const me = await authedFetch<{ user: { email: string } }>("/auth/me");
      await apiFetch("/auth/otp/request", {
        method: "POST",
        body: { email: me.user.email, purpose: "password_change" },
      });
      setSentTo(me.user.email);
    });
    setSending(false);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    await alert.run(async () => {
      await authedFetch("/auth/password/change", {
        method: "POST",
        body: { currentPassword, newPassword, code },
      });

      setOpen(false);
      setCurrentPassword("");
      setNewPassword("");
      setCode("");
      setSentTo(null);

      alert.show({
        tone: "success",
        title: "Password changed",
        message:
          "Your other devices have been signed out. This one stays signed in.",
      });
    });
    setSaving(false);
  };

  const field = "h-11 w-full border border-line bg-raised px-3 text-body text-ink";

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={compact ? "Change your password" : undefined}
        /*
         * A ROW, not a button — the same recipe as the nav items above it and the sync
         * line beside it, so the key lands in the icon column and "Password" in the
         * label column. It was a `w-full` ghost BUTTON, which is what forced the footer's
         * flex row to wrap and left all three controls on ragged separate lines.
         */
        className={
          compact
            ? "btn btn-ghost btn-sm btn-icon"
            : `${RAIL_ROW} text-ink2 hover:bg-raised hover:text-ink`
        }
      >
        {/*
         * A DRAWN KEY. This was "⚿" (U+26BF) — a text glyph in a console where every
         * other icon is an SVG, which meant it was at the mercy of whatever font
         * happened to have it: a boxed key on Windows, an emoji on some phones, tofu
         * where nothing had it at all. It also could not take the icon colour.
         */}
        <span className={compact ? undefined : RAIL_ICON}>
          <svg
            viewBox="0 0 20 20"
            className="h-5 w-5 text-ink3"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {/* Bow, shaft, two teeth — legible at 20px, where a keyhole is not. */}
            <circle cx="6.5" cy="10" r="3.5" />
            <path d="M10 10h7M14 10v3M16.5 10v2.5" />
          </svg>
        </span>
        {compact ? (
          // 68px cannot hold the word, so the glyph carries it on screen and the label
          // moves to `title` and here — the same trade the nav rows make when collapsed.
          <span className="sr-only">Change password</span>
        ) : (
          "Password"
        )}
      </button>

      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title="Change your password"
        footer={
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="change-password"
              className="flex-1"
              disabled={saving || !sentTo || code.length < 6}
              disabledReason={
                saving
                  ? "Saving…"
                  : !sentTo
                    ? "Send yourself a code first."
                    : "Enter the six-digit code."
              }
            >
              {saving ? "Saving…" : "Change it"}
            </Button>
          </div>
        }
      >
        <form id="change-password" onSubmit={submit} className="space-y-4">
          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              Current password
            </span>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              className={field}
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              New password
            </span>
            <input
              type="password"
              required
              minLength={12}
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              className={field}
            />
            <span className="mt-1 block text-label text-ink3">
              At least 12 characters.
            </span>
          </label>

          <div className="border-t border-line pt-4">
            {sentTo ? (
              <>
                <label className="block">
                  <span className="mb-1 block text-label font-medium text-ink2">
                    Code from your email
                  </span>
                  <input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={code}
                    onChange={(event) =>
                      setCode(event.target.value.replace(/\D/g, "").slice(0, 6))
                    }
                    className={`${field} tnum tracking-[0.3em]`}
                  />
                </label>
                <p className="mt-1 text-label text-ink3">
                  Sent to {sentTo}. It expires in ten minutes.
                </p>
              </>
            ) : (
              <>
                <Button
                  variant="secondary"
                  onClick={() => void sendCode()}
                  disabled={sending}
                  disabledReason="Sending…"
                >
                  {sending ? "Sending…" : "Email me a code"}
                </Button>
                <p className="mt-2 text-label text-ink3">
                  We send a code to the address on your account. Changing a password
                  needs both it and your current password.
                </p>
              </>
            )}
          </div>
        </form>
      </Drawer>
    </>
  );
}

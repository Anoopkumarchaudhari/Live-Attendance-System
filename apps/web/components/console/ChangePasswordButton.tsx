"use client";

import { useState } from "react";
import { Drawer } from "../ui/Drawer";
import { Button } from "../ui/primitives";
import { useAlert } from "../ui/AlertDialog";
import { apiFetch } from "../../lib/api";
import { authedFetch } from "../../lib/useApi";
import { RAIL_ICON, RAIL_ROW, SHEET_ROW } from "./railRow";
import { RevealToggle } from "../ui/Form";

/**
 * Resetting your password from inside the console — the rail's counterpart to the
 * "forgot password" link on the sign-in screen, and now the same shape as it.
 *
 * THE ORDER IS THE POINT: new password, then confirm it, then a code from your email.
 * The code is asked for LAST because it expires in ten minutes, and a form that asks
 * for it first spends those minutes watching somebody think up a password.
 *
 * NO CURRENT PASSWORD. It used to be required, to prove the person at the keyboard was
 * the account holder — but the emailed code proves that too, and proves it against
 * somebody who has the unlocked screen AND the old password. All the old field reliably
 * did was turn away the people who came here because they could no longer remember it.
 *
 * THE CONFIRMATION IS A TYPO GUARD, not a credential, so it never leaves this file: a
 * new password nobody can retype is one nobody can sign in with tomorrow. Both boxes
 * are masked by default and a single Show reveals them together, because the guard is
 * against a typo and reading the thing back is the cheapest way to catch one.
 *
 * WHAT IT DOES NOT DO is sign this browser out. The person is standing here and has read
 * the code out of their own mailbox; ending the session they are looking at teaches
 * people that changing a password is disruptive, which is how they stop doing it. Every
 * OTHER device is signed out, which is the part that matters.
 */
export function ChangePasswordButton({
  compact = false,
  sheet = false,
}: {
  /** The 68px collapsed rail: the key carries it alone and the label goes to `title`. */
  compact?: boolean;
  /**
   * The phone's More sheet, whose rows are taller and flush to the sheet's own padding
   * rather than inset like the rail's.
   *
   * IT EXISTS BECAUSE THE PHONE HAD NO WAY TO CHANGE A PASSWORD AT ALL. This control
   * lived only in the desktop rail's Settings block; the sheet that replaces that block
   * on a phone carried sync, install and sign-out and simply omitted it — so half the
   * people using this product, the half who only ever open it on a phone, could not
   * reach their own password without finding a laptop.
   */
  sheet?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [code, setCode] = useState("");
  /*
   * ONE switch for both boxes, because they hold the same secret typed twice —
   * revealing one and not the other would leave the comparison the confirmation exists
   * to make only half doable.
   */
  const [shown, setShown] = useState(false);
  const alert = useAlert();

  /*
   * Held back until the confirmation has something in it — a mismatch shown against an
   * empty box is just an accusation of not having finished typing yet.
   */
  const mismatch = confirmPassword.length > 0 && confirmPassword !== newPassword;
  const passwordsReady = newPassword.length >= 12 && confirmPassword === newPassword;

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
    if (!passwordsReady) return;
    setSaving(true);
    await alert.run(async () => {
      await authedFetch("/auth/password/change", {
        method: "POST",
        body: { newPassword, code },
      });

      setOpen(false);
      setNewPassword("");
      setConfirmPassword("");
      setCode("");
      setSentTo(null);
      setShown(false);

      alert.show({
        tone: "success",
        title: "Password updated",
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
        title={compact ? "Reset your password" : undefined}
        /*
         * A ROW, not a button — the same recipe as the nav items above it and the sync
         * line beside it, so the key lands in the icon column and "Password" in the
         * label column. It was a `w-full` ghost BUTTON, which is what forced the footer's
         * flex row to wrap and left all three controls on ragged separate lines.
         */
        className={
          compact
            ? "btn btn-ghost btn-sm btn-icon"
            : sheet
              ? // The sheet's own row recipe, shared with the destination list it sits
                // under, so the account rows and the navigation rows scan as one list.
                // The width is spelled out because a <button> does not stretch the way
                // a link in a list item does: 100% plus the recipe's two 8px overhangs.
                `${SHEET_ROW} w-[calc(100%+1rem)] text-left text-ink`
              : `${RAIL_ROW} text-ink2 hover:bg-raised hover:text-ink`
        }
      >
        {/*
         * A DRAWN KEY. This was "⚿" (U+26BF) — a text glyph in a console where every
         * other icon is an SVG, which meant it was at the mercy of whatever font
         * happened to have it: a boxed key on Windows, an emoji on some phones, tofu
         * where nothing had it at all. It also could not take the icon colour.
         */}
        <span className={compact || sheet ? undefined : RAIL_ICON}>
          <svg
            viewBox="0 0 20 20"
            // `group-hover` answers the sheet row's hover (SHEET_ROW is the group). In
            // the rail there is no group above it, so the class simply never matches.
            className="h-5 w-5 shrink-0 text-ink3 transition-colors duration-micro group-hover:text-brand-ink"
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
          <span className="sr-only">Reset password</span>
        ) : (
          "Reset password"
        )}
      </button>

      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title="Reset your password"
        footer={
          <div className="flex gap-2">
            <Button variant="secondary" className="flex-1" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="change-password"
              className="flex-1"
              disabled={saving || !passwordsReady || !sentTo || code.length < 6}
              /*
               * The reasons are read in the order the form is filled in, so the one shown
               * is always the next thing to do rather than the last thing checked.
               */
              disabledReason={
                saving
                  ? "Saving…"
                  : newPassword.length < 12
                    ? "Choose a new password of at least 12 characters."
                    : confirmPassword !== newPassword
                      ? "The two passwords do not match."
                      : !sentTo
                        ? "Send yourself a code first."
                        : "Enter the six-digit code."
              }
            >
              {saving ? "Saving…" : "Update password"}
            </Button>
          </div>
        }
      >
        <form id="change-password" onSubmit={submit} className="space-y-4">
          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              New password
            </span>
            <div className="relative">
              <input
                type={shown ? "text" : "password"}
                required
                minLength={12}
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                className={`${field} pr-16`}
              />
              <RevealToggle shown={shown} onToggle={() => setShown((v) => !v)} />
            </div>
            <span className="mt-1 block text-label text-ink3">
              At least 12 characters.
            </span>
          </label>

          <label className="block">
            <span className="mb-1 block text-label font-medium text-ink2">
              Confirm new password
            </span>
            <div className="relative">
              <input
                type={shown ? "text" : "password"}
                required
                minLength={12}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                aria-invalid={mismatch || undefined}
                // `leave` is this palette's red — the same one FormError draws with.
                // There is no `danger` token, and `absent` is the amber that means
                // something else.
                className={`${field} pr-16 ${mismatch ? "border-leave" : ""}`}
              />
              <RevealToggle shown={shown} onToggle={() => setShown((v) => !v)} />
            </div>
            {/*
             * Announced as well as coloured. The mismatch is the one error in this form
             * that is caught before the request, so it is the one a screen reader would
             * otherwise never hear about.
             */}
            {mismatch && (
              <span role="alert" className="mt-1 block text-label text-leave">
                The two passwords do not match.
              </span>
            )}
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
                {/*
                 * SHUT UNTIL THE PASSWORD IS SETTLED. The code lives ten minutes; asking
                 * for it before the person has chosen and retyped a password spends that
                 * window on the part they have not started yet, and an expired code is
                 * indistinguishable from a wrong one to whoever is typing it.
                 */}
                <Button
                  // Explicit, because it sits INSIDE the form and a bare <button> in a
                  // form submits it — this one asks for the code, it does not save.
                  type="button"
                  variant="secondary"
                  onClick={() => void sendCode()}
                  disabled={sending || !passwordsReady}
                  disabledReason={
                    sending
                      ? "Sending…"
                      : newPassword.length < 12
                        ? "Choose a new password of at least 12 characters first."
                        : "Confirm the new password first."
                  }
                >
                  {sending ? "Sending…" : "Email me a code"}
                </Button>
                <p className="mt-2 text-label text-ink3">
                  We send a code to the address on your account. Resetting your password
                  needs it — there is no way to finish without reading your email.
                </p>
              </>
            )}
          </div>
        </form>
      </Drawer>
    </>
  );
}

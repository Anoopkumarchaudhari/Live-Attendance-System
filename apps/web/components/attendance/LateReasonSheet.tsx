"use client";

import { useEffect, useState } from "react";
import { Drawer } from "../ui/Drawer";
import { Button } from "../ui/primitives";
import { formatHhMm } from "../../lib/dates";

/**
 * The box a late arrival fills in before their check-in goes through.
 *
 * WHY IT INTERRUPTS, when §3.5 is explicit that check-in does NOT confirm. That rule is
 * about a tap somebody might not have meant; this is about a fact only they know. The
 * check-in is going to become a half day either way — the interruption is the difference
 * between a deduction with an account of itself and one that gets argued about at
 * payday, and the moment to collect it is the moment the person is standing there.
 *
 * It asks for prose, in a textarea, with no dropdown of canned excuses. A fixed list
 * ("Traffic / Personal / Medical") is faster to fill and worth nothing to read: what an
 * owner needs a month later is the sentence, not the category.
 *
 * THE SAME SHEET EDITS IT. Wording typed one-handed at a gate is worth being able to fix
 * from a desk an hour later, and doing that in the box it was written in — rather than a
 * second, subtly different form — is what keeps the two consistent.
 */
export function LateReasonSheet({
  open,
  mode,
  halfDayAfter,
  initial,
  busy,
  onSubmit,
  onCancel,
}: {
  open: boolean;
  /** 'check-in' gates a punch; 'edit' changes what is already recorded for today. */
  mode: "check-in" | "edit";
  /**
   * The company's cutoff, so the sheet can say what it is rather than "late".
   *
   * Explicitly `| undefined` on all three: exactOptionalPropertyTypes is on, so an
   * optional prop and a prop that may be passed as undefined are different types here
   * — and every caller reads these out of a response that has not necessarily arrived.
   */
  halfDayAfter?: string | null | undefined;
  initial?: string | null | undefined;
  busy?: boolean | undefined;
  onSubmit: (reason: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial ?? "");

  /*
   * Reset when the sheet OPENS, not on every render of a closed one. Two things depend
   * on it: editing opens holding what is already saved rather than an empty box, and a
   * check-in that failed and is being retried opens holding what was typed the first
   * time — retyping an explanation because the geofence rejected the first attempt is
   * how somebody gives up and asks a colleague to punch for them.
   */
  useEffect(() => {
    if (open) setText(initial ?? "");
  }, [open, initial]);

  // Trimmed, because the server trims before it measures. A box holding three spaces
  // must not offer a button that is about to come back as a validation error.
  const enough = text.trim().length >= 3;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!enough || busy) return;
    onSubmit(text.trim());
  };

  return (
    <Drawer
      open={open}
      onClose={onCancel}
      title={mode === "check-in" ? "Why are you late?" : "Your reason for today"}
      footer={
        <div className="flex flex-col gap-2">
          <Button
            type="submit"
            form="late-reason"
            // The same navy the card's own CHECK IN wears, because this button IS the
            // check-in now — the one on the card behind it did not record anything.
            variant={mode === "check-in" ? "checkin" : "primary"}
            block
            className="h-14 text-h1"
            disabled={!enough || busy}
            /*
             * §9 — a control is never inert without a visible reason. "Type a reason
             * first" says what to do; a greyed button with no explanation is read as
             * the app being broken, and this one stands between somebody and their
             * attendance.
             */
            disabledReason={
              busy ? "Saving…" : "Type a reason first — it cannot be left blank."
            }
          >
            {busy
              ? "Saving…"
              : mode === "check-in"
                ? "CHECK IN"
                : "Save reason"}
          </Button>
          <Button variant="secondary" block className="h-12" onClick={onCancel}>
            {mode === "check-in" ? "Not now" : "Cancel"}
          </Button>
        </div>
      }
    >
      <form id="late-reason" onSubmit={submit} className="space-y-4">
        <p className="text-body text-ink2">
          {mode === "check-in" ? (
            <>
              Checking in
              {halfDayAfter ? (
                <>
                  {" "}
                  after{" "}
                  <span className="tnum font-medium text-ink">
                    {formatHhMm(halfDayAfter)}
                  </span>
                </>
              ) : null}{" "}
              counts as a half day. Say what happened, and your check-in is recorded with
              it.
            </>
          ) : (
            <>
              You can change the wording for as long as today lasts. After that it stays
              as the account you gave this morning.
            </>
          )}
        </p>

        <label className="block">
          <span className="mb-1 block text-label font-medium text-ink2">Reason</span>
          <textarea
            required
            minLength={3}
            maxLength={500}
            rows={4}
            autoFocus
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Held up in traffic on the bypass"
            className="w-full border border-line bg-raised px-3 py-2 text-body text-ink"
          />
          <span className="mt-1 block text-label text-ink3">
            {/* Said plainly and up front. Somebody who discovers afterwards that their
                employer reads this feels tricked into it; somebody told first writes a
                sentence they are willing to stand behind. */}
            Your employer sees this beside today&rsquo;s attendance. You can edit it
            until the end of the day.
          </span>
        </label>
      </form>
    </Drawer>
  );
}

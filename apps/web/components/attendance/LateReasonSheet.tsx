"use client";

import { useEffect, useState } from "react";
import { Drawer } from "../ui/Drawer";
import { Button } from "../ui/primitives";
import { CONTROL_AREA } from "../ui/Form";

/**
 * Where somebody says why they arrived late, or changes what they said today. Their
 * check-in is already recorded (0047), so closing this loses nothing.
 *
 * It asks for prose, with no dropdown of canned excuses: what an owner needs a month
 * later is the sentence, not the category.
 */
export function LateReasonSheet({
  open,
  mode,
  initial,
  busy,
  onSubmit,
  onCancel,
}: {
  open: boolean;
  /** 'write' when nothing was said yet; 'edit' changes what is recorded for today. */
  mode: "write" | "edit";
  initial?: string | null | undefined;
  busy?: boolean | undefined;
  onSubmit: (reason: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial ?? "");

  // Reset when the sheet OPENS: editing starts from what is already saved.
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
      title={mode === "write" ? "Why were you late?" : "Your reason for today"}
      footer={
        <div className="flex flex-col gap-2">
          <Button
            type="submit"
            form="late-reason"
            variant="primary"
            block
            className="h-14 text-h1"
            disabled={!enough || busy}
            /*
             * §9 — a control is never inert without a visible reason. "Type a reason
             * first" says what to do; a greyed button with no explanation is read as
             * the app being broken.
             */
            disabledReason={
              busy ? "Saving…" : "Type a reason first — it cannot be left blank."
            }
          >
            {busy ? "Saving…" : "Save reason"}
          </Button>
          <Button variant="secondary" block className="h-12" onClick={onCancel}>
            {mode === "write" ? "Not now" : "Cancel"}
          </Button>
        </div>
      }
    >
      <form id="late-reason" onSubmit={submit} className="space-y-4">
        <p className="text-body text-ink2">
          {mode === "write" ? (
            <>Your check-in is saved. Say what happened, in a few words.</>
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
            className={CONTROL_AREA}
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

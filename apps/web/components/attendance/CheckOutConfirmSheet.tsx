"use client";

import { Drawer } from "../ui/Drawer";

/**
 * DESIGN_PROMPT.md §3.5 — the check-out confirmation.
 *
 * Check-in does not confirm; check-out does. An accidental check-in costs the user a
 * correction, an accidental check-out ends their day and cuts their pay — the two are
 * not symmetric and the interface should not pretend they are.
 *
 * The sheet states the consequence in the numbers the user is about to commit to,
 * rather than asking "Are you sure?", which nobody reads.
 */
export function CheckOutConfirmSheet({
  open,
  workedMinutes,
  firstIn,
  timezone = null,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  workedMinutes: number;
  firstIn: Date | null;
  /**
   * The company's zone. The check-in time was formatted in the DEVICE's zone, so a
   * phone set to another country showed a different time here than on the attendance
   * table a tap away — the one pair of numbers somebody checks against each other.
   */
  timezone?: string | null | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const h = Math.floor(Math.max(0, workedMinutes) / 60);
  const m = Math.max(0, workedMinutes) % 60;
  const clock = new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    ...(timezone ? { timeZone: timezone } : {}),
  });

  return (
    <Drawer
      open={open}
      onClose={onCancel}
      title="End your day?"
      footer={
        <div className="flex flex-col gap-2">
          {/* Destructive action first on mobile is a thumb-reach decision, but the
              cancel sits below it so a mis-tap lands on the safe one. */}
          <button
            type="button"
            onClick={onConfirm}
            className="btn btn-checkout btn-block h-16 text-h1 tracking-[0.02em]"
          >
            CHECK OUT
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="btn btn-secondary btn-block h-12"
          >
            Keep working
          </button>
        </div>
      }
    >
      <p className="text-body text-ink2">
        {firstIn ? (
          <>
            You checked in at{" "}
            <span className="tnum font-medium text-ink">{clock.format(firstIn)}</span>.{" "}
          </>
        ) : null}
        Checking out records{" "}
        <span className="tnum font-medium text-ink">
          {h}h {String(m).padStart(2, "0")}m
        </span>{" "}
        of work for today.
      </p>
      {/*
       * THE SAME RULE THE CARD ENFORCES, said before the tap rather than after it. This
       * line used to promise "you can check in again afterwards", which the state machine
       * has never allowed — one check in and one check out per day — so the person who
       * believed it found both buttons dead when they came back from lunch.
       */}
      <p className="mt-3 text-label text-ink3">
        This ends your day. Attendance is one check in and one check out per day, so there
        is no checking back in afterwards — if you are only stepping out, keep working.
      </p>
    </Drawer>
  );
}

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
  onConfirm,
  onCancel,
}: {
  open: boolean;
  workedMinutes: number;
  firstIn: Date | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const h = Math.floor(Math.max(0, workedMinutes) / 60);
  const m = Math.max(0, workedMinutes) % 60;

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
            <span className="tnum font-medium text-ink">
              {new Intl.DateTimeFormat(undefined, {
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              }).format(firstIn)}
            </span>
            .{" "}
          </>
        ) : null}
        Checking out records{" "}
        <span className="tnum font-medium text-ink">
          {h}h {String(m).padStart(2, "0")}m
        </span>{" "}
        of work for today.
      </p>
      <p className="mt-3 text-label text-ink3">
        You can check in again afterwards if you come back — the day adds up
        across all your punches.
      </p>
    </Drawer>
  );
}

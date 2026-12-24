"use client";

import { useEffect, useState } from "react";
import { useAlert } from "../ui/AlertDialog";
import { Button, Card } from "../ui/primitives";
import { authedFetch } from "../../lib/useApi";
import { LateReasonSheet } from "./LateReasonSheet";

/**
 * Why they arrived late today: what they wrote, or the way to write it.
 *
 * With nothing written and the company requiring it (0047), the sheet opens by itself, once
 * per visit to the page. The check-in is already recorded, so "Not now" is always there.
 *
 * Editing ends at midnight on the SERVER's `editable`; the RLS policy is the control.
 */
export function TodayReason({
  attendanceId,
  reason,
  required,
  onSaved,
}: {
  attendanceId: string;
  reason: { text: string; editable: boolean } | null;
  required: boolean;
  onSaved: () => void;
}) {
  const missing = reason === null;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const alert = useAlert();

  useEffect(() => {
    if (required && missing) setOpen(true);
  }, [required, missing]);

  const save = async (text: string) => {
    setSaving(true);
    await alert.run(async () => {
      await authedFetch(`/me/attendance/${attendanceId}/late-reason`, {
        method: "PUT",
        body: { reason: text },
      });
      setOpen(false);
      onSaved();
    });
    setSaving(false);
  };

  return (
    <Card
      title={missing ? "You arrived late today" : "Your reason for today"}
      actions={
        missing || reason.editable ? (
          <Button variant={missing && required ? "primary" : "secondary"} onClick={() => setOpen(true)}>
            {missing ? (required ? "Write reason" : "Write reason (optional)") : "Edit"}
          </Button>
        ) : undefined
      }
    >
      {missing ? (
        <p className="text-label text-ink3">Your check-in is saved.</p>
      ) : (
        <>
          <p className="text-body italic text-ink2">&ldquo;{reason.text}&rdquo;</p>
          <p className="mt-2 text-label text-ink3">
            {reason.editable
              ? "Your employer can see this. You can change the wording until the end of today."
              : "Recorded with your check-in. The day has ended, so this is now permanent."}
          </p>
        </>
      )}

      <LateReasonSheet
        open={open}
        mode={missing ? "write" : "edit"}
        initial={reason?.text}
        busy={saving}
        onCancel={() => setOpen(false)}
        onSubmit={(text) => void save(text)}
      />
    </Card>
  );
}

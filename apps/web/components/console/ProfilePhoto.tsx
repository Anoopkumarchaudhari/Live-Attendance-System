"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { authedFetch } from "../../lib/useApi";
import { useLiveReload } from "../../lib/live";
import { useAlert } from "../ui/AlertDialog";
import type { CapturedFace } from "./FaceCaptureDialog";

/**
 * The profile photo — the face attendance is matched against.
 *
 * IT IS NO LONGER AN AVATAR. Since 0011 a punch is checked against this image's
 * template, so the rules around it are the rules around somebody's attendance:
 *
 *   * Taken live, never uploaded. A file from a disk says nothing about who chose it,
 *     and "upload a colleague's portrait" is a buddy-punching attack that needs no
 *     skill whatsoever.
 *   * The FIRST one is self-service. There is nothing to protect yet and the person is
 *     already authenticated as themselves.
 *   * Every REPLACEMENT is approved by the owner. Whoever can silently swap this image
 *     can hand their attendance to somebody else.
 *
 * The server enforces all three. This screen only offers the action the server has
 * already said is available — `canCapture` is computed there, and the enrolment route
 * re-derives it rather than trusting what it is sent.
 */

const FaceCaptureDialog = dynamic(
  () => import("./FaceCaptureDialog").then((m) => m.FaceCaptureDialog),
  { ssr: false },
);

interface FaceState {
  enrolled: boolean;
  photoUrl: string | null;
  canCapture: boolean;
  needsApprovalToChange: boolean;
  photoRequest: { id: string; status: string; createdAt: string } | null;
}

export function ProfilePhoto({
  photoUrl,
  name,
  onChanged,
}: {
  /** From the profile payload; used until /me/face reports its own, fresher one. */
  photoUrl: string | null;
  name: string;
  /** Called after the server has the new photo, so the caller can refetch. */
  onChanged: () => void;
}) {
  const [state, setState] = useState<FaceState | null>(null);
  const [open, setOpen] = useState(false);
  /** Remounts the capture dialog, which is how Retake gets a fresh camera. */
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const alert = useAlert();

  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

  const load = useCallback(async () => {
    try {
      setState(await authedFetch<FaceState>("/me/face"));
    } catch {
      // A profile page that cannot reach the face endpoint still shows the photo it
      // was given. It just cannot offer to change it, which is the safe direction.
      setState(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * THE OWNER'S ANSWER, WHILE THE PROFILE IS OPEN. An approval opens a window that
   * closes the moment it is used, so the button it unlocks should appear when the
   * decision is made rather than on the next visit.
   *
   * Not `load`: that clears the state when the read fails, which is right for a first
   * load and wrong for a background one — a dropped connection must not take away a
   * button that was correctly showing.
   */
  useLiveReload(() => {
    void authedFetch<FaceState>("/me/face")
      .then(setState)
      .catch(() => {});
  }, ["profile"]);

  /**
   * Save.
   *
   * Photo first, then the template — and the template write is what actually commits
   * the change. If the upload fails there is nothing to point at and nothing is
   * recorded; if the enrolment fails the uploaded object is simply never referenced.
   * The other order would leave a record pointing at a photo that does not exist.
   */
  const save = useCallback(
    async (captured: CapturedFace) => {
      setBusy(true);
      /*
       * `alert.run` rather than a hand-rolled try/catch.
       *
       * It reports whatever was thrown through the one dialog — including the
       * server's field-by-field detail, which every hand-rolled catch here used to
       * discard in favour of "Could not save your photo." That is how an upload
       * rejected for a named missing field became an unactionable sentence.
       */
      await alert.run(async () => {
        const issued = await authedFetch<{ url: string; photoKey: string }>(
          "/attendance/upload-url",
          {
            method: "POST",
            // `profile`, so it is keyed outside the punches/ prefix and survives the
            // daily purge. A punch photo lives for a day; this one has to outlive it.
            body: { purpose: "profile", contentLength: captured.photo.size },
          },
        );
        const put = await fetch(issued.url, {
          method: "PUT",
          body: captured.photo,
          headers: { "Content-Type": "image/jpeg" },
        });
        if (!put.ok) throw new Error("The photo could not be uploaded.");

        await authedFetch("/me/face/enrol", {
          method: "POST",
          body: {
            descriptor: captured.reading.descriptor,
            photoKey: issued.photoKey,
            consent: true,
          },
        });

        URL.revokeObjectURL(captured.previewUrl);
        setOpen(false);
        await load();
        onChanged();
        alert.show({
          tone: "success",
          title: "Photo saved",
          message: "Attendance will match against this photo from now on.",
        });
      });
      setBusy(false);
    },
    [alert, load, onChanged],
  );

  const requestChange = useCallback(async () => {
    setBusy(true);
    await alert.run(async () => {
      await authedFetch("/me/photo-request", {
        method: "POST",
        body: reason.trim() ? { reason: reason.trim() } : {},
      });
      setAsking(false);
      setReason("");
      await load();
      alert.show({
        tone: "success",
        title: "Request sent",
        message:
          "Your employer will decide. The option to take a new photo appears here once it is approved.",
      });
    });
    setBusy(false);
  }, [alert, load, reason]);

  const shown = state?.photoUrl ?? photoUrl;
  const pending = state?.photoRequest?.status === "pending";
  const approved = state?.photoRequest?.status === "approved";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-4">
        <div className="h-20 w-20 shrink-0 overflow-hidden rounded-card border border-line bg-raised">
          {shown ? (
            /*
             * A plain <img>, not next/image. The source is a short-lived signed link to
             * private storage — next/image would need a permanent, publicly reachable
             * host to fetch and cache from, which is exactly what this bucket is not.
             * The image is already 400px, so there is nothing left to optimise.
             */
            <img src={shown} alt="" className="h-full w-full object-cover" />
          ) : (
            <span className="flex h-full w-full items-center justify-center font-display text-h1 font-bold uppercase text-ink3">
              {initials || "—"}
            </span>
          )}
        </div>

        <div className="min-w-0">
          {/* The one case the whole feature exists for, said plainly. */}
          {state && !state.enrolled && (
            <p className="text-body font-medium text-ink">
              No photo set. Attendance needs one before you can check in.
            </p>
          )}
          {state?.enrolled && (
            <p className="text-body text-ink2">
              Attendance is matched against this photo.
            </p>
          )}

          <div className="mt-2 flex flex-wrap gap-2">
            {state?.canCapture && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setAttempt((n) => n + 1);
                  setOpen(true);
                }}
                className="btn btn-primary btn-sm"
              >
                {state.enrolled ? "Take a new photo" : "Take photo"}
              </button>
            )}

            {state &&
              state.enrolled &&
              !state.canCapture &&
              state.needsApprovalToChange &&
              !pending && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setAsking((v) => !v)}
                  className="btn btn-secondary btn-sm"
                >
                  Request a photo update
                </button>
              )}
          </div>

          {pending && (
            <p className="mt-2 text-label text-ink3">
              Your photo update request is waiting for a decision.
            </p>
          )}
          {approved && (
            <p className="mt-2 text-label text-present">
              Approved — take a new photo now. The approval is used up once you do.
            </p>
          )}
        </div>
      </div>

      {/*
       * The reason box, only when asked for. It is optional — an owner can decide
       * without one — but "these glasses are new" is the difference between a decision
       * and a guess.
       */}
      {asking && (
        <div className="rounded-ctl border border-line bg-raised p-3">
          <label className="block text-body">
            <span className="mb-1 block font-medium text-ink2">
              Why? <span className="font-normal text-ink3">optional</span>
            </span>
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
              placeholder="New glasses, beard, the photo no longer matches…"
              className="h-11 w-full border border-line bg-surface px-3 text-body text-ink placeholder:text-ink3"
            />
          </label>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void requestChange()}
              className="btn btn-primary btn-sm"
            >
              {busy ? "Sending…" : "Send request"}
            </button>
            <button
              type="button"
              onClick={() => setAsking(false)}
              className="btn btn-secondary btn-sm"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Failures and confirmations both go through the alert dialog — see
          components/ui/AlertDialog. Nothing is reported inline here any more. */}

      {open && (
        <FaceCaptureDialog
          key={attempt}
          title={state?.enrolled ? "Take a new photo" : "Set your photo"}
          onCaptured={(captured) => void save(captured)}
          onRetake={() => setAttempt((n) => n + 1)}
          onCancel={() => setOpen(false)}
        />
      )}
    </div>
  );
}

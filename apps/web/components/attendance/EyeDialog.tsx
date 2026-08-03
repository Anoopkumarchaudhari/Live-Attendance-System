"use client";

import { Drawer } from "../ui/Drawer";
import { Field } from "../ui/primitives";

/**
 * DESIGN_PROMPT.md §4.4 — the eye.
 *
 * What the owner sees when they want to know whether a punch is real: the selfie, the
 * distance from the office, the GPS accuracy, and whether the device said its clock or
 * location was being tampered with.
 *
 * THE PHOTO EXPIRES. The retention job deletes the object and leaves the row, so a
 * missing photo is the NORMAL state for anything older than the retention window — it
 * has to read as "this is how the system works", not as evidence being unavailable.
 * Getting that wrong turns a working privacy control into an apparent cover-up.
 */

export interface PunchEvidence {
  employeeName: string;
  workDate: string;
  direction: "in" | "out";
  at: string;
  photoUrl: string | null;
  photoExpired: boolean;
  distanceMetres: number | null;
  accuracyMetres: number | null;
  withinGeofence: boolean;
  flags: readonly string[];
}

export function EyeDialog({
  evidence,
  onClose,
}: {
  evidence: PunchEvidence | null;
  onClose: () => void;
}) {
  return (
    <Drawer
      open={evidence !== null}
      onClose={onClose}
      title={evidence ? `${evidence.employeeName} · ${evidence.workDate}` : ""}
    >
      {evidence && (
        <>
          <div className="aspect-[3/4] w-full overflow-hidden border border-line bg-raised">
            {evidence.photoUrl ? (
              // A plain <img>, not next/image: this is a signed, short-lived object
              // URL from our own storage, and the optimiser would proxy and cache a
              // photo the retention job is supposed to be able to delete.
              <img
                src={evidence.photoUrl}
                alt={`Punch photo for ${evidence.employeeName} on ${evidence.workDate}`}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                <span aria-hidden="true" className="text-2xl text-ink3">
                  ⌧
                </span>
                <p className="text-body text-ink2">
                  {evidence.photoExpired
                    ? "Photo deleted on schedule"
                    : "No photo was captured"}
                </p>
                <p className="text-label text-ink3">
                  {evidence.photoExpired
                    ? "Punch photos are removed automatically once the retention period ends. The punch itself, and everything below, is permanent."
                    : "The punch was recorded without one."}
                </p>
              </div>
            )}
          </div>

          <dl className="mt-4 space-y-2">
            <Field
              label="Recorded"
              value={`${evidence.direction === "in" ? "Check in" : "Check out"} · ${evidence.at}`}
            />
            <Field
              label="Distance from office"
              value={
                evidence.distanceMetres === null
                  ? "—"
                  : `${Math.round(evidence.distanceMetres)} m`
              }
            />
            <Field
              label="GPS accuracy"
              value={
                evidence.accuracyMetres === null
                  ? "—"
                  : `± ${Math.round(evidence.accuracyMetres)} m`
              }
            />
          </dl>

          <div className="mt-4 flex flex-wrap gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-label font-medium ${
                evidence.withinGeofence
                  ? "bg-present-soft/18 text-present"
                  : "bg-absent-soft/18 text-absent"
              }`}
            >
              <span aria-hidden="true">
                {evidence.withinGeofence ? "✓" : "!"}
              </span>
              {evidence.withinGeofence
                ? "Inside the geofence"
                : "Outside the geofence"}
            </span>

            {/*
             * Flags are stated, never hidden and never used to auto-reject. A mock-location
             * flag on a cheap phone with a broken GPS is common enough that treating it as
             * proof of fraud would punish the wrong people; the owner decides.
             */}
            {evidence.flags.map((flag) => (
              <span
                key={flag}
                className="inline-flex items-center gap-1.5 rounded-pill bg-leave-soft/18 px-2 py-0.5 text-label font-medium text-leave"
              >
                <span aria-hidden="true">!</span>
                {flag}
              </span>
            ))}
          </div>

          {evidence.flags.length > 0 && (
            <p className="mt-3 text-label text-ink3">
              A flag is a note, not a verdict — a device with a poor GPS raises
              these honestly. Nothing has been rejected automatically.
            </p>
          )}
        </>
      )}
    </Drawer>
  );
}

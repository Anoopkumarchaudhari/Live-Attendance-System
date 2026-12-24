"use client";

import { Drawer } from "../ui/Drawer";
import { formatDate } from "../../lib/dates";
import { Field } from "../ui/primitives";
import { Avatar } from "../console/Avatar";

/**
 * DESIGN_PROMPT.md §4.4 — the eye.
 *
 * What an owner sees when they want to know whether a day's punches are real: the photo
 * taken at each one, the face on file it was matched against, the distance from the
 * office, the GPS accuracy, and whether the server actually performed the face check or
 * merely recorded that it could not.
 *
 * A DAY, NOT A PUNCH. It used to take one punch, which meant the arrival and the
 * departure had to be opened separately and could not be compared — and comparing them
 * is most of the point, because the question people dispute is whether the same person
 * did both.
 *
 * THE PHOTO EXPIRES. The retention job deletes the object and leaves the row, so a
 * missing photo is the NORMAL state for anything past the retention window — it has to
 * read as "this is how the system works", not as evidence being unavailable. Getting
 * that wrong turns a working privacy control into an apparent cover-up.
 */

export interface PunchEvidence {
  id: string;
  direction: "in" | "out";
  at: string;
  photoUrl: string | null;
  photoExpired: boolean;
  distanceMetres: number | null;
  accuracyMetres: number | null;
  flagged: boolean;
  /** TRUE checked and matched, FALSE accepted during an outage, NULL no template. */
  faceVerified: boolean | null;
  faceSimilarity: number | null;
  source: string;
}

export interface DayEvidence {
  attendanceId: string;
  employeeName: string;
  employeeCode: string | null;
  workDate: string;
  dayStatus: string;
  timezone: string;
  /** The enrolled face each punch below was compared against, when we can show it. */
  profilePhotoUrl: string | null;
  punches: PunchEvidence[];
}

/**
 * The three states of `face_verified`, said in words.
 *
 * FALSE IS NOT A FAILURE, and this is the distinction the whole column exists to carry:
 * it means the punch was accepted while the database was unreachable, because a punch
 * has to be recordable during an outage. Rendering it as "not verified" in the same red
 * as a mismatch would accuse somebody of something that happened to the network.
 */
function verificationOf(punch: PunchEvidence): {
  tone: "good" | "warn" | "neutral";
  label: string;
  detail: string;
} {
  if (punch.faceVerified === true) {
    return {
      tone: "good",
      label: "Face checked",
      detail:
        "The server compared this scan against the photo on their profile and it matched.",
    };
  }
  if (punch.faceVerified === false) {
    return {
      tone: "warn",
      label: "Not checked — recorded offline",
      detail:
        "The database was unreachable, so the punch was accepted without the comparison. That is by design: attendance must still record during an outage.",
    };
  }
  return {
    tone: "neutral",
    label: "No face check",
    detail: "This person had no photo on file when the punch was made.",
  };
}

const TONE = {
  good: "bg-present-soft/18 text-present",
  warn: "bg-warn-soft/18 text-warn",
  neutral: "bg-raised text-ink3",
} as const;

function clockOf(iso: string, timezone: string): string {
  // 12-hour, like the row this dialog was opened from. The eye exists to reconcile a
  // punch against the table behind it, so the two must not disagree about notation.
  return new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: timezone,
  }).format(new Date(iso));
}

export function EyeDialog({
  evidence,
  loading,
  onClose,
}: {
  evidence: DayEvidence | null;
  /** The drawer opens before the request lands, so it has a state to show meanwhile. */
  loading?: boolean;
  onClose: () => void;
}) {
  const open = evidence !== null || Boolean(loading);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={
        evidence
          ? `${evidence.employeeName} · ${formatDate(evidence.workDate)}`
          : "Punch evidence"
      }
    >
      {!evidence && loading && (
        <div className="space-y-3">
          <div className="skeleton h-56 bg-line/25" />
          <div className="skeleton h-4 w-2/3 bg-line/25" />
          <span role="status" className="sr-only">
            Loading the punch evidence…
          </span>
        </div>
      )}

      {evidence && (
        <div className="space-y-6">
          {/*
           * The enrolled face, first and small. It is the reference the photos below
           * were judged against, so it belongs at the top of the comparison rather
           * than on another screen the owner has to go and find.
           */}
          <div className="flex items-center gap-3 rounded-ctl border border-line bg-raised p-3">
            <Avatar
              src={evidence.profilePhotoUrl}
              name={evidence.employeeName}
              size="md"
            />
            <div className="min-w-0">
              <p className="text-label uppercase tracking-[0.04em] text-ink3">
                Photo on file
              </p>
              <p className="text-body text-ink2">
                {evidence.profilePhotoUrl
                  ? "What every punch below was matched against."
                  : "No photo is on this profile."}
              </p>
            </div>
          </div>

          {evidence.punches.length === 0 ? (
            <p className="rounded-card border border-line/60 bg-surface p-6 text-center text-body text-ink2">
              No punches were recorded on this day. The record was created another way —
              approved leave, or a correction.
            </p>
          ) : (
            evidence.punches.map((punch) => (
              <PunchPanel
                key={punch.id}
                punch={punch}
                employeeName={evidence.employeeName}
                timezone={evidence.timezone}
              />
            ))
          )}
        </div>
      )}
    </Drawer>
  );
}

function PunchPanel({
  punch,
  employeeName,
  timezone,
}: {
  punch: PunchEvidence;
  employeeName: string;
  timezone: string;
}) {
  const verification = verificationOf(punch);
  const isCheckIn = punch.direction === "in";

  return (
    <section className="overflow-hidden rounded-ctl border border-line/60">
      <header
        className={`flex items-center justify-between gap-3 px-3 py-2 ${
          isCheckIn ? "bg-brand-wash" : "bg-absent-soft/12"
        }`}
      >
        <h3 className="font-display text-body font-semibold uppercase tracking-wide text-brand-ink">
          {isCheckIn ? "Check in" : "Check out"}
        </h3>
        <span className="tnum font-mono text-label text-ink2">
          {clockOf(punch.at, timezone)}
        </span>
      </header>

      <div className="aspect-[4/3] w-full overflow-hidden border-b border-line bg-raised">
        {punch.photoUrl ? (
          // A plain <img>, not next/image: this is a signed, short-lived object URL
          // from our own storage, and the optimiser would proxy and cache a photo the
          // retention job is supposed to be able to delete.
          <img
            src={punch.photoUrl}
            alt={`Photo taken as ${employeeName} checked ${punch.direction}`}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            <span aria-hidden="true" className="text-2xl text-ink3">
              ⌧
            </span>
            <p className="text-body text-ink2">
              {punch.photoExpired
                ? "Photo deleted on schedule"
                : "No photo was captured"}
            </p>
            <p className="text-label text-ink3">
              {punch.photoExpired
                ? "Punch photos are removed automatically once the retention period ends. The punch itself, and everything below, is permanent."
                : "The punch was recorded without one."}
            </p>
          </div>
        )}
      </div>

      <div className="p-3">
        <dl className="space-y-2">
          <Field
            label="Distance from office"
            value={
              punch.distanceMetres === null
                ? "—"
                : `${Math.round(punch.distanceMetres)} m`
            }
          />
          <Field
            label="GPS accuracy"
            value={
              punch.accuracyMetres === null
                ? "—"
                : `± ${Math.round(punch.accuracyMetres)} m`
            }
          />
          <Field
            label="Face match"
            value={
              punch.faceSimilarity === null
                ? "—"
                : `${(punch.faceSimilarity * 100).toFixed(0)}%`
            }
          />
        </dl>

        <div className="mt-3 flex flex-wrap gap-2">
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-label font-medium ${
              punch.flagged
                ? "bg-warn-soft/18 text-warn"
                : "bg-present-soft/18 text-present"
            }`}
          >
            <span aria-hidden="true">{punch.flagged ? "!" : "✓"}</span>
            {/* 0046: a trusted office access point vouched for the place, so the
                distance above is the phone's GPS guess, not what decided it. */}
            {punch.source === "wifi"
              ? "On office Wi-Fi"
              : punch.flagged
                ? "Outside the geofence"
                : "Inside the geofence"}
          </span>

          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-label font-medium ${
              TONE[verification.tone]
            }`}
          >
            <span aria-hidden="true">
              {verification.tone === "good" ? "✓" : "!"}
            </span>
            {verification.label}
          </span>
        </div>

        {/*
         * A flag is STATED, never used to auto-reject. A punch outside the fence on a
         * phone with a poor GPS is common enough that treating it as proof of anything
         * would punish the wrong people; the owner decides, with the numbers above.
         */}
        <p className="mt-2 text-label text-ink3">{verification.detail}</p>
      </div>
    </section>
  );
}

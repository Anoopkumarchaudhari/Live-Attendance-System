"use client";

import { useEffect } from "react";
import { PunchCard } from "../../../components/attendance/PunchCard";
import {
  AttendanceTable,
  type AttendanceRow,
} from "../../../components/attendance/AttendanceTable";
import { Card, KpiTile } from "../../../components/ui/primitives";
import { authedFetch, formatTime, useApi } from "../../../lib/useApi";
import { useFaceGate } from "../../../components/attendance/useFaceGate";

/**
 * §8.6 / DESIGN_PROMPT §6.2 — live attendance.
 *
 * The owner is an employee too, so the punch card is here rather than only in the
 * employee console — and it is the same PunchCard, which means the one-button rule and
 * both double-tap guards apply to the owner exactly as they do to everyone else.
 *
 * The roster refreshes every 30 seconds. Every number in it is `.tnum`: with
 * proportional digits the columns visibly jitter on each refresh, which reads as the
 * page reloading under the reader's hands (§9: zero layout shift on the refresh).
 */

interface Row extends AttendanceRow {
  userId: string;
  liveStatus: string;
}

interface Payload {
  today: string;
  timezone: string;
  rows: Row[];
}

type DayStatusish = Parameters<typeof PunchCard>[0]["dayStatus"];

function asDayStatus(v: string | undefined): DayStatusish {
  return v &&
    ["present", "half_day", "absent", "leave", "weekend", "holiday"].includes(v)
    ? (v as NonNullable<DayStatusish>)
    : null;
}

type LiveStatus = "not_started" | "live" | "checked_out" | "leave";

function asLiveStatus(v: string | undefined): LiveStatus | null {
  return v === "not_started" ||
    v === "live" ||
    v === "checked_out" ||
    v === "leave"
    ? v
    : null;
}

export default function LivePage() {
  const { data, error, reload } = useApi<Payload>("/owner/attendance");
  /**
   * The owner's own id, so their punch card shows THEIR day out of a roster that
   * contains everyone's. Without it the card would reset to "Not started" on every
   * refresh and offer CHECK IN to someone who checked in at nine.
   */
  const me = useApi<{ user: { id: string } }>("/auth/me");

  /**
   * The owner punches with the same card their staff use, so they pass the same face
   * gate — a rule an owner exempts themselves from is one nobody else will trust.
   */
  const rules = useApi<{ requireFacePunch?: boolean }>("/owner/rules");
  const face = useFaceGate({
    required: rules.data?.requireFacePunch === true,
    profileHref: "/owner/profile",
  });

  // §8.6: the live table refreshes every 30 seconds.
  useEffect(() => {
    const timer = setInterval(reload, 30_000);
    return () => clearInterval(timer);
  }, [reload]);

  async function punch(direction: "in" | "out") {
    if (!("geolocation" in navigator)) {
      throw new Error(
        "This device cannot report its location, so attendance cannot be recorded here.",
      );
    }

    const position = await new Promise<GeolocationPosition>((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        // The geofence is metres wide, so a coarse fix is worse than useless.
        enableHighAccuracy: true,
        timeout: 15_000,
      }),
    );

    await face.guard(direction, async ({ face: verdict, photo }) => {
      let photoKey: string | null = null;
      if (photo) {
        try {
          const issued = await authedFetch<{ url: string; photoKey: string }>(
            "/attendance/upload-url",
            { method: "POST", body: { contentLength: photo.size } },
          );
          await fetch(issued.url, {
            method: "PUT",
            body: photo,
            headers: { "Content-Type": "image/jpeg" },
          });
          photoKey = issued.photoKey;
        } catch (err) {
          /*
           * The attendance is the record; the photo is corroboration, so a punch is
           * never failed for want of one.
           *
           * BUT IT IS LOGGED. This catch was silent, and it hid a validation error
           * that rejected EVERY upload for the life of the feature — punch photos
           * were never stored and nothing anywhere said so. Swallowing the failure
           * for the user is right; swallowing it for the developer is how a feature
           * stays broken without anyone finding out.
           */
          console.warn("punch photo upload failed; recording without it", err);
          photoKey = null;
        }
      }

      const result = await authedFetch<{
        identified: { name: string; similarity: number } | null;
      }>(`/attendance/check-${direction}`, {
        method: "POST",
        body: {
          photoKey,
          coords: {
            lat: position.coords.latitude,
            lng: position.coords.longitude,
            accuracy: position.coords.accuracy,
          },
          clientEventId: crypto.randomUUID(),
          punchedAt: new Date().toISOString(),
          ...(verdict
            ? {
                face: {
                  // The SERVER identifies from this. The device never names anybody.
                  descriptor: verdict.descriptor,
                  similarity: verdict.similarity,
                  liveness: verdict.liveness,
                  antispoof: verdict.antispoof,
                },
              }
            : {}),
        },
      });

      // Handed back so the result overlay can name whoever the SERVER identified,
      // rather than assuming it was the person whose device this is.
      return { identified: result.identified };
    });

    reload();
  }

  const todayRows = (data?.rows ?? []).filter(
    (row) => row.workDate === data?.today,
  );
  const count = (predicate: (row: Row) => boolean) =>
    todayRows.filter(predicate).length;

  const mine = me.data
    ? todayRows.find((row) => row.userId === me.data?.user.id)
    : undefined;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl font-bold uppercase leading-none tracking-tight text-ink">
          Live
        </h1>
        <p className="mt-1 text-body text-ink2">Your shift, right now.</p>
      </div>

      {error && (
        <p role="alert" className="text-body text-leave">
          {error}
        </p>
      )}

      {/* Shown for the moment before the redirect, so the page change is explained
          rather than just happening. */}
      {face.blocked && (
        <p
          role="status"
          className="border-l-4 border-brand bg-brand-wash px-4 py-3 text-body text-brand-ink"
        >
          {face.blocked}
        </p>
      )}

      <PunchCard
        dayStatus={asDayStatus(mine?.dayStatus)}
        liveStatus={asLiveStatus(mine?.liveStatus)}
        firstIn={mine?.firstIn ? new Date(mine.firstIn) : null}
        lastOut={mine?.lastOut ? new Date(mine.lastOut) : null}
        workedMinutes={mine?.workedMinutes ?? 0}
        onPunch={punch}
      />

      {face.overlay}

      {/* Spaced cards on a phone, one joined sheet from lg up — the tiles carry their
          own border below lg, so a hairline grid there would double every edge. */}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:gap-px lg:border lg:border-line lg:bg-line/60">
        {(
          [
            [
              "Present",
              count(
                (r) => r.dayStatus === "present" || r.dayStatus === "half_day",
              ),
            ],
            ["Half day", count((r) => r.dayStatus === "half_day")],
            ["Leave", count((r) => r.dayStatus === "leave")],
            ["Absent", count((r) => r.dayStatus === "absent")],
          ] as const
        ).map(([label, value]) => (
          <li key={label}>
            <KpiTile label={label} value={value} />
          </li>
        ))}
      </ul>

      <Card
        title="Today"
        actions={
          <span className="flex items-center gap-2 text-label text-ink3">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-pill bg-present-soft animate-[pulse-dot_1.6s_ease-in-out_infinite] motion-reduce:animate-none"
            />
            refreshes every 30s
          </span>
        }
      >
        <AttendanceTable
          rows={todayRows}
          formatTime={(iso) => formatTime(iso, data?.timezone ?? "UTC")}
          emptyMessage="Nobody has punched in yet today."
        />
      </Card>
    </div>
  );
}

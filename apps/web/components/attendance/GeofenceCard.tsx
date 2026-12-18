"use client";

/**
 * DESIGN_PROMPT.md §6.2 — the geofence card.
 *
 * A schematic, not a map: office at the centre, radius circle at 12% fill, the
 * employee's last known position plotted against it.
 *
 * It is deliberately NOT a map tile. The question this answers is "am I close enough
 * to punch, and by how much am I out" — a street map answers a different question,
 * costs a network request the offline path cannot make, and is unreadable at the size
 * this occupies. The distance in metres is the answer; the circle is the picture of it.
 */
export function GeofenceCard({
  radiusMetres,
  distanceMetres,
  accuracyMetres,
  officeName,
  strict = true,
  unavailable = null,
}: {
  radiusMetres: number;
  /** Null while the fix is still being acquired. */
  distanceMetres: number | null;
  accuracyMetres: number | null;
  officeName: string;
  /**
   * Whether a punch outside the area is REFUSED (strict) or recorded and flagged. The
   * card used to say "too far to punch" either way, while the Rules screen told the
   * same person their punch would be recorded and flagged — two answers to one question.
   */
  strict?: boolean | undefined;
  /**
   * Why there is no fix, when there is none — a blocked permission, usually. Without
   * it the card says "Locating…" for as long as the page is open, which is a search
   * that can never end presented as one that is about to.
   */
  unavailable?: string | null | undefined;
}) {
  const inside = distanceMetres !== null && distanceMetres <= radiusMetres;

  // The plot is clamped so a person 4 km away still renders inside the box, at the
  // edge, rather than being drawn off-screen and looking like no reading at all.
  const ratio =
    distanceMetres === null ? 0 : Math.min(distanceMetres / radiusMetres, 1.6);
  const RADIUS_PX = 56;
  const offset = ratio * RADIUS_PX;

  return (
    <section className="rounded-card border border-line/60 bg-surface p-5">
      <header className="mb-4">
        <h2 className="text-h2 text-brand-ink">Where you are</h2>
        <p className="mt-0.5 text-label text-ink3">{officeName}</p>
      </header>

      <div className="flex items-center gap-5">
        <div
          className="relative h-40 w-40 shrink-0"
          role="img"
          aria-label={
            distanceMetres === null
              ? (unavailable ?? "Waiting for a location fix.")
              : `${Math.round(distanceMetres)} metres from the office. The allowed radius is ${radiusMetres} metres.`
          }
        >
          {/* The allowed radius. 12% fill so the marker inside it stays readable. */}
          <span
            aria-hidden="true"
            className={`absolute left-1/2 top-1/2 h-28 w-28 -translate-x-1/2 -translate-y-1/2 rounded-pill border-2 ${
              inside
                ? "border-present bg-present-soft/12"
                : "border-line bg-weekoff/12"
            }`}
          />
          {/* The office. */}
          <span
            aria-hidden="true"
            className="absolute left-1/2 top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-pill bg-brand"
          />

          {distanceMetres !== null && (
            <>
              {/* Accuracy halo, scaled the same way as the distance. Drawn under the
                  marker so a ±80 m reading visibly swallows a 40 m radius. */}
              {accuracyMetres !== null && (
                <span
                  aria-hidden="true"
                  className="absolute left-1/2 top-1/2 rounded-pill bg-brand/12"
                  style={{
                    width: `${Math.min((accuracyMetres / radiusMetres) * RADIUS_PX * 2, 160)}px`,
                    height: `${Math.min((accuracyMetres / radiusMetres) * RADIUS_PX * 2, 160)}px`,
                    transform: `translate(calc(-50% + ${offset}px), -50%)`,
                  }}
                />
              )}
              <span
                aria-hidden="true"
                className={`absolute left-1/2 top-1/2 h-3 w-3 rounded-pill ring-2 ring-surface ${
                  inside ? "bg-present" : "bg-warn"
                }`}
                style={{
                  transform: `translate(calc(-50% + ${offset}px), -50%)`,
                }}
              />
            </>
          )}
        </div>

        <div className="min-w-0">
          {distanceMetres === null ? (
            unavailable ? (
              <>
                <p className="text-h1 text-ink2">No location</p>
                <p className="mt-1 text-label text-warn">{unavailable}</p>
              </>
            ) : (
              <>
                <p className="text-h1 text-ink2">Locating…</p>
                <p className="mt-1 text-label text-ink3">
                  Waiting for a GPS fix. This can take a few seconds indoors.
                </p>
              </>
            )
          ) : (
            <>
              <p
                className={`tnum text-display ${inside ? "text-present" : "text-warn"}`}
              >
                {Math.round(distanceMetres)} m
              </p>
              <p className="mt-1 text-body text-ink2">
                {inside
                  ? "Inside the allowed area."
                  : strict
                    ? `${Math.round(distanceMetres - radiusMetres)} m too far to punch.`
                    : `${Math.round(distanceMetres - radiusMetres)} m outside the area — a punch is recorded, and flagged for your employer.`}
              </p>
              <p className="mt-1 text-label text-ink3">
                Allowed radius <span className="tnum">{radiusMetres} m</span>
                {accuracyMetres !== null && (
                  <>
                    {" · "}accuracy{" "}
                    <span className="tnum">
                      ± {Math.round(accuracyMetres)} m
                    </span>
                  </>
                )}
              </p>
            </>
          )}
        </div>
      </div>

      {/*
       * A reading whose error bar is larger than the radius cannot decide the question
       * either way. Saying so beats letting someone conclude the app is lying about
       * where they are standing.
       */}
      {accuracyMetres !== null && accuracyMetres > radiusMetres && (
        <p className="mt-4 bg-warn-soft/18 px-3 py-2 text-label text-warn">
          Your phone is only accurate to ± {Math.round(accuracyMetres)} m right
          now, which is wider than the {radiusMetres} m radius — step outside or
          near a window for a better fix.
        </p>
      )}
    </section>
  );
}

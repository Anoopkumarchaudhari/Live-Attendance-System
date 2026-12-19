/**
 * One whole, split into parts, with the number that matters in the middle.
 *
 * Used for "who is in" on the owner's dashboard and for a person's own month. A ring is
 * right for these and for little else: a few parts of ONE total, read as "how much of it
 * is green". Every part is also in the key beside it with its count, so nothing is said
 * by colour alone and a thin slice can still be read.
 *
 * Drawn by hand rather than by the chart library: it is two attributes on a circle, and
 * the library is a hundred kilobytes this screen loads only for the charts further down.
 */

export interface RingPart {
  key: string;
  label: string;
  value: number;
  /** A chart token, as a CSS variable: `var(--chart-present)`. */
  color: string;
}

const R = 42;
const AROUND = 2 * Math.PI * R;
/** The gap between slices, in the same units: the surface showing through. */
const GAP = 2.5;

export function Ring({
  parts,
  center,
  caption,
  label,
}: {
  parts: readonly RingPart[];
  center: string;
  caption: string;
  /** The whole figure as a sentence, for a screen reader. */
  label: string;
}) {
  const drawn = parts.filter((part) => part.value > 0);
  const total = drawn.reduce((sum, part) => sum + part.value, 0);
  let start = 0;

  return (
    <div className="relative mx-auto h-40 w-40 shrink-0">
      <svg viewBox="0 0 100 100" role="img" aria-label={label} className="h-full w-full -rotate-90">
        <circle cx="50" cy="50" r={R} fill="none" strokeWidth="11" className="stroke-line/40" />
        {drawn.map((part) => {
          const length = (part.value / total) * AROUND;
          // A lone slice closes the ring; a sliver keeps at least a visible mark.
          const gap = drawn.length > 1 ? Math.min(GAP, length / 2) : 0;
          const offset = start;
          start += length;
          return (
            <circle
              key={part.key}
              cx="50"
              cy="50"
              r={R}
              fill="none"
              strokeWidth="11"
              style={{ stroke: part.color }}
              strokeDasharray={`${length - gap} ${AROUND - length + gap}`}
              strokeDashoffset={-offset}
            >
              <title>{`${part.label}: ${part.value}`}</title>
            </circle>
          );
        })}
      </svg>
      <div
        aria-hidden="true"
        className="absolute inset-0 flex flex-col items-center justify-center text-center"
      >
        <span className="tnum text-display text-ink">{center}</span>
        <span className="tnum max-w-[96px] text-label text-ink3">{caption}</span>
      </div>
    </div>
  );
}

/** The key: swatch, name, count. The ring's table, in effect. */
export function RingKey({ parts }: { parts: readonly RingPart[] }) {
  return (
    <ul className="w-full space-y-1.5">
      {parts.map((part) => (
        <li key={part.key} className="flex items-center gap-2 text-label text-ink2">
          <span
            aria-hidden="true"
            className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
            style={{ background: part.color }}
          />
          <span className="min-w-0 flex-1 truncate">{part.label}</span>
          <span className="tnum font-semibold text-ink">{part.value.toLocaleString("en-IN")}</span>
        </li>
      ))}
    </ul>
  );
}

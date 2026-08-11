"use client";

/**
 * Somebody's profile photo, or their initials.
 *
 * IT IS NOT DECORATION. Since 0011 this image is the face every punch is matched
 * against, so a roster row showing the wrong picture is showing the thing that decides
 * whether that person can record attendance. That is why the fallback is initials
 * rather than a generic silhouette: a person-shaped placeholder on every row reads as
 * "photos are loading", where two letters read as "there is no photo here", which is
 * the fact an owner needs.
 *
 * A plain <img>, never next/image. The source is a short-lived signed link into private
 * storage; the optimiser would need a permanently reachable public host to fetch and
 * cache from, and caching is precisely what a retention job must be able to defeat. The
 * stored image is already 400px, so there is nothing left to optimise anyway.
 */

const SIZES = {
  sm: "h-9 w-9 text-label",
  md: "h-12 w-12 text-body",
  lg: "h-20 w-20 text-h1",
} as const;

export function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export function Avatar({
  src,
  name,
  size = "sm",
}: {
  src: string | null;
  name: string;
  size?: keyof typeof SIZES;
}) {
  const initials = initialsOf(name);

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-pill border border-line bg-raised ${SIZES[size]}`}
    >
      {src ? (
        // Empty alt, and deliberately so: every one of these sits beside the person's
        // name in the same row. Repeating it here would have a screen reader announce
        // each employee twice.
        <img src={src} alt="" className="h-full w-full object-cover" />
      ) : (
        <span
          aria-hidden="true"
          className="font-display font-bold uppercase leading-none text-ink3"
        >
          {initials || "—"}
        </span>
      )}
    </span>
  );
}

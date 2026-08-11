/**
 * The geometry of one row in the sidebar rail.
 *
 * WHY THIS IS A CONSTANT AND NOT FOUR COPIES OF A CLASS STRING. The rail foot used to
 * hold three controls built three different ways — a padded chip, a `w-full` ghost
 * button, and an auto-width filled pill — inside a `flex-wrap` row. The `w-full` one
 * forced a wrap, so what was written as a row rendered as a ragged stack: three
 * different heights, three different left edges, nothing lining up with the nav list
 * directly above it or with each other.
 *
 * They are all rows in the same list now. Sharing the recipe is what keeps them that way
 * — the icons form one column, the labels form another, and both columns continue the
 * nav items above without a seam. Change the padding here and every row moves together.
 *
 * `min-h-[44px]` is the tap target, not a look: this rail is on tablets on a shop floor.
 */
export const RAIL_ROW =
  'mx-2 flex min-h-[44px] items-center gap-3 rounded-ctl px-3 text-body transition-colors duration-micro';

/**
 * The slot the icon sits in — the same box whether it holds a 20px drawn glyph or the
 * sync dot, so a 6px circle and a full icon still land on the same centre line.
 */
export const RAIL_ICON = 'flex h-5 w-5 shrink-0 items-center justify-center';

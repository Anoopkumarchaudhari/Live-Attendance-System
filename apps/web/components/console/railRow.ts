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
 * One pressable row in a SHEET — the Settings drawer and the phone's More menu.
 *
 * A constant for the reason RAIL_ROW is one: the same row is written in four places
 * (two destination lists, and the password row that sits under each), and they have to
 * scan as one list whichever sheet they are opened from.
 *
 * THE HOVER IS THE REASON IT WAS PULLED OUT. These rows had none — a pointer moved down
 * the sheet and nothing answered until it was pressed, which on a list of five
 * near-identical lines leaves no way to tell which one the click is about to land on.
 *
 * `-mx-2 px-3` rather than the `px-1` it replaces: the icon stays exactly where it was
 * (−8 + 12 = 4px in), and the highlight gets 8px of breathing room either side instead
 * of ending flush against the glyph. The sheet's own 20px padding absorbs the overhang.
 *
 * `group`, so the icon and the chevron inside can answer the same hover — see
 * SHEET_ROW_ICON.
 */
export const SHEET_ROW =
  'group -mx-2 flex min-h-[52px] items-center gap-3 rounded-ctl px-3 text-body transition-colors duration-micro hover:bg-raised focus-visible:bg-raised';

/** The glyph in a sheet row. Dim at rest, the row's own ink once the row is under the pointer. */
export const SHEET_ROW_ICON =
  'h-5 w-5 shrink-0 transition-colors duration-micro group-hover:text-brand-ink';

/**
 * The slot the icon sits in — the same box whether it holds a 20px drawn glyph or the
 * sync dot, so a 6px circle and a full icon still land on the same centre line.
 */
export const RAIL_ICON = 'flex h-5 w-5 shrink-0 items-center justify-center';

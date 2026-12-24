/**
 * THE GOLDEN LOOK: a light gold header and tab bar, a cream page, ivory cards,
 * and gold saved for the actions that matter (Check out, the Live disc, the main button).
 * Every text colour here was checked at 4.5:1 or better against the surface it sits on
 * (the canvas, a card, or its own fill); the figures are beside the ones that were tight.
 * Text on a gold or `brand` fill is `onBrand` (dark), never white: white on gold is 2.2:1.
 */
export const colors = {
  /*
   * CREAM, NEVER WHITE: every surface is a shade of one cream, darkest at the page.
   * Each text colour below was checked at 4.5:1 on all three (cream_check, 1.0.4).
   */
  /** The page under the cards (cream 300). */
  canvas: '#F8EFD9',
  /** A card (cream 200). */
  surface: '#FDF6E6',
  /** The lightest thing on the page: a field (cream 100). */
  raised: '#FFF9EC',
  /** A control's edge (a field, a month button): 3:1 or more on every cream, as a control needs. */
  line: '#9E8750',
  /** A card's own edge. */
  cardLine: '#EADCB2',
  hairline: '#EFE3C2',
  ink: '#22190A',
  /** 7.9:1 on the canvas. */
  ink2: '#5C4A22',
  /** Small grey lines: 6.5:1 on the canvas. */
  ink3: '#6A5628',
  /** Gold: the main action's fill, the Live disc, progress. Text on it is `onBrand`. */
  brand: '#D4A72C',
  onBrand: '#1F1708',
  /** Gold-coloured TEXT: card titles, links (5.8:1 on the canvas). */
  brandInk: '#7D5B0C',
  brandWash: '#F3E6BF',
  /** The Check in tile (bronze, white text) and the Check out tile (gold, dark text). */
  checkin: '#1F1708',
  checkout: '#D4A72C',
  /** A punch tile that can't be pressed now: plainly not a button. */
  inert: '#F3EAD2',
  /** The leave button's and sign-out's red. */
  danger: '#A8241C',
  present: '#2F6B2F',
  presentSoft: '#4A8A3A',
  absent: '#A8241C',
  absentSoft: '#C4453A',
  warn: '#6B4E08',
  warnSoft: '#C9A227',
  half: '#8F4106',
  halfSoft: '#D9893F',
  /** Leave has its own hue (blue), so it can't be mistaken for Absent. */
  leave: '#1F5F8B',
  leaveSoft: '#4A8BB8',
  holiday: '#6A4C9C',
  weekoff: '#A89668',
  /** Text on a dark fill (the bronze tile, a status letter, a badge): cream, 4.5:1 or more on each. */
  onFill: '#FFF6E0',
  /** Dark bronze with its gold: the opening screen and the small icon tiles. */
  nav: '#1F1708',
  navActive: '#F1C94F',
  /** The header and the tab bar (light gold), and the darker wave across the header. */
  bar: '#FAE2B0',
  barWave: '#EDCF93',
  barLine: '#E0C48A',
  /** Words on the bar and the current tab; `barIdle` is the other tabs and small lines. */
  barInk: '#3B2408',
  barIdle: '#6A4A14',
  /** The bell's circle, and the raised Live disc with its edge. */
  barButton: '#FBE8C4',
  barDisc: '#FEE097',
  barDiscEdge: '#C79E4C',
  badge: '#C0392B',
} as const;

/** A colour at an opacity, for the website's `bg-present-soft/25` style washes. */
export function alpha(hex: string, amount: number): string {
  const a = Math.round(Math.max(0, Math.min(1, amount)) * 255)
    .toString(16)
    .padStart(2, '0');
  return `${hex}${a}`;
}

/**
 * Inter, built into the app by expo-font (app.config.ts). Android chooses a custom font
 * by its file name and ignores fontWeight, so each weight is its own family. The display
 * names stay so screens keep their meaning: a display heading is Inter at a heavier weight.
 */
export const fonts = {
  body: 'Inter_400Regular',
  bodyMedium: 'Inter_500Medium',
  bodySemi: 'Inter_600SemiBold',
  bodyBold: 'Inter_700Bold',
  display: 'Inter_600SemiBold',
  displaySemi: 'Inter_600SemiBold',
  displayBold: 'Inter_700Bold',
  /** Small labels ("WORKING DAYS"): Inter medium, upper case and tracked, not monospace. */
  mono: 'Inter_500Medium',
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { sm: 8, md: 12, lg: 16, pill: 999 } as const;

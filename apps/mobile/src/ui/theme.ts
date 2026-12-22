/**
 * The website's light palette and type (apps/web/app/globals.css, apps/web/app/layout.tsx),
 * so a person moving between the website and the app sees the same colours, the same
 * faces and the same meaning. The contrast ratios in globals.css were measured for text,
 * so the text colours here are only the ones it marks as text-safe.
 */
export const colors = {
  /** The page under the cards, below the navy header (the website's `ground`). */
  canvas: '#F2F2F3',
  /** A card. */
  surface: '#ECEFF2',
  /** The lightest thing on the page: an inert punch tile, a field. */
  raised: '#FFFFFF',
  line: '#AEB8C1',
  /** A card's own edge, lighter than `line` (the website's line at 60%). */
  cardLine: '#C6CED5',
  hairline: '#D6D7D8',
  ink: '#16191C',
  ink2: '#40484D',
  ink3: '#626B70',
  brand: '#3D6FA5',
  /** Brand-coloured TEXT: card titles, links. */
  brandInk: '#2F5C8A',
  brandWash: '#D7E2EF',
  checkin: '#24406E',
  checkout: '#6E2F2C',
  /** The leave button's red (the website's fill-danger). */
  danger: '#B2544F',
  present: '#35765B',
  presentSoft: '#459A76',
  absent: '#A83226',
  absentSoft: '#C4453A',
  warn: '#7E672D',
  warnSoft: '#C0A050',
  half: '#765D1E',
  halfSoft: '#D9C487',
  leave: '#8F3F3B',
  leaveSoft: '#B2544F',
  holiday: '#6F62A0',
  weekoff: '#98A3AA',
  onFill: '#FFFFFF',
  /** The header and the tab bar. */
  nav: '#050E25',
  navMuted: '#9AA3C0',
  navIdle: '#8A92B8',
  /** The raised Live disc in the tab bar. */
  accent: '#5980A6',
  accentDeep: '#4A6C8E',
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
 * The faces, built into the app by expo-font (app.config.ts). Android chooses a custom
 * font by its file name and ignores fontWeight, so each weight is its own family.
 */
export const fonts = {
  body: 'Barlow_400Regular',
  bodyMedium: 'Barlow_500Medium',
  bodySemi: 'Barlow_600SemiBold',
  bodyBold: 'Barlow_700Bold',
  display: 'BarlowCondensed_400Regular',
  displaySemi: 'BarlowCondensed_600SemiBold',
  displayBold: 'BarlowCondensed_700Bold',
  /** The website's small uppercase labels ("WORKING DAYS") are set in a mono face. */
  mono: 'monospace',
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { sm: 8, md: 12, lg: 16, pill: 999 } as const;

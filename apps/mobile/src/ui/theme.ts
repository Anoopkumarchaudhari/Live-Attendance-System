/**
 * The website's light palette (apps/web/app/globals.css), so a person moving between
 * the website and the app sees the same colours for the same meaning. The contrast
 * ratios in that file were measured for text, so the text colours here are only the
 * ones it marks as text-safe.
 */
export const colors = {
  canvas: '#ECEFF2',
  surface: '#FFFFFF',
  line: '#AEB8C1',
  ink: '#16191C',
  ink2: '#40484D',
  ink3: '#626B70',
  brand: '#3D6FA5',
  checkin: '#24406E',
  checkout: '#6E2F2C',
  present: '#35765B',
  absent: '#A83226',
  warn: '#7E672D',
  half: '#765D1E',
  leave: '#8F3F3B',
  onFill: '#FFFFFF',
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { sm: 8, md: 12, lg: 16 } as const;

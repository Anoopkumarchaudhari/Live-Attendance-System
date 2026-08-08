import { describe, expect, it } from 'vitest';
import { DAY_STATUS_LETTER } from '@liveattendance/config/tailwind';
import { STATUS_INK } from '../components/console/AttendanceDocument';

/**
 * The printed sheet's status palette.
 *
 * These colours are hard-coded hex rather than design tokens — the tokens flip with the
 * viewer's theme and this document is always on white — which means nothing recomputes
 * them and nothing catches a bad one. The two claims worth pinning are that every status
 * has an entry, and that the text is actually readable on the tint behind it.
 */

/** WCAG relative luminance. */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];

  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
}

const STATUSES = Object.keys(STATUS_INK);

describe('the printed status palette', () => {
  it('covers every status the app can derive', () => {
    // DAY_STATUS_LETTER is the design system's own list. A status missing here renders
    // through the unknown fallback — a '?' badge on a real, ordinary day.
    for (const status of Object.keys(DAY_STATUS_LETTER)) {
      expect(STATUS_INK[status], `no print colour for '${status}'`).toBeDefined();
    }
  });

  it('uses the same letter as the screen, so the two agree', () => {
    /*
     * §4: a letter alongside every colour. If the sheet said 'W' where the chip on
     * screen said something else, the one channel that survives a mono printer would be
     * the one that disagrees with the app.
     */
    const letters = DAY_STATUS_LETTER as Record<string, string>;
    for (const status of STATUSES) {
      expect(STATUS_INK[status]?.letter).toBe(letters[status]);
    }
  });

  it('clears 4.5:1 against its own tint', () => {
    // The comment in the document claims the two mid-tone statuses were darkened to
    // reach this. Checked rather than trusted.
    for (const status of STATUSES) {
      const tone = STATUS_INK[status];
      if (!tone) continue;
      const ratio = contrast(tone.ink, tone.wash);
      expect(ratio, `${status}: ${tone.ink} on ${tone.wash} is ${ratio.toFixed(2)}:1`)
        .toBeGreaterThanOrEqual(4.5);
    }
  });

  it('clears 4.5:1 against plain white, for a printer that drops backgrounds', () => {
    /*
     * The failure this catches: browsers can be told not to print background graphics,
     * and then the tint is gone and the text sits on paper. A colour that only worked
     * against its own wash would become unreadable on exactly the copy somebody filed.
     */
    for (const status of STATUSES) {
      const tone = STATUS_INK[status];
      if (!tone) continue;
      const ratio = contrast(tone.ink, '#FFFFFF');
      expect(ratio, `${status}: ${tone.ink} on white is ${ratio.toFixed(2)}:1`)
        .toBeGreaterThanOrEqual(4.5);
    }
  });

  it('gives every status a visible border, which is the no-backgrounds fallback', () => {
    for (const status of STATUSES) {
      const tone = STATUS_INK[status];
      if (!tone) continue;
      expect(tone.edge).toMatch(/^#[0-9A-Fa-f]{6}$/);
      // A border the same colour as the paper is not a border.
      expect(contrast(tone.edge, '#FFFFFF')).toBeGreaterThan(1.4);
    }
  });
});

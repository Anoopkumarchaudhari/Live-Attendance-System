import { describe, expect, it } from 'vitest';
import {
  downloadSigning,
  SIGNED_DOWNLOAD_TTL_SECONDS,
  SIGNED_DOWNLOAD_WINDOW_SECONDS,
} from '../src/services/storage.service.js';

describe('downloadSigning', () => {
  const windowMs = SIGNED_DOWNLOAD_WINDOW_SECONDS * 1000;
  const start = Date.UTC(2026, 11, 23, 10, 0, 0);

  it('gives the same signing date throughout one window, so URLs repeat and cache', () => {
    const a = downloadSigning(start);
    const b = downloadSigning(start + windowMs - 1);
    expect(b.signingDate.getTime()).toBe(a.signingDate.getTime());
    expect(downloadSigning(start + windowMs).signingDate.getTime()).toBe(start + windowMs);
  });

  it('always leaves at least the TTL of validity after the moment it is issued', () => {
    for (const offset of [0, 1, windowMs / 2, windowMs - 1]) {
      const now = start + offset;
      const { signingDate, expiresIn } = downloadSigning(now);
      const expiresAt = signingDate.getTime() + expiresIn * 1000;
      expect(expiresAt - now).toBeGreaterThanOrEqual(SIGNED_DOWNLOAD_TTL_SECONDS * 1000);
    }
  });
});

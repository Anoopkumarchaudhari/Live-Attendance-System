import { describe, expect, it } from 'vitest';
import { androidAppSteps, formatApkSize, isAndroidWebView, latestDownload } from '../lib/androidApp';

const release = {
  id: 'r1',
  platform: 'android',
  versionCode: 3,
  versionName: '1.0.2',
  url: 'https://vision303.duckdns.org/app/vision-1.0.2.apk',
  sha256: 'a'.repeat(64),
  md5: 'b'.repeat(32),
  sizeBytes: 25_480_000,
  notes: '',
  publishedAt: '2026-12-22T10:00:00.000Z',
};

describe('latestDownload', () => {
  it('reads the published build', () => {
    expect(latestDownload({ platform: 'android', latest: release, minimumVersionCode: 1 })).toEqual({
      url: release.url,
      versionName: '1.0.2',
      size: '24.3 MB',
    });
  });

  it('is null before the first release', () => {
    expect(latestDownload({ platform: 'android', latest: null, minimumVersionCode: 0 })).toBeNull();
  });

  it('never offers a plain-http download', () => {
    const http = { ...release, url: 'http://example.com/vision.apk' };
    expect(latestDownload({ platform: 'android', latest: http, minimumVersionCode: 0 })).toBeNull();
  });

  it('is null for anything that is not a version response', () => {
    expect(latestDownload(null)).toBeNull();
    expect(latestDownload({ error: 'nope' })).toBeNull();
    expect(latestDownload({ platform: 'ios', latest: release, minimumVersionCode: 0 })).toBeNull();
  });

  it('copes with no recorded size', () => {
    const noSize = { ...release, sizeBytes: null };
    expect(latestDownload({ platform: 'android', latest: noSize, minimumVersionCode: 0 })?.size).toBeNull();
  });
});

describe('formatApkSize', () => {
  it('rounds to a tenth of a megabyte', () => {
    expect(formatApkSize(1024 * 1024 * 31.26)).toBe('31.3 MB');
    expect(formatApkSize(0)).toBeNull();
    expect(formatApkSize(null)).toBeNull();
  });
});

describe('androidAppSteps', () => {
  const chrome =
    'Mozilla/5.0 (Linux; Android 14; 23021RAA2Y) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  const whatsapp =
    'Mozilla/5.0 (Linux; Android 14; 23021RAA2Y Build/UKQ1.230804.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36';

  it('names every warning before the person meets it', () => {
    const { steps, blocker } = androidAppSteps('Vision', chrome);
    expect(blocker).toBeUndefined();
    expect(steps.join(' ')).toMatch(/might be harmful/);
    expect(steps.join(' ')).toMatch(/Allow from this source/);
    expect(steps.join(' ')).toMatch(/Install anyway/);
  });

  it('sends a link opened inside WhatsApp to Chrome first', () => {
    expect(isAndroidWebView(whatsapp)).toBe(true);
    expect(isAndroidWebView(chrome)).toBe(false);
    expect(androidAppSteps('Vision', whatsapp).blocker).toMatch(/Open in Chrome/);
  });
});

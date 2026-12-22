import { AppVersionResponse } from '@liveattendance/shared';
import type { InstallSteps } from './pwa';

/**
 * The Vision app for Android (apps/mobile), as /install offers it.
 *
 * The .apk is not in a store: it is a file on our own server, published from the
 * developer console (App releases). This page shows the latest published build, and only
 * when there is one: before the first release, Android visitors see the website's own
 * install steps and nothing that would lead to a missing file.
 */

/** Public, cached for 60 s by the API (app.routes.ts). Same origin through Next's proxy. */
export const ANDROID_VERSION_PATH = '/api/app/version?platform=android';

export interface AndroidDownload {
  url: string;
  versionName: string;
  /** "24.3 MB", or null when the server did not record a size. */
  size: string | null;
}

/** The latest published build from the version response, or null for "none yet". */
export function latestDownload(json: unknown): AndroidDownload | null {
  const parsed = AppVersionResponse.safeParse(json);
  if (!parsed.success || parsed.data.platform !== 'android' || !parsed.data.latest) return null;
  const latest = parsed.data.latest;
  // A phone must never be sent to a plain-http download; the console refuses one, and so
  // does this page, in case an older row slipped through.
  if (!latest.url.startsWith('https://')) return null;
  return { url: latest.url, versionName: latest.versionName, size: formatApkSize(latest.sizeBytes) };
}

export function formatApkSize(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) return null;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Android's System WebView, which is what opens a link tapped inside WhatsApp, Facebook,
 * Instagram and the like. It marks itself with "; wv)". Many of them drop downloads
 * silently, so the steps say to open the page in Chrome first.
 */
export function isAndroidWebView(userAgent: string): boolean {
  return /Android/.test(userAgent) && /;\s*wv\)/.test(userAgent);
}

/**
 * The steps, in the words Android and Chrome actually show. Every warning a person will
 * meet is named before they meet it: an unexplained "This file might be harmful" is
 * where a rollout to non-technical staff stops.
 */
export function androidAppSteps(appName: string, userAgent = ''): InstallSteps {
  return {
    title: `Install the ${appName} app`,
    steps: [
      `Tap Download. Chrome may say the file "might be harmful": ${appName} is not from the Play Store, so Chrome says this about it. Tap Download anyway.`,
      'When it finishes, tap Open (or find it in Files → Downloads).',
      'If Android asks to allow apps from this source, tap Settings, turn on "Allow from this source", then go back.',
      `Tap Install. If Play Protect warns about an unknown app, tap More details → Install anyway.`,
      `Open ${appName} and sign in with the same email and password as on the website.`,
    ],
    ...(isAndroidWebView(userAgent)
      ? {
          blocker:
            'This page is open inside another app (WhatsApp, Facebook…), which may not download files. Tap ⋮ at the top and choose "Open in Chrome" first.',
        }
      : {}),
  };
}

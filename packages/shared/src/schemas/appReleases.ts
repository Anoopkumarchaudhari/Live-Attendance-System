import { z } from 'zod';

/**
 * THE VISION APP'S RELEASES — apps/mobile/DEVELOPMENT.md, phase 2 ("Update now").
 *
 * A release is a row the developer console writes. The app asks for the latest one,
 * and the API tells every app on every response which version is the oldest it still
 * accepts. Nobody edits a file on the server to ship a version.
 */

export const APP_PLATFORMS = ['android', 'ios'] as const;
export const AppPlatform = z.enum(APP_PLATFORMS);
export type AppPlatform = z.infer<typeof AppPlatform>;

/** Sent by the app on every request: which platform, and its build number. */
export const NATIVE_PLATFORM_HEADER = 'x-vision-platform';
export const NATIVE_APP_VERSION_HEADER = 'x-vision-app-version';
/**
 * Sent BY the API on every response to the app: the oldest build it still accepts for
 * that platform. An app older than this shows the "Please update" screen, so raising
 * the minimum reaches every phone at its next request rather than its next update check.
 */
export const MIN_VERSION_HEADER = 'x-vision-min-version';

/**
 * Android's `versionCode`, iOS's build number. Only ever goes up, which is what lets a
 * phone decide "newer" by comparing two integers.
 */
export const AppVersionCode = z.number().int().min(1).max(2_100_000_000);

export const AppRelease = z.object({
  id: z.string(),
  platform: AppPlatform,
  versionCode: AppVersionCode,
  /** What people read: "1.3.0". */
  versionName: z.string(),
  /** The .apk on Android; the App Store page on iOS. */
  url: z.string().url(),
  /**
   * The file's checksums, computed by the API when the release was published — never
   * typed by a person, because one wrong character would make every phone reject every
   * download. Null on iOS, where the App Store delivers the file.
   *
   * WHAT THEY PROVE: that the download arrived whole. Not who made it — that is the
   * signing key's job, and Android refuses to install an update signed with any key but
   * the one the installed app was signed with. The app checks the MD5, because that is
   * the hash Android's file APIs compute natively without reading the file into memory;
   * the SHA-256 is kept for a person comparing it by hand.
   */
  sha256: z.string().nullable(),
  md5: z.string().nullable(),
  sizeBytes: z.number().int().nullable(),
  /** "What's new", in plain words, shown on the update prompt. */
  notes: z.string(),
  publishedAt: z.string(),
  /** A pulled release: never offered again, kept so its number is never reused. */
  withdrawnAt: z.string().nullable(),
});
export type AppRelease = z.infer<typeof AppRelease>;

/** GET /app/version?platform=android — public, cached, asked at launch. */
export const AppVersionResponse = z.object({
  platform: AppPlatform,
  latest: AppRelease.omit({ withdrawnAt: true }).nullable(),
  /** 0 means no build is too old. */
  minimumVersionCode: z.number().int().min(0),
});
export type AppVersionResponse = z.infer<typeof AppVersionResponse>;

/** The developer console's publish form. The checksums and size are filled in server-side. */
export const PublishAppReleaseRequest = z.object({
  platform: AppPlatform,
  versionCode: AppVersionCode,
  versionName: z
    .string()
    .trim()
    .regex(/^\d+\.\d+\.\d+$/, 'Use three numbers, like 1.3.0.'),
  url: z.string().trim().url().max(2000),
  notes: z.string().trim().max(500).default(''),
});
export type PublishAppReleaseRequest = z.infer<typeof PublishAppReleaseRequest>;

export const SetMinimumVersionRequest = z.object({
  minimumVersionCode: z.number().int().min(0).max(2_100_000_000),
});

/** What the console's App releases page shows for one platform. */
export const AppPlatformSummary = z.object({
  platform: AppPlatform,
  minimumVersionCode: z.number().int(),
  releases: z.array(AppRelease),
  /**
   * Phones seen in the last 30 days, by build. Counted from `app_installs`, which holds
   * no company and no person — see migration 0045.
   */
  installs: z.array(z.object({ versionCode: z.number().int(), phones: z.number().int() })),
});
export type AppPlatformSummary = z.infer<typeof AppPlatformSummary>;

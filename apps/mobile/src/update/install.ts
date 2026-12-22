import * as FileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import { Linking, Platform } from 'react-native';
import type { AppVersionResponse } from '@liveattendance/shared';

type Release = NonNullable<AppVersionResponse['latest']>;

/** Android: FLAG_GRANT_READ_URI_PERMISSION, so the installer may read our file. */
const GRANT_READ = 1;
const APK_TYPE = 'application/vnd.android.package-archive';

export class InstallError extends Error {}

function apkPath(release: Release): string {
  const dir = FileSystem.cacheDirectory;
  if (!dir) throw new InstallError('This phone has no space set aside for downloads.');
  return `${dir}vision-${release.versionCode}.apk`;
}

/**
 * Downloads the new build and hands it to Android's installer.
 *
 * THE DOWNLOAD IS CHECKED BEFORE IT IS OFFERED. A file cut short by a dropped signal would
 * otherwise reach Android's installer, which says "There was a problem parsing the
 * package", a message nobody can act on. The MD5 the server computed from the very same
 * file catches that, and the download is thrown away and tried again instead. Who built
 * the file is not the checksum's question: Android itself refuses an update signed with
 * any key but the installed app's.
 *
 * A file already downloaded and still intact is reused, so tapping Update now again after
 * dismissing the installer doesn't download 25 MB twice.
 *
 * On iPhone there is no file: the App Store page opens.
 */
export async function installRelease(release: Release, onProgress: (fraction: number) => void): Promise<void> {
  if (Platform.OS === 'ios') {
    await Linking.openURL(release.url);
    return;
  }
  if (!release.md5) throw new InstallError('This release has no checksum. Ask your administrator to publish it again.');

  const path = apkPath(release);
  await removeOldDownloads(path);

  const existing = await FileSystem.getInfoAsync(path, { md5: true });
  let md5 = existing.exists ? existing.md5 : undefined;

  if (md5 !== release.md5) {
    if (existing.exists) await FileSystem.deleteAsync(path, { idempotent: true });
    const download = FileSystem.createDownloadResumable(release.url, path, { md5: true }, (p) => {
      if (p.totalBytesExpectedToWrite > 0) onProgress(p.totalBytesWritten / p.totalBytesExpectedToWrite);
    });
    let result: FileSystem.FileSystemDownloadResult | undefined;
    try {
      result = await download.downloadAsync();
    } catch {
      throw new InstallError('The download stopped. Check your internet connection and tap Update now again.');
    }
    if (!result || result.status !== 200) {
      await FileSystem.deleteAsync(path, { idempotent: true });
      throw new InstallError('The update could not be downloaded right now. Try again in a few minutes.');
    }
    md5 = result.md5;
  }

  if (md5 !== release.md5) {
    await FileSystem.deleteAsync(path, { idempotent: true });
    throw new InstallError('The download was incomplete. Tap Update now to download it again.');
  }

  onProgress(1);
  const contentUri = await FileSystem.getContentUriAsync(path);
  await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
    data: contentUri,
    type: APK_TYPE,
    flags: GRANT_READ,
  });
}

/** Builds from earlier updates, which are only taking up space now. */
async function removeOldDownloads(keep: string): Promise<void> {
  const dir = FileSystem.cacheDirectory;
  if (!dir) return;
  try {
    const names = await FileSystem.readDirectoryAsync(dir);
    await Promise.all(
      names
        .filter((n) => /^vision-\d+\.apk$/.test(n) && `${dir}${n}` !== keep)
        .map((n) => FileSystem.deleteAsync(`${dir}${n}`, { idempotent: true })),
    );
  } catch {
    // Tidying only. Never worth failing an update over.
  }
}

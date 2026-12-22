// @ts-check
const { withSettingsGradle } = require('expo/config-plugins');

/**
 * LETS THE C++ BUILD USE PATHS LONGER THAN 260 CHARACTERS ON WINDOWS.
 *
 * Libraries with native C++ (react-native-worklets, react-native-screens…) are compiled by
 * CMake + ninja in a `.cxx` folder inside the library. With pnpm, that library lives at
 * node_modules\.pnpm\<name>@<version>_<hash>\node_modules\<name>\android\.cxx, and CMake
 * names object folders after the source file's whole path, so they pass 260 characters.
 *
 * Two things are needed, and this plugin does the one that belongs to the project:
 *
 *   1. Windows' long-path support turned on (LongPathsEnabled = 1, once per PC, admin).
 *      scripts/build-apk.ps1 checks it and says how.
 *   2. A ninja that asks Windows for long paths. The one in Android's default CMake
 *      (3.22.1) is ninja 1.10, which doesn't, and fails with "build.ninja still dirty
 *      after 100 tries" even with (1) on. CMake 4.4.5 (SDK package `cmake;4.4.5`) ships
 *      ninja 1.13, which does. So on Windows every module with C++ uses CMake 4.4.5.
 *
 * Tried and rejected, so nobody tries them again:
 *   - moving `.cxx` to a shorter folder: object folders embed the source's full path
 *     (CMakeFiles/<target>.dir/D_/A1_LIVE_ATTENDANCE/node_modules/.pnpm/…), so they got
 *     LONGER;
 *   - CMAKE_INTERMEDIATE_DIR_STRATEGY=SHORT (hashed object paths, CMake 4.2+): the Android
 *     Gradle plugin reads targets from those paths and fails with CXX1406.
 *
 * WHY settings.gradle: the CMake version must be set while each module is being
 * configured. Set from the root build.gradle, Gradle refuses for modules Expo's
 * autolinking has already configured by then; `gradle.beforeProject` here is registered
 * before any module is configured.
 */

const MARKER = '// vision: CMake with a long-path-aware ninja on Windows (plugins/withLongPathCmake.js)';

const BLOCK = `
${MARKER}
if (System.getProperty('os.name').toLowerCase().contains('windows')) {
  gradle.beforeProject { p ->
    ['com.android.library', 'com.android.application'].each { pluginId ->
      p.plugins.withId(pluginId) {
        p.android.externalNativeBuild.cmake.version = '4.4.5'
      }
    }
  }
}
`;

/**
 * @param {string} settings the android/settings.gradle
 * @returns {string}
 */
function applyLongPathCmake(settings) {
  if (settings.includes(MARKER)) return settings;
  return settings.trimEnd() + '\n' + BLOCK;
}

/** @type {import('expo/config-plugins').ConfigPlugin} */
const withLongPathCmake = (config) =>
  withSettingsGradle(config, (mod) => {
    if (mod.modResults.language !== 'groovy') {
      throw new Error('withLongPathCmake: expected a Groovy android/settings.gradle');
    }
    mod.modResults.contents = applyLongPathCmake(mod.modResults.contents);
    return mod;
  });

module.exports = withLongPathCmake;
module.exports.applyLongPathCmake = applyLongPathCmake;

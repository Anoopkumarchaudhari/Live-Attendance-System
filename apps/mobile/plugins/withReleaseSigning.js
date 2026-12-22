// @ts-check
const { withAppBuildGradle } = require('expo/config-plugins');

/**
 * SIGNS THE RELEASE .apk WITH VISION'S OWN KEY, and refuses to build one without it.
 *
 * Expo's generated android/app/build.gradle signs release builds with the DEBUG key, the
 * same key in every Expo project on the internet. A first .apk sent to staff signed that
 * way could never be updated by a properly signed one (Android refuses an update signed
 * by another key), so every phone would have to uninstall, losing the sign-in and the
 * offline queue. This plugin makes that mistake impossible: a release build without the
 * key stops with a message instead of quietly using the debug key.
 *
 * The key and its passwords never enter the repo. Gradle reads four properties, from
 * %USERPROFILE%\.gradle\gradle.properties (written by scripts/new-signing-key.ps1) or
 * from -P flags:
 *
 *   VISION_UPLOAD_STORE_FILE      absolute path of the .jks file
 *   VISION_UPLOAD_STORE_PASSWORD
 *   VISION_UPLOAD_KEY_ALIAS
 *   VISION_UPLOAD_KEY_PASSWORD
 *
 * Debug builds (`expo run:android`) are untouched and keep the debug key.
 */

const MARKER = '// vision: release signing (plugins/withReleaseSigning.js)';

const RELEASE_SIGNING = `
        ${MARKER}
        release {
            def visionStore = findProperty('VISION_UPLOAD_STORE_FILE')
            def wantsRelease = gradle.startParameter.taskNames.any { it.toLowerCase().contains('release') }
            if (visionStore) {
                storeFile file(visionStore)
                storePassword findProperty('VISION_UPLOAD_STORE_PASSWORD')
                keyAlias findProperty('VISION_UPLOAD_KEY_ALIAS')
                keyPassword findProperty('VISION_UPLOAD_KEY_PASSWORD')
            } else if (wantsRelease) {
                throw new GradleException(
                    "Vision's signing key is not set up, so no release .apk was built. " +
                    "Run apps/mobile/scripts/new-signing-key.ps1 once (or restore the backed-up key), " +
                    "see apps/mobile/DEVELOPMENT.md, Phase 6. Never sign a release with the debug key.")
            }
        }`;

/**
 * The text change, separate from Expo so it can be checked on a sample build.gradle.
 * @param {string} gradle
 * @returns {string}
 */
function applyReleaseSigning(gradle) {
  if (gradle.includes(MARKER)) return gradle;

  // 1. A `release` entry in signingConfigs, after the `debug` one.
  const signingStart = gradle.search(/signingConfigs\s*\{/);
  if (signingStart < 0) throw new Error('withReleaseSigning: no signingConfigs block in app/build.gradle');
  const debugStart = gradle.slice(signingStart).search(/debug\s*\{/);
  if (debugStart < 0) throw new Error('withReleaseSigning: no signingConfigs.debug in app/build.gradle');
  const debugOpen = gradle.indexOf('{', signingStart + debugStart);
  const debugClose = matchingBrace(gradle, debugOpen);
  let out = gradle.slice(0, debugClose + 1) + RELEASE_SIGNING + gradle.slice(debugClose + 1);

  // 2. buildTypes.release uses it instead of the debug key.
  const typesStart = out.search(/buildTypes\s*\{/);
  if (typesStart < 0) throw new Error('withReleaseSigning: no buildTypes block in app/build.gradle');
  const releaseRel = out.slice(typesStart).search(/release\s*\{/);
  if (releaseRel < 0) throw new Error('withReleaseSigning: no buildTypes.release in app/build.gradle');
  const releaseOpen = out.indexOf('{', typesStart + releaseRel);
  const releaseClose = matchingBrace(out, releaseOpen);
  const body = out.slice(releaseOpen, releaseClose);
  const signed = body.replace(/signingConfig\s+signingConfigs\.debug/, 'signingConfig signingConfigs.release');
  if (signed === body) {
    if (/signingConfig\s+signingConfigs\.release/.test(body)) return out;
    throw new Error('withReleaseSigning: buildTypes.release does not name a signingConfig to replace');
  }
  out = out.slice(0, releaseOpen) + signed + out.slice(releaseClose);
  return out;
}

/**
 * @param {string} text
 * @param {number} open index of a "{"
 */
function matchingBrace(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  throw new Error('withReleaseSigning: unbalanced braces in app/build.gradle');
}

/** @type {import('expo/config-plugins').ConfigPlugin} */
const withReleaseSigning = (config) =>
  withAppBuildGradle(config, (mod) => {
    if (mod.modResults.language !== 'groovy') {
      throw new Error('withReleaseSigning: expected a Groovy app/build.gradle; update the plugin for Kotlin DSL');
    }
    mod.modResults.contents = applyReleaseSigning(mod.modResults.contents);
    return mod;
  });

module.exports = withReleaseSigning;
module.exports.applyReleaseSigning = applyReleaseSigning;

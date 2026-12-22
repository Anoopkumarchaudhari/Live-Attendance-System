// @ts-check
const { withGradleProperties } = require('expo/config-plugins');

/**
 * TURNS OFF R8 CODE SHRINKING IN RELEASE BUILDS.
 *
 * Expo's template turns it on (android.enableMinifyInReleaseBuilds=true). In Vision's first
 * release build it removed the constructor of androidx.work.impl.WorkDatabase_Impl, which
 * WorkManager (used by expo-background-task, phase 5) creates by reflection at start-up,
 * so the app closed the instant it opened:
 *
 *   Unable to get provider androidx.startup.InitializationProvider:
 *   NoSuchMethodException: androidx.work.impl.WorkDatabase_Impl.<init> []
 *
 * A keep rule would fix that one class, but the next class R8 breaks could sit in a path
 * that only runs in the background (the office geofence, the periodic check), where a
 * crash on a staff phone would go unseen. Shrinking saves a few MB of Java code in a
 * 44 MB .apk that is mostly native libraries and JavaScript; not worth that risk.
 */
const withoutCodeShrinking = (config) =>
  withGradleProperties(config, (mod) => {
    const key = 'android.enableMinifyInReleaseBuilds';
    const existing = mod.modResults.find((item) => item.type === 'property' && item.key === key);
    if (existing && existing.type === 'property') existing.value = 'false';
    else mod.modResults.push({ type: 'property', key, value: 'false' });
    return mod;
  });

module.exports = withoutCodeShrinking;

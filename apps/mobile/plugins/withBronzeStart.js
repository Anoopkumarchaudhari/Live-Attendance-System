// @ts-check
const { withAndroidColors, withAndroidStyles } = require('expo/config-plugins');

/**
 * THE SCREEN ANDROID SHOWS BEFORE THE APP HAS STARTED, in the app's bronze.
 *
 * Without expo-splash-screen the template leaves it white (#FFFFFF), so opening the app
 * flashed white before the bronze opening animation. A plain colour is all it needs, so
 * this sets one rather than adding the package. Android 12+ draws the app icon on it.
 */
const BRONZE = '#1F1708';

const withBronzeStart = (config) => {
  config = withAndroidColors(config, (mod) => {
    const list = (mod.modResults.resources.color ??= []);
    const item = list.find((c) => c.$.name === 'splashscreen_background');
    if (item) item._ = BRONZE;
    else list.push({ $: { name: 'splashscreen_background' }, _: BRONZE });
    return mod;
  });
  return withAndroidStyles(config, (mod) => {
    const style = mod.modResults.resources.style?.find((s) => s.$.name === 'Theme.App.SplashScreen');
    if (!style) return mod;
    const set = (name, value) => {
      const found = style.item.find((i) => i.$.name === name);
      if (found) found._ = value;
      else style.item.push({ $: { name }, _: value });
    };
    set('android:windowBackground', '@color/splashscreen_background');
    set('android:windowSplashScreenBackground', '@color/splashscreen_background');
    return mod;
  });
};

module.exports = withBronzeStart;

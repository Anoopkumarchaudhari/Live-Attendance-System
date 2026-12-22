// Metro for the Vision app inside the pnpm monorepo.
//
// Expo's default config already watches the workspace root and follows pnpm's
// symlinks. The one thing it can't do on its own is read @liveattendance/shared the
// way TypeScript does: that package is plain TS source with ESM-style imports
// (`./schemas/auth.js` names `auth.ts`), which tsc and the API's tsx understand and
// Metro does not. So a relative `.js` import from inside that package is tried as `.ts`
// first. Nothing outside packages/shared is touched.
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Windows paths compare without case: the drive letter arrives as either `d:` or `D:`.
const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const sharedSrc = norm(path.resolve(__dirname, '../../packages/shared/src') + path.sep);
const upstream = config.resolver.resolveRequest;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = upstream ?? context.resolveRequest;
  if (
    moduleName.startsWith('.') &&
    moduleName.endsWith('.js') &&
    norm(context.originModulePath).startsWith(sharedSrc)
  ) {
    try {
      return resolve(context, `${moduleName.slice(0, -3)}.ts`, platform);
    } catch {
      // A real .js file: fall through to the normal lookup.
    }
  }
  return resolve(context, moduleName, platform);
};

module.exports = config;

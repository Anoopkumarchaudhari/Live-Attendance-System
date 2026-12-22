import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  AppPlatform,
  AppVersionCode,
  MIN_VERSION_HEADER,
  NATIVE_APP_VERSION_HEADER,
  NATIVE_CLIENT_HEADER,
  NATIVE_CLIENT_VALUE,
  NATIVE_PLATFORM_HEADER,
} from '@liveattendance/shared';
import { z } from 'zod';
import type { AppReleases } from '../services/appReleases.service.js';
import type { Devices } from '../services/device.service.js';

/**
 * The Vision app's version check — apps/mobile/DEVELOPMENT.md, phase 2.
 *
 * Registered FIRST among the /api routes, so its two hooks are in place for every
 * route that follows, error responses included.
 */

interface Options {
  appReleases: AppReleases;
  devices: Devices;
}

/** Which app build sent this request, or null for the website and anything malformed. */
function appBuild(req: FastifyRequest): { platform: AppPlatform; versionCode: number } | null {
  if (req.headers[NATIVE_CLIENT_HEADER] !== NATIVE_CLIENT_VALUE) return null;
  const platform = AppPlatform.safeParse(req.headers[NATIVE_PLATFORM_HEADER]);
  const raw = req.headers[NATIVE_APP_VERSION_HEADER];
  const versionCode = AppVersionCode.safeParse(typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN);
  return platform.success && versionCode.success
    ? { platform: platform.data, versionCode: versionCode.data }
    : null;
}

const VersionQuery = z.object({ platform: AppPlatform });

export async function appRoutes(fastify: FastifyInstance, opts: Options): Promise<void> {
  const { appReleases, devices } = opts;

  /**
   * THE MINIMUM BUILD, ON EVERY RESPONSE TO THE APP. Raising it in the console reaches
   * a phone on its next request of any kind (a punch, a refresh), not only on its next
   * update check hours later. A cache read: see appReleases.minimumFor.
   */
  fastify.addHook('onSend', async (req, reply) => {
    const build = appBuild(req);
    if (!build) return;
    const minimum = appReleases.minimumFor(build.platform);
    if (minimum !== null) void reply.header(MIN_VERSION_HEADER, String(minimum));
  });

  /**
   * WHICH BUILD EACH PHONE RUNS, for the console's install counts. After the response,
   * so it costs the person nothing, and only for a phone the server already knows: a
   * request with no valid device token would otherwise be counted as a new phone every
   * time.
   */
  fastify.addHook('onResponse', async (req) => {
    const build = appBuild(req);
    if (!build) return;
    const device = devices.resolve(req);
    if (!device.known) return;
    await appReleases.recordInstall(build.platform, build.versionCode, device.hash);
  });

  /**
   * Public: the app asks before anyone signs in, so a phone too old to sign in can still
   * be told to update. It carries nothing but what is already on the download page.
   */
  fastify.get('/app/version', async (req, reply) => {
    const { platform } = VersionQuery.parse(req.query);
    // Short, so a CDN or proxy in front of the API can absorb the 09:00 launch spike.
    void reply.header('Cache-Control', 'public, max-age=60');
    return appReleases.versionFor(platform);
  });
}

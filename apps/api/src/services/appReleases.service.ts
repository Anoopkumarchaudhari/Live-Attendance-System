import { createHash, createHmac } from 'node:crypto';
import type { Pool } from 'pg';
import { LRUCache } from 'lru-cache';
import type {
  AppPlatform,
  AppPlatformSummary,
  AppRelease,
  AppVersionResponse,
  PublishAppReleaseRequest,
} from '@liveattendance/shared';
import { AppError } from '../plugins/errorHandler.plugin.js';

/**
 * The Vision app's releases — migration 0045, apps/mobile/DEVELOPMENT.md phase 2.
 *
 * THE HOT PATH IS A CACHE READ. Every response to the app carries the platform's
 * minimum build, and every launch asks for the latest release, so neither may cost a
 * query per request at 09:00 with a whole workforce opening the app. Both come from one
 * small per-platform cache refreshed at most every CACHE_MS. A change made in the console
 * clears this instance's cache at once; other instances catch up within CACHE_MS, which
 * is fine for a prompt that a phone shows hours after the release anyway.
 *
 * NOT PER-COMPANY STATE, so invariant 10 does not apply: a release is the same for every
 * tenant. It still lives inside the factory rather than at module scope, like everything
 * in services/.
 */

const CACHE_MS = 60_000;

/** Phones are counted as "still around" for this long after they were last seen. */
const INSTALL_WINDOW_DAYS = 30;

/**
 * How often one phone's row is rewritten when nothing about it changed. A refresh
 * happens every fifteen minutes of use; writing on each would put 100,000 phones on the
 * table for no information.
 */
const INSTALL_REWRITE_MS = 6 * 60 * 60 * 1000;

/** No .apk is this big; a URL that streams forever is refused rather than hashed forever. */
const MAX_APK_BYTES = 300 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 120_000;

interface ReleaseRow {
  id: string;
  platform: AppPlatform;
  version_code: number;
  version_name: string;
  url: string;
  sha256: string | null;
  md5: string | null;
  size_bytes: string | null;
  notes: string;
  published_at: Date;
  withdrawn_at: Date | null;
}

function toRelease(row: ReleaseRow): AppRelease {
  return {
    id: String(row.id),
    platform: row.platform,
    versionCode: row.version_code,
    versionName: row.version_name,
    url: row.url,
    sha256: row.sha256,
    md5: row.md5,
    // bigint arrives as a string from pg; an .apk is far below 2^53.
    sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    notes: row.notes,
    publishedAt: row.published_at.toISOString(),
    withdrawnAt: row.withdrawn_at ? row.withdrawn_at.toISOString() : null,
  };
}

const SELECT_RELEASE = `SELECT id, platform, version_code, version_name, url, sha256, md5,
                               size_bytes, notes, published_at, withdrawn_at
                          FROM app_releases`;

/** What publishing needs to know about the file at a URL. */
export interface FileFacts {
  sha256: string;
  md5: string;
  sizeBytes: number;
}

/**
 * Downloads the .apk once and hashes it as it streams, so the checksums phones verify
 * against are computed from the very file they will download.
 *
 * It also checks the file STARTS like an .apk (a zip: "PK\x03\x04"). The easy mistake
 * is pasting the download PAGE's address rather than the file's; hashing that HTML would
 * publish a release every phone then fails to install.
 */
export async function fetchFileFacts(url: string): Promise<FileFacts> {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'follow' });
  } catch {
    throw new AppError(422, 'RELEASE_UNREACHABLE', `Could not download ${url}. Check the address and that the file is uploaded.`);
  }
  if (!response.ok || !response.body) {
    throw new AppError(422, 'RELEASE_UNREACHABLE', `Downloading ${url} answered ${response.status}. Check the address and that the file is uploaded.`);
  }

  const sha256 = createHash('sha256');
  const md5 = createHash('md5');
  let size = 0;
  let head: Uint8Array | null = null;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!head) head = value.subarray(0, 4);
    size += value.byteLength;
    if (size > MAX_APK_BYTES) {
      await reader.cancel();
      throw new AppError(422, 'RELEASE_TOO_LARGE', 'That file is over 300 MB, which is not an app build.');
    }
    sha256.update(value);
    md5.update(value);
  }

  const zip = head && head.length === 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  if (!zip) {
    throw new AppError(
      422,
      'RELEASE_NOT_AN_APK',
      'That address does not lead to an .apk file. Use the link to the file itself, ending in .apk.',
    );
  }
  return { sha256: sha256.digest('hex'), md5: md5.digest('hex'), sizeBytes: size };
}

export interface AppReleases {
  /** GET /app/version. Cached. */
  versionFor(platform: AppPlatform): Promise<AppVersionResponse>;
  /**
   * The oldest build still accepted, for the response header. SYNCHRONOUS and never
   * throws: it answers from the cache, starts a refresh in the background when the
   * cache is old, and answers null while the very first load is still in flight.
   */
  minimumFor(platform: AppPlatform): number | null;
  /** Notes which build a phone runs. Throttled; never throws. */
  recordInstall(platform: AppPlatform, versionCode: number, deviceHash: string): Promise<void>;

  /* The developer console. */
  summary(): Promise<AppPlatformSummary[]>;
  publish(input: PublishAppReleaseRequest): Promise<AppRelease>;
  withdraw(id: string): Promise<AppRelease>;
  setMinimum(platform: AppPlatform, minimumVersionCode: number): Promise<void>;
}

export function createAppReleases(
  pool: Pool,
  secret: string,
  options: {
    /** Replaced in tests, which have no file server. */
    fileFacts?: (url: string) => Promise<FileFacts>;
    /** https only outside development, so a phone is never sent to a plain-http download. */
    requireHttps?: boolean;
    log?: (message: string, err: unknown) => void;
  } = {},
): AppReleases {
  const fileFacts = options.fileFacts ?? fetchFileFacts;
  const requireHttps = options.requireHttps ?? true;
  const log = options.log ?? (() => {});

  // Derived under its own label, exactly as device.service derives its key, so this
  // HMAC can be neither replayed as anything else nor computed from the database.
  const installKeyring = createHmac('sha256', secret).update('app_installs:v1').digest();
  const installKey = (deviceHash: string) =>
    createHmac('sha256', installKeyring).update(deviceHash).digest('hex').slice(0, 32);

  const cache = new Map<AppPlatform, { value: AppVersionResponse; at: number }>();
  const loading = new Map<AppPlatform, Promise<AppVersionResponse>>();
  /** install key → what was last written, so an unchanged phone costs nothing. */
  const written = new LRUCache<string, { versionCode: number; at: number }>({ max: 200_000 });

  /**
   * Reads the platform's row, sharing a read already in flight. `fresh` after a console
   * change, so a read that started before the change can't put the old answer back.
   */
  async function load(platform: AppPlatform, fresh = false): Promise<AppVersionResponse> {
    const existing = loading.get(platform);
    if (existing && !fresh) return existing;
    const work = (async () => {
      const [latest, minimum] = await Promise.all([
        pool.query<ReleaseRow>(
          `${SELECT_RELEASE}
            WHERE platform = $1 AND withdrawn_at IS NULL
            ORDER BY version_code DESC
            LIMIT 1`,
          [platform],
        ),
        pool.query<{ minimum_version_code: number }>(
          `SELECT minimum_version_code FROM app_platforms WHERE platform = $1`,
          [platform],
        ),
      ]);
      const row = latest.rows[0];
      const value: AppVersionResponse = {
        platform,
        latest: row
          ? (({ withdrawnAt: _withdrawn, ...release }) => release)(toRelease(row))
          : null,
        minimumVersionCode: minimum.rows[0]?.minimum_version_code ?? 0,
      };
      cache.set(platform, { value, at: Date.now() });
      return value;
    })().finally(() => {
      if (loading.get(platform) === work) loading.delete(platform);
    });
    loading.set(platform, work);
    return work;
  }

  /**
   * After a console change: reload now rather than only forgetting, so the very next
   * response already carries the new minimum instead of none at all.
   */
  async function invalidate(platform: AppPlatform): Promise<void> {
    cache.delete(platform);
    await load(platform, true).catch((err: unknown) => log('could not reload the app version', err));
  }

  return {
    async versionFor(platform) {
      const hit = cache.get(platform);
      if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
      try {
        return await load(platform);
      } catch (err) {
        // A database blip must not stop an app from opening: the last answer is still true
        // enough to decide whether to show "Update now".
        if (hit) {
          log('serving cached app version; database unreachable', err);
          return hit.value;
        }
        throw err;
      }
    },

    minimumFor(platform) {
      const hit = cache.get(platform);
      if (!hit || Date.now() - hit.at >= CACHE_MS) {
        load(platform).catch((err: unknown) => log('could not refresh the app minimum version', err));
      }
      return hit ? hit.value.minimumVersionCode : null;
    },

    async recordInstall(platform, versionCode, deviceHash) {
      const key = installKey(deviceHash);
      const last = written.get(key);
      if (last && last.versionCode === versionCode && Date.now() - last.at < INSTALL_REWRITE_MS) return;
      try {
        await pool.query(
          `INSERT INTO app_installs (install_key, platform, version_code, last_seen_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (install_key) DO UPDATE
             SET platform = EXCLUDED.platform,
                 version_code = EXCLUDED.version_code,
                 last_seen_at = now()`,
          [key, platform, versionCode],
        );
        written.set(key, { versionCode, at: Date.now() });
      } catch (err) {
        // A count for the console. Never worth failing a sign-in over.
        log('could not record the app install', err);
      }
    },

    async summary() {
      const [releases, platforms, installs] = await Promise.all([
        pool.query<ReleaseRow>(`${SELECT_RELEASE} ORDER BY platform, version_code DESC`),
        pool.query<{ platform: AppPlatform; minimum_version_code: number }>(
          `SELECT platform, minimum_version_code FROM app_platforms ORDER BY platform`,
        ),
        pool.query<{ platform: AppPlatform; version_code: number; phones: string }>(
          `SELECT platform, version_code, count(*) AS phones
             FROM app_installs
            WHERE last_seen_at > now() - make_interval(days => $1)
            GROUP BY platform, version_code
            ORDER BY platform, version_code DESC`,
          [INSTALL_WINDOW_DAYS],
        ),
      ]);
      return platforms.rows.map((p) => ({
        platform: p.platform,
        minimumVersionCode: p.minimum_version_code,
        releases: releases.rows.filter((r) => r.platform === p.platform).map(toRelease),
        installs: installs.rows
          .filter((i) => i.platform === p.platform)
          .map((i) => ({ versionCode: i.version_code, phones: Number(i.phones) })),
      }));
    },

    async publish(input) {
      const url = new URL(input.url);
      if (requireHttps && url.protocol !== 'https:') {
        throw new AppError(422, 'RELEASE_URL_NOT_HTTPS', 'Use an https:// address. Phones refuse to update over plain http.');
      }
      if (input.platform === 'ios' && url.hostname !== 'apps.apple.com') {
        throw new AppError(422, 'RELEASE_URL_NOT_APP_STORE', 'An iPhone release links to its App Store page, on apps.apple.com.');
      }

      /*
       * HIGHER THAN EVERY BUILD EVER PUBLISHED, withdrawn ones included. A phone compares
       * numbers and nothing else, so a number may only ever mean one build, and a new
       * build that isn't higher than what a phone already has will never be offered to it.
       */
      const { rows: top } = await pool.query<{ max: number | null }>(
        `SELECT max(version_code) AS max FROM app_releases WHERE platform = $1`,
        [input.platform],
      );
      const highest = top[0]?.max ?? 0;
      if (input.versionCode <= highest) {
        throw new AppError(
          409,
          'RELEASE_VERSION_NOT_HIGHER',
          `The build number must be higher than ${highest}, the highest published so far. Raise android.versionCode in app.config.ts and build again.`,
        );
      }

      const facts = input.platform === 'android' ? await fileFacts(input.url) : null;

      const { rows } = await pool.query<ReleaseRow>(
        `INSERT INTO app_releases (platform, version_code, version_name, url, sha256, md5, size_bytes, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, platform, version_code, version_name, url, sha256, md5, size_bytes,
                   notes, published_at, withdrawn_at`,
        [
          input.platform,
          input.versionCode,
          input.versionName,
          input.url,
          facts?.sha256 ?? null,
          facts?.md5 ?? null,
          facts?.sizeBytes ?? null,
          input.notes,
        ],
      );
      await invalidate(input.platform);
      return toRelease(rows[0] as ReleaseRow);
    },

    async withdraw(id) {
      if (!/^\d+$/.test(id)) throw new AppError(404, 'RELEASE_NOT_FOUND', 'No such release.');

      /*
       * The same lock-out as setMinimum, from the other side: pulling the only build that
       * meets the minimum leaves phones told to update with nothing to update to.
       */
      const { rows: check } = await pool.query<{ minimum: number; newest_other: number | null }>(
        `SELECT p.minimum_version_code AS minimum,
                (SELECT max(o.version_code) FROM app_releases o
                  WHERE o.platform = r.platform AND o.id <> r.id AND o.withdrawn_at IS NULL) AS newest_other
           FROM app_releases r
           JOIN app_platforms p ON p.platform = r.platform
          WHERE r.id = $1`,
        [id],
      );
      const facts = check[0];
      if (!facts) throw new AppError(404, 'RELEASE_NOT_FOUND', 'No such release.');
      if (facts.minimum > 0 && (facts.newest_other ?? 0) < facts.minimum) {
        throw new AppError(
          409,
          'WITHDRAW_BREAKS_MINIMUM',
          `Phones are required to run build ${facts.minimum} or newer, and this is the only such build. Lower the minimum first.`,
        );
      }

      const { rows } = await pool.query<ReleaseRow>(
        `UPDATE app_releases SET withdrawn_at = COALESCE(withdrawn_at, now())
          WHERE id = $1
          RETURNING id, platform, version_code, version_name, url, sha256, md5, size_bytes,
                    notes, published_at, withdrawn_at`,
        [id],
      );
      const row = rows[0];
      if (!row) throw new AppError(404, 'RELEASE_NOT_FOUND', 'No such release.');
      await invalidate(row.platform);
      return toRelease(row);
    },

    async setMinimum(platform, minimumVersionCode) {
      /*
       * NEVER ABOVE THE NEWEST OFFERED BUILD. A minimum no published build meets would put
       * every phone on "Please update" with nothing to update to — the one way this
       * feature could lock the whole workforce out at once.
       */
      if (minimumVersionCode > 0) {
        const { rows } = await pool.query<{ max: number | null }>(
          `SELECT max(version_code) AS max FROM app_releases
            WHERE platform = $1 AND withdrawn_at IS NULL`,
          [platform],
        );
        const newest = rows[0]?.max ?? 0;
        if (minimumVersionCode > newest) {
          throw new AppError(
            409,
            'MINIMUM_ABOVE_LATEST',
            newest === 0
              ? 'Publish a release before requiring one.'
              : `The minimum can't be higher than ${newest}, the newest build phones can download.`,
          );
        }
      }
      await pool.query(
        `UPDATE app_platforms SET minimum_version_code = $2, updated_at = now() WHERE platform = $1`,
        [platform, minimumVersionCode],
      );
      await invalidate(platform);
    },
  };
}

-- 0045 — The Vision app's releases and the "Update now" prompt.
--
-- apps/mobile/DEVELOPMENT.md, phase 2. The developer console publishes a build here;
-- the app reads the latest one from GET /app/version, and every API response to the app
-- carries the oldest build still accepted (X-Vision-Min-Version).
--
-- PLATFORM TABLES, like job_runs (0026): no company_id, no RLS. Nothing in them may
-- identify a company or a person. A release is the same for every tenant, and the
-- install counts below are anonymous by construction.

BEGIN;

CREATE TABLE app_releases (
  id            bigserial PRIMARY KEY,
  platform      text NOT NULL CHECK (platform IN ('android', 'ios')),
  /**
   * Android's versionCode / iOS's build number. UNIQUE per platform and never reused,
   * even after a withdrawal: a phone that installed a withdrawn 14 must never be told
   * that a different 14 is "the same version".
   */
  version_code  integer NOT NULL CHECK (version_code > 0),
  version_name  text NOT NULL CHECK (version_name ~ '^\d+\.\d+\.\d+$'),
  url           text NOT NULL CHECK (char_length(url) <= 2000),
  /**
   * Computed by the API from the file itself when the release is published (Android
   * only). See AppRelease in packages/shared for what they do and do not prove.
   */
  sha256        text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  md5           text CHECK (md5 ~ '^[0-9a-f]{32}$'),
  size_bytes    bigint CHECK (size_bytes > 0),
  notes         text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 500),
  published_at  timestamptz NOT NULL DEFAULT now(),
  /** A release pulled because it was broken. Never offered again; its row stays. */
  withdrawn_at  timestamptz,
  UNIQUE (platform, version_code),
  -- An Android update the app cannot verify is one it will refuse, so it cannot be published.
  CONSTRAINT app_releases_android_checksums
    CHECK (platform <> 'android' OR (sha256 IS NOT NULL AND md5 IS NOT NULL AND size_bytes IS NOT NULL))
);

/** "What is the newest offered build for this platform?" — the one hot read. */
CREATE INDEX app_releases_latest_idx
  ON app_releases (platform, version_code DESC)
  WHERE withdrawn_at IS NULL;

/**
 * One row per platform: the oldest build the API still accepts. 0 = none too old.
 * Seeded, so the app can never find a platform missing and the update path is UPDATE only.
 */
CREATE TABLE app_platforms (
  platform              text PRIMARY KEY CHECK (platform IN ('android', 'ios')),
  minimum_version_code  integer NOT NULL DEFAULT 0 CHECK (minimum_version_code >= 0),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app_platforms (platform) VALUES ('android'), ('ios');

/**
 * "How many phones run each build?", so nobody raises the minimum while half the
 * workforce is still on the old one.
 *
 * ANONYMOUS BY CONSTRUCTION. `install_key` is an HMAC of the device identity under a
 * key derived from JWT_SECRET (see appReleases.service), not the `device_hash` written
 * on punches. Someone holding this table and `punches` still can't join the two, so the
 * table names no company and no person, the rule for a table with no tenant predicate.
 */
CREATE TABLE app_installs (
  install_key   text PRIMARY KEY CHECK (install_key ~ '^[0-9a-f]{32}$'),
  platform      text NOT NULL CHECK (platform IN ('android', 'ios')),
  version_code  integer NOT NULL CHECK (version_code > 0),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX app_installs_recent_idx ON app_installs (platform, last_seen_at);

GRANT SELECT, INSERT, UPDATE ON app_releases TO liveattendance_app;
GRANT USAGE, SELECT ON SEQUENCE app_releases_id_seq TO liveattendance_app;
GRANT SELECT, UPDATE ON app_platforms TO liveattendance_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app_installs TO liveattendance_app;

GRANT SELECT ON app_releases, app_platforms, app_installs TO liveattendance_ro;

COMMIT;

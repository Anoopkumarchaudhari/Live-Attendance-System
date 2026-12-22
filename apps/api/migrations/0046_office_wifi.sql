-- ---------------------------------------------------------------------------
-- 0046 — Office Wi-Fi as proof of being at the office, and check-out without a fence
-- ---------------------------------------------------------------------------
--
-- WHY WI-FI. Indoors, GPS is the weakest part of a punch: concrete and steel turn a 10 m
-- fix into 60 m, and a strict fence then refuses somebody standing at their own desk
-- (LOW_GPS_ACCURACY). The Vision app can read the Wi-Fi network the phone is joined to;
-- a website cannot. Joined to the office Wi-Fi is a better "you are here" than GPS.
--
-- WHY THE ROUTER, NOT THE PUBLIC IP. The office's public IP changes during the day (the
-- provider reassigns it), so it cannot be a rule. Each Wi-Fi access point has a hardware
-- address, the BSSID (aa:bb:cc:dd:ee:ff), that does not change. The NAME (SSID) is no
-- proof at all: anybody can name a phone hotspot "Office-2F".
--
-- So the owner gives the NAME, and the access points are LEARNED, carefully:
--
--   office_networks         the names the owner added ("Office-2F", "Warehouse").
--   office_wifi_bssids      access points the owner added by hand: trusted at once.
--   office_wifi_sightings   "this person punched on this access point of that name,
--                           standing inside the office area by GPS". One row per
--                           (access point, person), however often they punch.
--
-- An access point becomes TRUSTED when the owner added it, or when THREE DIFFERENT
-- PEOPLE have been sighted on it. The three is the defence: somebody who names their own
-- hotspot after the office and punches on it from inside the fence is one person, and
-- colleagues are on the real router, not on their phone. Trusted access points are
-- loaded into the rules cache with the rules, so the check adds nothing to a punch.
--
-- WHAT THIS DOES NOT DEFEND: a modified app can report any BSSID it likes, so one that
-- has learned the office router's address can claim it from home. That is the same
-- standing as a faked GPS position, which an app can also report. The face check, where
-- it is on, is still what proves the person.
--
-- THE TWO RULES, on attendance_rules (company-wide, not per group, for now):
--
--   wifi_punch          office Wi-Fi counts as being at the office, and the app checks in
--                       by itself when it opens on it. Off until the owner turns it on.
--   checkout_location   the office area is checked at check-out too. On, as it has always
--                       been; off means somebody can check out after they have left.

BEGIN;

ALTER TABLE attendance_rules
  ADD COLUMN wifi_punch        boolean NOT NULL DEFAULT false,
  ADD COLUMN checkout_location boolean NOT NULL DEFAULT true;

-- ---------------------------------------------------------------------------
-- 1. office_networks — the names
-- ---------------------------------------------------------------------------
CREATE TABLE office_networks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  -- An SSID is at most 32 bytes. Kept exactly as the phone reports it: names are case
  -- sensitive, and "office" and "Office" are two networks.
  ssid        text NOT NULL CHECK (octet_length(ssid) BETWEEN 1 AND 32),
  -- What the owner calls it, shown on the punch: "2nd floor".
  label       text CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 60),
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, ssid),
  -- For the composite foreign keys below, so a child row cannot name another company.
  UNIQUE (id, company_id)
);

-- A company with this many names is misusing the list; the route says so before this.
CREATE INDEX office_networks_company_idx ON office_networks (company_id);

-- ---------------------------------------------------------------------------
-- 2. office_wifi_bssids — access points the owner added
-- ---------------------------------------------------------------------------
CREATE TABLE office_wifi_bssids (
  network_id  uuid NOT NULL,
  company_id  uuid NOT NULL,
  bssid       text NOT NULL CHECK (bssid ~ '^[0-9a-f]{2}(:[0-9a-f]{2}){5}$'),
  added_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  added_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (network_id, bssid),
  FOREIGN KEY (network_id, company_id) REFERENCES office_networks (id, company_id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- 3. office_wifi_sightings — access points learned from punches
-- ---------------------------------------------------------------------------
CREATE TABLE office_wifi_sightings (
  network_id  uuid NOT NULL,
  company_id  uuid NOT NULL,
  bssid       text NOT NULL CHECK (bssid ~ '^[0-9a-f]{2}(:[0-9a-f]{2}){5}$'),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  -- ONE ROW PER ACCESS POINT PER PERSON. A person cannot count twice towards the three,
  -- and the table grows with people and routers, never with punches.
  PRIMARY KEY (network_id, bssid, user_id),
  FOREIGN KEY (network_id, company_id) REFERENCES office_networks (id, company_id) ON DELETE CASCADE
);

-- The cache load counts people per access point, company by company.
CREATE INDEX office_wifi_sightings_company_idx ON office_wifi_sightings (company_id, network_id, bssid);

-- ---------------------------------------------------------------------------
-- 4. Grants and RLS — the same layers every tenant table carries
-- ---------------------------------------------------------------------------
-- DELETE is granted: these are configuration. Removing a name or an access point leaves
-- no history worth keeping; every punch says how it was made (punches.source = 'wifi').
GRANT SELECT, INSERT, UPDATE, DELETE ON office_networks       TO liveattendance_app;
GRANT SELECT, INSERT, DELETE         ON office_wifi_bssids    TO liveattendance_app;
GRANT SELECT, INSERT, DELETE         ON office_wifi_sightings TO liveattendance_app;

ALTER TABLE office_networks       ENABLE ROW LEVEL SECURITY;
ALTER TABLE office_networks       FORCE  ROW LEVEL SECURITY;
ALTER TABLE office_wifi_bssids    ENABLE ROW LEVEL SECURITY;
ALTER TABLE office_wifi_bssids    FORCE  ROW LEVEL SECURITY;
ALTER TABLE office_wifi_sightings ENABLE ROW LEVEL SECURITY;
ALTER TABLE office_wifi_sightings FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON office_networks
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

CREATE POLICY tenant_isolation ON office_wifi_bssids
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

CREATE POLICY tenant_isolation ON office_wifi_sightings
  AS PERMISSIVE FOR ALL
  USING      (company_id = public.app_company_id())
  WITH CHECK (company_id = public.app_company_id());

/*
 * READS ARE COMPANY-WIDE, as for rule_overrides (0039) and for the same reason: the rules
 * cache is filled by whichever request misses first, an employee's punch as often as the
 * owner's page, and an entry built from one person's view would judge everybody by it.
 * What an employee could learn is the office router's address, which every phone in the
 * office can already read. The /me routes never send it.
 */

-- Names and hand-added access points are the owner's to change.
CREATE POLICY owner_inserts ON office_networks
  AS RESTRICTIVE FOR INSERT WITH CHECK (public.app_is_owner());
CREATE POLICY owner_updates ON office_networks
  AS RESTRICTIVE FOR UPDATE USING (public.app_is_owner()) WITH CHECK (public.app_is_owner());
CREATE POLICY owner_deletes ON office_networks
  AS RESTRICTIVE FOR DELETE USING (public.app_is_owner());

CREATE POLICY owner_inserts ON office_wifi_bssids
  AS RESTRICTIVE FOR INSERT WITH CHECK (public.app_is_owner());
CREATE POLICY owner_deletes ON office_wifi_bssids
  AS RESTRICTIVE FOR DELETE USING (public.app_is_owner());

-- A sighting is written from the punch, in the employee's own context, and only ever
-- about themselves: one person cannot add three. Removing one is the owner's.
CREATE POLICY own_sighting ON office_wifi_sightings
  AS RESTRICTIVE FOR INSERT WITH CHECK (user_id = public.app_user_id());
CREATE POLICY owner_deletes ON office_wifi_sightings
  AS RESTRICTIVE FOR DELETE USING (public.app_is_owner());

-- The operator console reads rules for its company panel (0027); it reads nothing here.

COMMIT;

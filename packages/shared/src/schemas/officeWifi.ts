import { z } from 'zod';

/**
 * OFFICE WI-FI (migration 0046). The Vision app reports the Wi-Fi network the phone is
 * joined to; the server decides whether it is the office's. See the migration for why it
 * is the access point's address (BSSID) that counts and not the name or the public IP.
 */

/** How many different people must be seen on an access point before it is trusted. */
export const WIFI_TRUST_AFTER_PEOPLE = 3;

/** A company's Wi-Fi names. Far more than any office has; a bound on a cache entry. */
export const MAX_OFFICE_NETWORKS = 50;

/**
 * Addresses Android reports when it will not say: without location permission, or with
 * location switched off. Never a real access point.
 */
const PLACEHOLDER_BSSIDS = new Set(['02:00:00:00:00:00', '00:00:00:00:00:00', 'ff:ff:ff:ff:ff:ff']);

/**
 * An access point's address, written the one way the database stores it: lower case,
 * colons. Phones and router labels write it several ways (AA-BB-CC-…, aa:bb:cc:…).
 */
export const Bssid = z
  .string()
  .trim()
  .transform((s) => s.toLowerCase().replace(/-/g, ':'))
  .pipe(
    z
      .string()
      .regex(/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/, 'Write the address as six pairs, like a4:2b:b0:11:22:33.')
      .refine((s) => !PLACEHOLDER_BSSIDS.has(s), 'That is not a real access point address.'),
  );

function utf8Length(s: string): number {
  let bytes = 0;
  for (const char of s) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/** A Wi-Fi name: 1–32 bytes, exactly as the phone shows it (names are case sensitive). */
export const Ssid = z
  .string()
  .min(1, 'Enter the Wi-Fi name.')
  .refine((s) => utf8Length(s) <= 32, 'A Wi-Fi name is at most 32 characters.')
  .refine((s) => s.trim().length > 0, 'Enter the Wi-Fi name.');

/** Sent with a punch by the Vision app when the phone is on Wi-Fi. Evidence, not a verdict. */
export const WifiEvidence = z.object({
  ssid: Ssid,
  bssid: Bssid,
});

export const OfficeNetworkCreate = z.object({
  ssid: Ssid,
  label: z.string().trim().min(1).max(60).optional(),
});

export const OfficeAccessPointCreate = z.object({ bssid: Bssid });

export const OfficeWifiSettings = z
  .object({
    /** Office Wi-Fi counts as being at the office, and the app checks in by itself on it. */
    wifiPunch: z.boolean(),
    /** The office area is checked at check-out too. */
    checkoutLocation: z.boolean(),
  })
  .partial()
  .refine((v) => v.wifiPunch !== undefined || v.checkoutLocation !== undefined, {
    message: 'Nothing to change.',
  });

/** GET /owner/office-wifi */
export interface OfficeAccessPoint {
  bssid: string;
  /** Added by the owner, or learned from punches. */
  addedBy: 'owner' | 'learned';
  /** For a learned one: how many different people were seen on it. */
  people: number;
  trusted: boolean;
  /** When it was first added or seen. */
  since: string;
}

export interface OfficeNetwork {
  id: string;
  ssid: string;
  label: string | null;
  createdAt: string;
  accessPoints: OfficeAccessPoint[];
}

export interface OfficeWifiResponse {
  wifiPunch: boolean;
  checkoutLocation: boolean;
  /** Whether an office area is drawn: learning needs one. */
  hasArea: boolean;
  trustAfterPeople: number;
  networks: OfficeNetwork[];
}

export type WifiEvidence = z.infer<typeof WifiEvidence>;
export type OfficeNetworkCreate = z.infer<typeof OfficeNetworkCreate>;
export type OfficeWifiSettings = z.infer<typeof OfficeWifiSettings>;

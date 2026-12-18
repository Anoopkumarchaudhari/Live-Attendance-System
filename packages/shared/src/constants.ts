/**
 * Static reference data. Shipped as an asset so the signup wizard's
 * state -> district cascade needs no external API (§3.5).
 */

/** All 28 states and 8 union territories. Complete. */
export const INDIAN_STATES = [
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
  'Andaman and Nicobar Islands',
  'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Jammu and Kashmir',
  'Ladakh',
  'Lakshadweep',
  'Puducherry',
] as const;

export type IndianState = (typeof INDIAN_STATES)[number];

/**
 * INCOMPLETE — do not ship to production as-is.
 *
 * India has roughly 780 districts and the count changes as states reorganise them.
 * Transcribing that list from memory would put wrong district names in front of every
 * new employee, so this holds only the smaller UTs (which are complete and stable)
 * and leaves the rest empty rather than half-right.
 *
 * Populate from an authoritative source before Phase 3 ships — the LGD (Local
 * Government Directory, lgdirectory.gov.in) publishes the canonical list with codes.
 * `districtsFor()` already fails loudly on an unpopulated state so this cannot be
 * forgotten silently.
 */
export const DISTRICTS_BY_STATE: Partial<Record<IndianState, readonly string[]>> = {
  Goa: ['North Goa', 'South Goa'],
  Sikkim: ['Gangtok', 'Gyalshing', 'Mangan', 'Namchi', 'Pakyong', 'Soreng'],
  Chandigarh: ['Chandigarh'],
  Delhi: [
    'Central Delhi',
    'East Delhi',
    'New Delhi',
    'North Delhi',
    'North East Delhi',
    'North West Delhi',
    'Shahdara',
    'South Delhi',
    'South East Delhi',
    'South West Delhi',
    'West Delhi',
  ],
  Ladakh: ['Kargil', 'Leh'],
  Lakshadweep: ['Lakshadweep'],
  Puducherry: ['Karaikal', 'Mahe', 'Puducherry', 'Yanam'],
  'Andaman and Nicobar Islands': ['Nicobar', 'North and Middle Andaman', 'South Andaman'],
  'Dadra and Nagar Haveli and Daman and Diu': ['Dadra and Nagar Haveli', 'Daman', 'Diu'],
};

export class MissingDistrictDataError extends Error {
  constructor(state: string) {
    super(
      `No district data for "${state}". DISTRICTS_BY_STATE is deliberately incomplete — ` +
        `populate it from the LGD directory before this state can be used at signup.`,
    );
    this.name = 'MissingDistrictDataError';
  }
}

export function districtsFor(state: string): readonly string[] {
  const districts = DISTRICTS_BY_STATE[state as IndianState];
  if (!districts) throw new MissingDistrictDataError(state);
  return districts;
}

/**
 * The three gazetted national holidays. These are fixed calendar dates and are the
 * only ones that can be seeded without a source.
 *
 * Festival holidays (Diwali, Holi, Eid, regional new years) follow lunar and regional
 * calendars, shift every year, and differ by state — seeding guessed dates would put
 * wrong holidays on real calendars and silently change day_status. The owner adds
 * those as holiday_type 'company' or 'regional' in Phase 8, or an operator imports a
 * per-year list.
 */
export const NATIONAL_HOLIDAYS: readonly { date: string; name: string }[] = [
  { date: '2026-01-26', name: 'Republic Day' },
  { date: '2026-08-15', name: 'Independence Day' },
  { date: '2026-10-02', name: 'Gandhi Jayanti' },
  { date: '2027-01-26', name: 'Republic Day' },
  { date: '2027-08-15', name: 'Independence Day' },
  { date: '2027-10-02', name: 'Gandhi Jayanti' },
];

export function nationalHolidaysFor(year: number): readonly { date: string; name: string }[] {
  return NATIONAL_HOLIDAYS.filter((h) => h.date.startsWith(String(year)));
}

/** 0 = Sunday, matching attendance_rules.week_off_days and JS getDay(). */
export const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export const OTP_LENGTH = 6;
export const OTP_TTL_SECONDS = 600;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const OTP_MAX_ISSUANCES_PER_WINDOW = 3;
export const OTP_ISSUANCE_WINDOW_SECONDS = 900;

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
/**
 * How long a session may sit UNUSED before it ends. Sliding, not absolute: every
 * `/auth/refresh` pushes the expiry this far forward again (renewRefreshToken), so
 * somebody who opens the app at least once in this window stays signed in until they
 * sign out. Sign-out, a password change and deactivation still end it at once — they
 * revoke the session row, which the refresh checks before it renews anything.
 */
export const REFRESH_TOKEN_TTL_SECONDS = 90 * 24 * 60 * 60;
export const ONBOARDING_TOKEN_TTL_SECONDS = 30 * 60;

/**
 * How long the "password accepted, code sent" ticket lives — deliberately the same as
 * the code it accompanies, because the two are halves of one step and expiring at
 * different moments would strand somebody holding a code that is still valid and a
 * ticket that is not.
 */
export const MFA_TOKEN_TTL_SECONDS = OTP_TTL_SECONDS;

export const MAX_FAILED_LOGINS = 5;

/** Per-user, never per-IP: a factory shares one NAT and an IP key locks out the site. */
export const PUNCH_RATE_LIMIT_PER_USER_PER_MIN = 10;
export const PUNCH_RATE_LIMIT_PER_HEADCOUNT_PER_MIN = 5;

/** GPS accuracy worse than radius + this many metres is rejected outright (§6.3). */
export const GPS_ACCURACY_TOLERANCE_M = 25;

export const PRESIGNED_UPLOAD_TTL_SECONDS = 300;
export const SIGNED_DOWNLOAD_TTL_SECONDS = 300;

/**
 * HOW LONG AN ATTENDANCE DAY STAYS CORRECTABLE.
 *
 * It was one day — today, and nothing else — enforced by the edit_today_only RLS policy.
 * That is unworkable for the case it most needs to cover: somebody who forgets to check
 * out on Thursday evening is discovered on FRIDAY MORNING, by which time the row was
 * frozen at the database level and the owner could see the broken day, know what it
 * should say, and have no way at all to fix it.
 *
 * 45 days covers "last month is being paid in the first half of this month" with room
 * for a slow payroll, and stops well short of a year of rewritable history. Every
 * correction still writes who changed it, when, from what, to what and why.
 *
 * MUST MATCH public.app_correction_window_days() in migration 0025, which is what
 * actually enforces it — this constant only decides whether the console draws the
 * button. The database is the control; the UI is the courtesy.
 */
export const CORRECTION_WINDOW_DAYS = 45;

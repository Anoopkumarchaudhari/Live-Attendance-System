import { z } from 'zod';

/**
 * These mirror the PostgreSQL enums in migration 0001 exactly. If a value here and a
 * value there ever diverge, the failure is a runtime 22P02 on INSERT rather than a
 * type error — so treat this file as the single source and copy from it into SQL,
 * never the other way round.
 */

export const COMPANY_STATUS = ['active', 'inactive', 'deleted'] as const;
export const USER_ROLE = ['owner', 'employee'] as const;
/**
 * 'rejected' and 'deleted' are not the same refusal. Rejected means the join request
 * was turned down and the person never was staff; deleted means they were, an owner
 * removed them, and the row stays because every punch, attendance day and payslip
 * points at it. See 0023.
 */
export const USER_STATUS = ['pending', 'approved', 'rejected', 'inactive', 'deleted'] as const;

/**
 * The three states an owner can move a roster member between, and the only values
 * PATCH /owner/employees/:id/status accepts. 'pending' and 'rejected' are absent
 * deliberately: those belong to the approval flow, which is a decision about somebody
 * who is not on the roster yet.
 */
export const EMPLOYEE_STATUS_ACTION = ['approved', 'inactive', 'deleted'] as const;

/**
 * 'weekend' is the enum value; the Tailwind token is named 'weekoff'. Both names are
 * in the spec. Map between them via DAY_STATUS_TOKEN in the tailwind preset.
 */
export const DAY_STATUS = [
  'present',
  'half_day',
  'absent',
  'leave',
  'weekend',
  'holiday',
] as const;

export const LIVE_STATUS = ['not_started', 'live', 'checked_out', 'leave'] as const;
export const PUNCH_TYPE = ['in', 'out'] as const;
export const LEAVE_TYPE = ['paid', 'unpaid', 'sick'] as const;
export const LEAVE_STATUS = ['pending', 'approved', 'rejected'] as const;
export const HOLIDAY_TYPE = ['national', 'regional', 'company'] as const;
/**
 * Who a notice is for. 'everyone' carries no recipient rows at all — see 0018, where
 * that is what keeps the common case one insert and stops a new hire being invisible
 * to every notice posted before they joined.
 */
export const ANNOUNCEMENT_AUDIENCE = ['everyone', 'chosen'] as const;

/**
 * The role a SESSION carries, which is not the same list as `user_role`.
 *
 * `USER_ROLE` mirrors the PostgreSQL enum and stays at two values — that is what makes
 * 'system' unforgeable from a token (0006). A session can additionally be a 'viewer':
 * a delegate account, which has no row in `users` at all and exists only to read.
 *
 * 'system' is deliberately absent here too. Nothing that arrives over the wire may ever
 * name it; it is set only by `withCompany`, which a route has to choose deliberately.
 */
export const SESSION_ROLE = ['owner', 'employee', 'viewer'] as const;

/**
 * The console areas a delegate can be granted, and the whole of what a permission is.
 *
 * Deliberately COARSE — one entry per screen, not per action. "Can this person open
 * Attendance, and may they change it" is a question an owner can answer while setting the
 * account up; "can this person read row 4 but not row 5" is one nobody can maintain, and
 * it is the shape that turns a permission list into a second, weaker copy of the RLS
 * policies.
 *
 * The strings are the screens' URL segments (/owner/offer-letter -> 'offer-letter'), so
 * the console's navigation can be filtered by href. The API does NOT derive an area from
 * a request path — several screens share endpoints — and maps each route explicitly
 * instead (apps/api/src/services/delegateAccess.service.ts).
 *
 * NOT HERE, AND NEVER GRANTABLE: Profile and Permissions. Permissions is the access-control
 * configuration itself — a delegate who could change it could grant themselves anything —
 * and Profile is the owner's own identity and sign-in.
 */
export const DELEGATE_AREAS = [
  'dashboard',
  'employees',
  'attendance',
  'live',
  'salary',
  'requests',
  'holidays',
  'announcements',
  'leaderboard',
  'rules',
  'offer-letter',
  'leaving-letter',
  'subscriptions',
] as const;

/**
 * The areas with something on them a delegate could CHANGE — the ones an owner may grant
 * "View & change" on, rather than "View" alone.
 *
 * Dashboard and Salary are absent because they are reports: nothing on them writes
 * through the owner console (salaries are set from Employees). Offering "change" on
 * them would be a box that grants nothing. Live is here since 0040: its card scanner
 * records a punch for whoever's card is held up, and a delegate at the gate needs that
 * without needing anything else.
 */
export const DELEGATE_CHANGEABLE_AREAS = [
  'employees',
  'attendance',
  'live',
  'requests',
  'holidays',
  'announcements',
  'leaderboard',
  'rules',
  'offer-letter',
  'leaving-letter',
  'subscriptions',
] as const satisfies readonly (typeof DELEGATE_AREAS)[number][];
/**
 * Why an attendance day is waiting on a person, and NULL means it is not.
 *
 * The whole feature in one list. A day with a check-in and no check-out is the same
 * data whether somebody worked until 01:00 or left at 18:00 and forgot — nothing can
 * tell those apart, so the day is parked here instead of guessed at.
 *
 *   no_checkout        Nobody pressed CHECK OUT; the night job closed the day at a
 *                      normal day's length. Did they leave at the usual time, or work on?
 *   off_site_checkout  There IS a check-out, but it was made away from the workplace on
 *                      a day long enough to be overtime — the 02:00 tap from bed. It
 *                      closes the day and earns nothing until somebody confirms it.
 *   overtime           A clean, on-site overtime day waiting for approval.
 *
 * Mirrors the CHECK constraint on attendance.review_reason in 0025.
 */
export const REVIEW_REASON = ['no_checkout', 'off_site_checkout', 'overtime'] as const;

/** Mirrors the checkout_claim_status enum in 0025. */
export const CHECKOUT_CLAIM_STATUS = ['pending', 'approved', 'rejected'] as const;

export const OTP_PURPOSE = [
  'signup',
  'login',
  'password_change',
  'email_change',
] as const;

/**
 * The purposes a CALLER may name at /auth/otp/request. A strict subset of the above,
 * and the difference is 'login'.
 *
 * A login code is issued by the login routes themselves, AFTER a password has been
 * checked. Letting an unauthenticated caller ask for one directly meant a challenge
 * could exist that no password had ever been verified against — and since a challenge
 * is matched on email and purpose alone, the second leg of the owner sign-in accepted
 * it. The password stopped being on the path at all.
 *
 * 'email_change' is absent for the same reason from the other direction: nothing issues
 * it yet, and a purpose nobody sends should not be reachable from outside.
 */
export const PUBLIC_OTP_PURPOSE = ['signup', 'password_change'] as const;

export const CompanyStatus = z.enum(COMPANY_STATUS);
export const UserRole = z.enum(USER_ROLE);
export const UserStatus = z.enum(USER_STATUS);
export const EmployeeStatusAction = z.enum(EMPLOYEE_STATUS_ACTION);
export const DayStatus = z.enum(DAY_STATUS);
export const LiveStatus = z.enum(LIVE_STATUS);
export const PunchType = z.enum(PUNCH_TYPE);
export const LeaveType = z.enum(LEAVE_TYPE);
export const LeaveStatus = z.enum(LEAVE_STATUS);
export const HolidayType = z.enum(HOLIDAY_TYPE);
export const AnnouncementAudience = z.enum(ANNOUNCEMENT_AUDIENCE);
export const SessionRole = z.enum(SESSION_ROLE);
export const DelegateArea = z.enum(DELEGATE_AREAS);
export const DelegateChangeableArea = z.enum(DELEGATE_CHANGEABLE_AREAS);
export const ReviewReason = z.enum(REVIEW_REASON);
export const CheckoutClaimStatus = z.enum(CHECKOUT_CLAIM_STATUS);
export const OtpPurpose = z.enum(OTP_PURPOSE);
export const PublicOtpPurpose = z.enum(PUBLIC_OTP_PURPOSE);

export type CompanyStatus = z.infer<typeof CompanyStatus>;
export type UserRole = z.infer<typeof UserRole>;
export type UserStatus = z.infer<typeof UserStatus>;
export type EmployeeStatusAction = z.infer<typeof EmployeeStatusAction>;
export type DayStatus = z.infer<typeof DayStatus>;
export type LiveStatus = z.infer<typeof LiveStatus>;
export type PunchType = z.infer<typeof PunchType>;
export type LeaveType = z.infer<typeof LeaveType>;
export type LeaveStatus = z.infer<typeof LeaveStatus>;
export type HolidayType = z.infer<typeof HolidayType>;
export type AnnouncementAudience = z.infer<typeof AnnouncementAudience>;
export type SessionRole = z.infer<typeof SessionRole>;
export type DelegateArea = z.infer<typeof DelegateArea>;
export type DelegateChangeableArea = z.infer<typeof DelegateChangeableArea>;
export type ReviewReason = z.infer<typeof ReviewReason>;
export type CheckoutClaimStatus = z.infer<typeof CheckoutClaimStatus>;
export type OtpPurpose = z.infer<typeof OtpPurpose>;
export type PublicOtpPurpose = z.infer<typeof PublicOtpPurpose>;

/**
 * Statuses that count toward present_days in the payroll engine (§5.1). Half days
 * appear here AND are subtracted a line later — that is why they are not paid twice.
 */
export const PRESENT_STATUSES: readonly DayStatus[] = ['present', 'half_day'];

/** Neither present nor absent: excluded from every payroll count (§5.5). */
export const NON_WORKING_STATUSES: readonly DayStatus[] = ['weekend', 'holiday'];

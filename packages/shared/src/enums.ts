import { z } from 'zod';

/**
 * These mirror the PostgreSQL enums in migration 0001 exactly. If a value here and a
 * value there ever diverge, the failure is a runtime 22P02 on INSERT rather than a
 * type error — so treat this file as the single source and copy from it into SQL,
 * never the other way round.
 */

export const COMPANY_STATUS = ['active', 'inactive', 'deleted'] as const;
export const USER_ROLE = ['owner', 'employee'] as const;
export const USER_STATUS = ['pending', 'approved', 'rejected', 'inactive'] as const;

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
export const OTP_PURPOSE = [
  'signup',
  'login',
  'password_change',
  'email_change',
] as const;

export const CompanyStatus = z.enum(COMPANY_STATUS);
export const UserRole = z.enum(USER_ROLE);
export const UserStatus = z.enum(USER_STATUS);
export const DayStatus = z.enum(DAY_STATUS);
export const LiveStatus = z.enum(LIVE_STATUS);
export const PunchType = z.enum(PUNCH_TYPE);
export const LeaveType = z.enum(LEAVE_TYPE);
export const LeaveStatus = z.enum(LEAVE_STATUS);
export const HolidayType = z.enum(HOLIDAY_TYPE);
export const OtpPurpose = z.enum(OTP_PURPOSE);

export type CompanyStatus = z.infer<typeof CompanyStatus>;
export type UserRole = z.infer<typeof UserRole>;
export type UserStatus = z.infer<typeof UserStatus>;
export type DayStatus = z.infer<typeof DayStatus>;
export type LiveStatus = z.infer<typeof LiveStatus>;
export type PunchType = z.infer<typeof PunchType>;
export type LeaveType = z.infer<typeof LeaveType>;
export type LeaveStatus = z.infer<typeof LeaveStatus>;
export type HolidayType = z.infer<typeof HolidayType>;
export type OtpPurpose = z.infer<typeof OtpPurpose>;

/**
 * Statuses that count toward present_days in the payroll engine (§5.1). Half days
 * appear here AND are subtracted a line later — that is why they are not paid twice.
 */
export const PRESENT_STATUSES: readonly DayStatus[] = ['present', 'half_day'];

/** Neither present nor absent: excluded from every payroll count (§5.5). */
export const NON_WORKING_STATUSES: readonly DayStatus[] = ['weekend', 'holiday'];

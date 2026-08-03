import { z } from 'zod';
import { IsoDate, Money, PeriodKey } from './common.js';
import { DayStatus, HolidayType } from '../enums.js';

/**
 * The period selector governs everything on the page and is persisted in the URL
 * query string, so a view is shareable (§8.3).
 */
export const PeriodQuery = z
  .object({
    mode: z.enum(['monthly', 'yearly', 'custom']).default('monthly'),
    period: PeriodKey.optional(),
    year: z.coerce.number().int().min(2000).max(2100).optional(),
    from: IsoDate.optional(),
    to: IsoDate.optional(),
  })
  .refine((q) => q.mode !== 'custom' || (q.from && q.to), {
    message: 'A custom period needs both a start and an end date.',
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    path: ['to'],
    message: 'The start date must not be after the end date.',
  });

/** Nine tiles, one query. Each is a button that opens a drawer listing its employees. */
export const DashboardKpis = z.object({
  totalEmployees: z.number().int().nonnegative(),
  present: z.number().int().nonnegative(),
  halfDay: z.number().int().nonnegative(),
  absent: z.number().int().nonnegative(),
  onLeave: z.number().int().nonnegative(),
  checkedIn: z.number().int().nonnegative(),
  checkedOut: z.number().int().nonnegative(),
  currentlyLive: z.number().int().nonnegative(),
  /** One day's earned wage summed across present + half-day. */
  todaysPayout: Money,
});

export const AttendanceMixPoint = z.object({
  date: IsoDate,
  present: z.number().int(),
  absent: z.number().int(),
  leave: z.number().int(),
  halfDay: z.number().int(),
  headcount: z.number().int(),
  /** Tooltip detail: the 2–3 most-affected departments for that day. */
  topAffectedDepartments: z.array(z.object({ name: z.string(), absent: z.number().int() })),
});

export const PayrollCompositionPoint = z.object({
  period: z.string(),
  salary: Money,
  pf: Money,
  allowance: Money,
  netPayable: Money,
  employeeCount: z.number().int(),
  /** Signed percentage change against the previous period; null for the first one. */
  changePercent: z.number().nullable(),
});

export const CalendarDay = z.object({
  date: IsoDate,
  dayStatus: DayStatus.nullable(),
  present: z.number().int(),
  absent: z.number().int(),
  leave: z.number().int(),
  halfDay: z.number().int(),
  holidayName: z.string().nullable(),
  holidayType: HolidayType.nullable(),
  isWeekOff: z.boolean(),
});

export const DashboardResponse = z.object({
  kpis: DashboardKpis,
  attendanceMix: z.array(AttendanceMixPoint),
  payrollComposition: z.array(PayrollCompositionPoint),
  calendar: z.array(CalendarDay),
});

export type PeriodQuery = z.infer<typeof PeriodQuery>;
export type DashboardKpis = z.infer<typeof DashboardKpis>;
export type CalendarDay = z.infer<typeof CalendarDay>;
export type DashboardResponse = z.infer<typeof DashboardResponse>;

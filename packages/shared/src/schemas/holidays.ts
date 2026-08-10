import { z } from 'zod';
import { HolidayType } from '../enums.js';
import { IsoDate } from './common.js';

/**
 * Company holidays — the days the office is shut.
 *
 * WHY THEY MATTER MORE THAN THEY LOOK. A holiday is not a display label: it is read by
 * `deriveDayStatus` before every other rule, by the markAbsent job before it writes a
 * single absence, and by the payroll engine when it counts paid non-working days. A
 * missing holiday is the §12.5 shape of bug — nothing raises, the whole company is
 * marked absent on a festival, and it surfaces as wrong salaries a month later
 * (see migration 0008, which was written after exactly that).
 *
 * Until now nothing could WRITE one outside the provisioning transaction. The table,
 * its RLS and every reader have been in place since 0001; this is the missing half.
 */

/**
 * `HolidayType` comes from enums.ts, which mirrors the `holiday_type` PostgreSQL enum —
 * not redeclared here. Two lists of the same three strings is how one of them ends up
 * accepting a value the column rejects.
 *
 * 'national' and 'regional' exist so an owner can tell a statutory day from one they
 * chose: every rule treats the three identically, and anybody reconciling a year
 * against a government list treats them very differently.
 */
export const HolidayUpsertRequest = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Give the holiday a name — it is printed on the calendar staff read.')
    .max(120),
  holidayType: HolidayType.default('company'),
  /**
   * Almost always true, and false is a real case: an unpaid shutdown day is shut but
   * not earned. Kept because the column has carried it since 0001 and a UI that cannot
   * express it would make the data unreachable rather than absent.
   */
  isPaid: z.boolean().default(true),
});

export const Holiday = z.object({
  id: z.string().uuid(),
  date: IsoDate,
  name: z.string(),
  holidayType: HolidayType,
  isPaid: z.boolean(),
  /**
   * How many attendance rows already exist on this date.
   *
   * Surfaced because adding a holiday is PROSPECTIVE for attendance and RETROSPECTIVE
   * for pay, which is a genuinely confusing pair: rows already written keep the status
   * they were derived with, while the payroll engine reads holidays live and will count
   * the day as paid non-working from now on. An owner adding a festival they forgot
   * needs to be told which of the two they are getting.
   */
  recordedDays: z.number().int().nonnegative(),
});


export type Holiday = z.infer<typeof Holiday>;
export type HolidayUpsertRequest = z.infer<typeof HolidayUpsertRequest>;

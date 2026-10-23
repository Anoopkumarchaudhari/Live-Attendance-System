import { z } from 'zod';
import { IsoDate, Money, Percent, PeriodKey, Uuid } from './common.js';

/**
 * Input to the payroll engine. The engine is a pure function — no I/O, no Date.now(),
 * no DB access — so everything it needs is in this object.
 */
export const PayrollInput = z.object({
  /** Actual calendar length: 31 for July, 28 or 29 for February. Not 30, not workdays. */
  daysInMonth: z.number().int().min(28).max(31),
  presentDays: z.number().min(0).max(31),
  halfDays: z.number().min(0).max(31),
  /** Already clamped to paid_leave_per_month by the caller. Earns a full day. */
  paidLeaveDays: z.number().min(0).max(31),
  /** NULL means "not configured", which is different from 0 and renders as an em dash. */
  monthlySalary: Money.nullable(),
  pfPercent: Percent,
  /** Flat monthly. Not prorated — decision recorded in formula_version. */
  allowance: Money,
  customAdditions: Money,
});

export const PayrollBreakdown = z.object({
  unitSalary: Money,
  fullDays: z.number(),
  grossEarned: Money,
  pfAmount: Money,
  allowance: Money,
  customAdditions: Money,
  /** Approved overtime, as minutes and as money. Optional: snapshots before 0039 have neither. */
  overtimeMinutes: z.number().int().min(0).optional(),
  overtimePay: Money.optional(),
  payable: Money,
  /** e.g. NEGATIVE_PAYABLE_CLAMPED, NO_SALARY_CONFIGURED. */
  warningFlags: z.array(z.string()),
  formulaVersion: z.number().int().positive(),
});

/**
 * A raise effective 16 July computes days 1–15 at the old rate and 16–31 at the new
 * one, so the engine works in segments rather than on a single salary figure (§5.4).
 */
export const CompensationSegment = z.object({
  effectiveFrom: IsoDate,
  effectiveTo: IsoDate,
  days: z.number().int().positive(),
  monthlySalary: Money.nullable(),
  pfPercent: Percent,
  allowance: Money,
});

/**
 * WHAT AN HOUR OF OVERTIME IS WORTH — see 0039.
 *
 * NULL is the default and means "by salary": derived on each overtime day from the
 * monthly salary — monthly ÷ days in that month ÷ hours in a full day. A figure here is
 * a flat price per hour that replaces the derivation. Zero is a real price (time off in
 * lieu, not money) and is not the same as unset, which is why this is nullable rather
 * than defaulted.
 */
export const OvertimeRate = Money.refine((s) => !s.startsWith('-'), 'A rate cannot be negative.');

export const CompensationRow = z.object({
  id: Uuid,
  userId: Uuid,
  monthlySalary: Money.nullable(),
  pfPercent: Percent,
  allowance: Money,
  overtimeRate: OvertimeRate.nullable(),
  customFields: z.array(
    z.object({
      label: z.string().trim().min(1).max(60),
      amount: Money,
      taxable: z.boolean(),
    }),
  ),
  effectiveFrom: IsoDate,
  note: z.string().nullable(),
  createdBy: Uuid.nullable(),
  createdAt: z.string(),
});

/**
 * Never an UPDATE. A salary change appends a row with a later effective_from
 * (invariant 5), which is what makes segment splitting possible at all.
 */
export const CompensationCreateRequest = z.object({
  monthlySalary: Money.nullable(),
  pfPercent: Percent,
  allowance: Money,
  /** Omitted or null: by salary. See OvertimeRate. */
  overtimeRate: OvertimeRate.nullable().optional(),
  customFields: CompensationRow.shape.customFields.default([]),
  effectiveFrom: IsoDate,
  note: z.string().trim().max(500).optional(),
});

export const PayrollSnapshot = z.object({
  userId: Uuid,
  period: PeriodKey,
  monthDays: z.number().int(),
  presentDays: z.number(),
  halfDays: z.number(),
  absentDays: z.number(),
  leaveDays: z.number(),
  paidLeaveDays: z.number(),
  fullDays: z.number(),
  grossEarned: Money,
  allowance: Money,
  customAdditions: Money,
  overtimeMinutes: z.number().int().min(0).optional(),
  overtimePay: Money.optional(),
  pfAmount: Money,
  /** Null when monthly_salary was never configured. Never 0 in that case. */
  payable: Money.nullable(),
  warningFlags: z.array(z.string()),
  formulaVersion: z.number().int(),
  breakdown: PayrollBreakdown,
  frozenAt: z.string(),
});

export type PayrollInput = z.infer<typeof PayrollInput>;
export type PayrollBreakdown = z.infer<typeof PayrollBreakdown>;
export type CompensationSegment = z.infer<typeof CompensationSegment>;
export type CompensationRow = z.infer<typeof CompensationRow>;
export type PayrollSnapshot = z.infer<typeof PayrollSnapshot>;

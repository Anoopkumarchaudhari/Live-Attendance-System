import { z } from 'zod';
import { Email, EmployeeCode, IsoDate, Money, Uuid } from './common.js';
import { LeaveStatus, LeaveType, UserStatus } from '../enums.js';

export const EmployeeSummary = z.object({
  id: Uuid,
  employeeCode: EmployeeCode.nullable(),
  name: z.string(),
  email: Email,
  department: z.string().nullable(),
  photoUrl: z.string().url().nullable(),
  status: UserStatus,
  joiningDate: IsoDate.nullable(),
  /** Null renders as a "Set" button, not as zero. */
  monthlySalary: Money.nullable(),
  payable: Money.nullable(),
});

export const PendingApproval = z.object({
  id: Uuid,
  name: z.string(),
  email: Email,
  photoUrl: z.string().url().nullable(),
  requestedAt: z.string(),
  addressState: z.string().nullable(),
  addressDistrict: z.string().nullable(),
  addressFull: z.string().nullable(),
});

export const ApproveEmployeeRequest = z.object({
  /** Defaults to current_date in the approval transaction when omitted. */
  joiningDate: IsoDate.optional(),
  department: z.string().trim().max(100).optional(),
});

export const RejectEmployeeRequest = z.object({
  reason: z.string().trim().min(3).max(500),
});

/**
 * Enrolling a face.
 *
 * The descriptor is the recognition CNN's output — a fixed-length embedding, not an
 * image. Length is bounded on both sides so a client cannot post a megabyte of floats,
 * and every value is finite so a NaN cannot poison the distance comparison into always
 * matching.
 *
 * `consent` is required and must be TRUE. A biometric template gathered without a
 * recorded agreement is one that cannot lawfully be kept, so the API refuses to store
 * one rather than leaving the question to the screen that called it.
 */
export const FaceEnrolRequest = z.object({
  descriptor: z
    // Every value finite: a NaN in the vector makes the distance comparison NaN, which
    // compares false against every threshold — or true, depending which way it is
    // written. Neither is a match, and neither is detectable later.
    .array(z.number().refine(Number.isFinite, 'Not a number.'))
    .min(64, 'That is not a face descriptor.')
    .max(2048, 'That is not a face descriptor.'),
  /** Where the captured photo was uploaded, so an owner can audit by eye. */
  photoKey: z.string().max(500).optional(),
  consent: z.literal(true, {
    error: 'Face attendance cannot be set up without your agreement.',
  }),
});

/**
 * What the device reports about a face check on a punch.
 *
 * Scores, deliberately, not a verdict. Verification runs on the device — the models
 * have to work with the database unreachable — so these are a client's claim. They are
 * recorded beside the photo as evidence for a disputed punch, never trusted as proof.
 */
export const FaceCheck = z.object({
  /**
   * The embedding read from the camera.
   *
   * Sent so the SERVER decides whose face it is. The alternative — the device
   * comparing locally and naming the person — would mean a punch could be recorded
   * against anyone a tampered client cared to name. A descriptor cannot be invented:
   * to be matched it has to genuinely resemble a template already enrolled.
   *
   * Optional only so a client that still matches locally keeps working; without it the
   * punch falls back to the signed-in user.
   */
  descriptor: z
    .array(z.number().refine(Number.isFinite, 'Not a number.'))
    .min(64)
    .max(2048)
    .optional(),
  /** What the device believed about its own match. Reported, never trusted. */
  similarity: z.number().min(0).max(1),
  liveness: z.number().min(0).max(1),
  antispoof: z.number().min(0).max(1),
});

/**
 * Moving somebody between teams after approval.
 *
 * Nullable AND optional: an empty string is how a form says "clear this", and the
 * route stores that as NULL so the roster's em dash means exactly one thing —
 * unassigned — rather than sometimes meaning an empty string.
 */
export const EmployeeDepartmentRequest = z.object({
  department: z.string().trim().max(100).nullable().optional(),
});

/**
 * Salary is never employee-editable — it is not in this schema at all.
 *
 * EVERY TEXT FIELD ACCEPTS AN EMPTY STRING, and that is not laxity. The profile form
 * is the only place these are entered now that the address has left signup, so it is
 * also the only place they can be TAKEN BACK — somebody who moves house and has not
 * decided on the new district has to be able to empty the box. A schema that only
 * accepts well-formed values gives you a field that can be set once and never undone,
 * which is the limitation the signup form shipped with. The route maps blank to NULL.
 */
export const EmployeeSelfUpdateRequest = z.object({
  phone: z
    .string()
    .trim()
    .regex(/^(\+?[0-9 ]{8,20})?$/, 'Enter a valid phone number.')
    .optional(),
  addressState: z.string().trim().max(100).optional(),
  addressDistrict: z.string().trim().max(100).optional(),
  addressFull: z.string().trim().max(500).optional(),
  photoKey: z.string().optional(),
});

export const LeaveRequestCreate = z
  .object({
    fromDate: IsoDate,
    toDate: IsoDate,
    leaveType: LeaveType.default('unpaid'),
    reason: z.string().trim().max(500).optional(),
  })
  .refine((r) => r.fromDate <= r.toDate, {
    path: ['toDate'],
    message: 'The end date must not be before the start date.',
  });

/**
 * Owner-only. The no_overlapping_leave exclusion constraint is what actually
 * prevents a concurrent double-approval — this schema only shapes the request.
 */
export const LeaveDecisionRequest = z.object({
  status: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(500).optional(),
});

export const LeaveRequestRow = z.object({
  id: Uuid,
  userId: Uuid,
  name: z.string(),
  fromDate: IsoDate,
  toDate: IsoDate,
  leaveType: LeaveType,
  status: LeaveStatus,
  reason: z.string().nullable(),
  decidedBy: z.string().nullable(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
  createdAt: z.string(),
});

/**
 * Asking to replace a face that is already enrolled.
 *
 * NO IMAGE TRAVELS WITH THIS. The owner is not approving a picture they have been
 * sent — they are opening a window in which the employee may capture a new one live,
 * on their own device, under the same liveness checks the first enrolment passed.
 * Accepting an image here would mean accepting a file the employee chose, and a file
 * is the one thing a live capture exists to rule out.
 */
export const PhotoChangeRequestCreate = z.object({
  reason: z.string().trim().max(500).optional(),
});

/** Owner-only. Mirrors LeaveDecisionRequest — same job, same shape, same words. */
export const PhotoChangeDecisionRequest = z.object({
  status: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(500).optional(),
});

export const PhotoChangeStatus = z.enum(['pending', 'approved', 'rejected', 'used']);

export const PhotoChangeRequestRow = z.object({
  id: Uuid,
  userId: Uuid,
  name: z.string(),
  employeeCode: EmployeeCode.nullable(),
  department: z.string().nullable(),
  /** The photo being replaced, so the decision is made looking at it. */
  photoUrl: z.string().url().nullable(),
  status: PhotoChangeStatus,
  reason: z.string().nullable(),
  decidedByName: z.string().nullable(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
  usedAt: z.string().nullable(),
  createdAt: z.string(),
});

export type EmployeeSummary = z.infer<typeof EmployeeSummary>;
export type PhotoChangeRequestCreate = z.infer<typeof PhotoChangeRequestCreate>;
export type PhotoChangeDecisionRequest = z.infer<typeof PhotoChangeDecisionRequest>;
export type PhotoChangeRequestRow = z.infer<typeof PhotoChangeRequestRow>;
export type PendingApproval = z.infer<typeof PendingApproval>;
export type EmployeeDepartmentRequest = z.infer<typeof EmployeeDepartmentRequest>;
export type FaceEnrolRequest = z.infer<typeof FaceEnrolRequest>;
export type FaceCheck = z.infer<typeof FaceCheck>;
export type LeaveRequestCreate = z.infer<typeof LeaveRequestCreate>;
export type LeaveRequestRow = z.infer<typeof LeaveRequestRow>;

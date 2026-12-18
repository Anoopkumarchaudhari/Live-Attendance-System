import { z } from 'zod';
import { CompanyCode, Email, Gstin, JoinPassword, Password } from './common.js';

const AddressFields = z.object({
  addressLine1: z.string().trim().max(200).optional(),
  addressLine2: z.string().trim().max(200).optional(),
  addressCity: z.string().trim().max(100).optional(),
  addressState: z.string().trim().max(100).optional(),
  addressPincode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'An Indian PIN code is 6 digits.')
    .optional(),
  addressCountry: z.string().trim().max(100).default('IN'),
});

const withMatchingPasswords = <T extends z.ZodTypeAny>(schema: T) =>
  schema.superRefine((v, ctx) => {
    const value = v as { password?: string; confirmPassword?: string };
    if (value.password !== value.confirmPassword) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirmPassword'],
        message: 'The two passwords do not match.',
      });
    }
  });

/** Step 1 of 4. v1's fifth step — paste a MongoDB URI — is gone with the architecture. */
export const OwnerDetailsRequest = withMatchingPasswords(
  AddressFields.extend({
    companyName: z.string().trim().min(2).max(200),
    ownerName: z.string().trim().min(2).max(120),
    email: Email,
    password: Password,
    confirmPassword: z.string(),
    gstin: Gstin.optional(),
    organizationSize: z.coerce.number().int().positive().max(100_000).default(5),
  }),
);

export const OwnerDetailsResponse = z.object({
  /** 30-minute onboarding token, carried in the body between wizard steps. */
  onboardingToken: z.string(),
  step: z.number().int().min(1).max(4),
});

/**
 * Step 3, review-and-edit. Changing the email invalidates OTP verification and sends
 * the wizard back to step 2 — `emailChanged` is how the client knows to go back.
 */
export const OwnerReviewResponse = OwnerDetailsResponse.extend({
  emailChanged: z.boolean(),
});

export const OwnerCompleteRequest = z.object({
  onboardingToken: z.string(),
});

/** Step 4. The company code is shown large, with a copy button and a QR. */
export const OwnerCompleteResponse = z.object({
  companyCode: CompanyCode,
  companyName: z.string(),
  /** The owner takes the base code: prefix GFD + start 1000 -> GFD1000. */
  ownerEmployeeCode: z.string(),
  accessToken: z.string(),
});

export const EmployeeDetailsRequest = withMatchingPasswords(
  z.object({
    name: z.string().trim().min(2).max(120),
    email: Email,
    password: Password,
    confirmPassword: z.string(),
    /**
     * Optional, and CLAUDE.md §"What to Ask" recommends dropping the field entirely:
     * it serves no attendance purpose and materially increases DPDP exposure.
     */
    aadhaar: z
      .string()
      .regex(/^\d{12}$/, 'An Aadhaar number is 12 digits.')
      .optional(),
    /**
     * ADDRESS IS NO LONGER ASKED FOR AT SIGNUP, and these stay only so an older client
     * that still sends them is accepted rather than rejected.
     *
     * It moved to the profile page, where an employee edits it through
     * `EmployeeSelfUpdateRequest`. The reason is drop-off: an address is three more
     * controls in front of somebody who is trying to reach their employer's approval
     * queue, and it is worth nothing until they are approved. Nothing in attendance
     * reads it, so nothing is blocked by its absence.
     *
     * `.optional()` rather than deleted: the API is deployed ahead of the web app and
     * a phone with the previous bundle cached will keep posting all three for a while.
     */
    addressState: z.string().trim().max(100).optional(),
    addressDistrict: z.string().trim().max(100).optional(),
    addressFull: z.string().trim().max(500).optional(),
  }),
);

/** Step 3: resolves the company, inserts the user as 'pending', emails the owner. */
export const EmployeeJoinRequest = z.object({
  onboardingToken: z.string(),
  companyEmail: Email,
  companyCode: CompanyCode,
});

/**
 * Joining by QR code (0042): the whole form, in one request. The company comes from the
 * token in the link the QR opened, so there is no code or employer email to type.
 */
export const QrJoinToken = z
  .string()
  .regex(/^[A-Za-z0-9_-]{20,64}$/, 'This join link is not valid.');

export const QrJoinRequest = withMatchingPasswords(
  z.object({
    name: z.string().trim().min(2, 'Enter your full name.').max(120),
    email: Email,
    password: JoinPassword,
    confirmPassword: z.string(),
  }),
);

export const EmployeeJoinResponse = z.object({
  companyName: z.string(),
  requestedAt: z.string(),
  status: z.literal('pending'),
});

export type OwnerDetailsRequest = z.infer<typeof OwnerDetailsRequest>;
export type OwnerCompleteResponse = z.infer<typeof OwnerCompleteResponse>;
export type EmployeeDetailsRequest = z.infer<typeof EmployeeDetailsRequest>;
export type EmployeeJoinRequest = z.infer<typeof EmployeeJoinRequest>;
export type QrJoinRequest = z.infer<typeof QrJoinRequest>;

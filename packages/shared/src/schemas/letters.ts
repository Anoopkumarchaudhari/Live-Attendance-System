import { z } from 'zod';

/**
 * Letters the company issues to its own staff — an offer letter when somebody joins, a
 * leaving letter when they go.
 *
 * TWO THINGS ARE KEPT, AND THEY ARE DELIBERATELY SEPARATE.
 *
 *   The WORDING is the owner's: the letterhead details, the pages, what each page says and
 *   who signs it. It is stored per company and per kind, and edited as often as they like.
 *
 *   The DESIGN is ours: ten fixed layouts, numbered. A company picks one; it cannot change
 *   one. That is the whole of what `design` is — an index into a list the web app draws —
 *   which is why it is a number here rather than a blob of styling somebody could save a
 *   broken version of.
 *
 * NO LETTER IS STORED. A finished letter is printed by the browser, exactly as a payslip
 * is: the wording above, filled with one employee's record at the moment it is made.
 */

export const LETTER_KINDS = ['offer', 'leaving'] as const;
export const LetterKind = z.enum(LETTER_KINDS);

/** How many designs there are. Mirrors the CHECK on letter_templates.design in 0029. */
export const LETTER_DESIGN_COUNT = 10;
export const LetterDesign = z.number().int().min(1).max(LETTER_DESIGN_COUNT);

/**
 * Who signs a page.
 *
 * Per PAGE rather than per letter, because the two halves of a letter are signed by
 * different people: the offer itself by the company, the acceptance under it by the person
 * accepting. 'none' is a continuation page — terms that run on and are signed at the end.
 */
export const LETTER_SIGNERS = ['owner', 'employee', 'both', 'none'] as const;
export const LetterSigner = z.enum(LETTER_SIGNERS);

export const LETTER_LIMITS = {
  pages: 10,
  fieldsPerPage: 20,
  heading: 120,
  body: 6000,
  fieldLabel: 60,
  fieldValue: 300,
} as const;

/** One extra labelled line on a page — "Designation: Site Supervisor". */
export const LetterField = z.object({
  label: z.string().trim().min(1, 'Give the field a name.').max(LETTER_LIMITS.fieldLabel),
  /** May be blank: a blank value is asked for when a letter is made. */
  value: z.string().trim().max(LETTER_LIMITS.fieldValue),
});

export const LetterPage = z
  .object({
    heading: z.string().trim().max(LETTER_LIMITS.heading),
    /** Line breaks are the formatting, so only the ends are trimmed. */
    body: z.string().trim().max(LETTER_LIMITS.body),
    signer: LetterSigner,
    fields: z.array(LetterField).max(LETTER_LIMITS.fieldsPerPage).default([]),
  })
  .refine((page) => page.heading !== '' || page.body !== '' || page.fields.length > 0, {
    message: 'A page needs a heading, some text or a field.',
  });

/**
 * What the top of the page says.
 *
 * FILLED FROM THE PROFILE, THEN THE OWNER'S TO CHANGE. A letter often carries a registered
 * name and office that differ from what the console calls the company, so these are a copy
 * that can be edited rather than a live read. The logo is not here: there is one logo, it
 * lives on the profile, and a second upload would be a second mark to keep in step.
 */
export const LetterLetterhead = z.object({
  companyName: z.string().trim().min(1, 'The letter needs a company name.').max(120),
  address: z.string().trim().max(400),
  phone: z.string().trim().max(40),
  email: z.string().trim().max(120),
  website: z.string().trim().max(120),
  /** GSTIN, CIN or any other registration line the company prints. */
  registration: z.string().trim().max(120),
});

export const LetterTemplateRequest = z.object({
  design: LetterDesign,
  letterhead: LetterLetterhead,
  pages: z
    .array(LetterPage)
    .min(1, 'A letter needs at least one page.')
    .max(LETTER_LIMITS.pages),
});

/** Choosing one of the ten. The wording is untouched. */
export const LetterDesignRequest = z.object({ design: LetterDesign });

/**
 * The owner's signature and the company stamp, and the name printed under them.
 *
 * KEYS, NOT IMAGES — the bytes went straight to storage (invariant 9). PARTIAL BY KEY, the
 * same contract as the company address: a key that is absent leaves its column alone, and
 * `null` clears it, which is the only way a stamp can ever be taken off again.
 */
export const LetterSigningRequest = z.object({
  signatureKey: z.string().min(1).max(300).nullable().optional(),
  stampKey: z.string().min(1).max(300).nullable().optional(),
  signatoryName: z.string().trim().max(80).nullable().optional(),
  signatoryTitle: z.string().trim().max(80).nullable().optional(),
});

export type LetterKind = z.infer<typeof LetterKind>;
export type LetterSigner = z.infer<typeof LetterSigner>;
export type LetterField = z.infer<typeof LetterField>;
export type LetterPage = z.infer<typeof LetterPage>;
export type LetterLetterhead = z.infer<typeof LetterLetterhead>;
export type LetterTemplateRequest = z.infer<typeof LetterTemplateRequest>;
export type LetterDesignRequest = z.infer<typeof LetterDesignRequest>;
export type LetterSigningRequest = z.infer<typeof LetterSigningRequest>;

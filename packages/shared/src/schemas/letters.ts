import { z } from 'zod';
import { Uuid } from './common.js';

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

/**
 * One page of a letter WITH ITS BLANKS FILLED — what is saved, as opposed to `LetterPage`,
 * which is what is designed.
 *
 * The difference is the whole of what saving means. A designed page says "Dear
 * {{employee_name}}"; a saved one says "Dear Rohit Kumar", and goes on saying it whatever
 * happens to the template or to Rohit's record afterwards. The text arrives already
 * divided into paragraphs, because that is the form the document is drawn from and a
 * saved letter is redrawn exactly as it was.
 */
export const SavedLetterPage = z.object({
  heading: z
    .string()
    .trim()
    .max(LETTER_LIMITS.heading + 300),
  paragraphs: z.array(z.string().max(LETTER_LIMITS.body * 2)).max(400),
  fields: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(LETTER_LIMITS.fieldLabel),
        // Wider than a designed value: this one has had its blanks replaced, and a
        // responsibility or an address is longer than the `{{blank}}` that stood for it.
        value: z.string().trim().max(2000),
      }),
    )
    .max(LETTER_LIMITS.fieldsPerPage + 20),
  signer: LetterSigner,
});

/**
 * Saving a letter that has been made for one employee.
 *
 * THE BROWSER SENDS THE FINISHED LETTER, not the ingredients. The blanks were filled on
 * the owner's screen — from the record, and from what they typed over it for this person —
 * and the owner approved what they saw. Sending the template and the values for the server
 * to combine again would be a second implementation of the filling, and the one thing a
 * saved letter must never do is differ from the one that was printed.
 *
 * What the server does NOT take on trust is who it is for: `employeeId` is checked against
 * this company's roster, and the name stored beside the letter is read from that row
 * rather than from the request.
 */
export const SavedLetterRequest = z.object({
  employeeId: Uuid,
  design: LetterDesign,
  letterhead: LetterLetterhead,
  pages: z
    .array(SavedLetterPage)
    .min(1, 'A letter needs at least one page.')
    // The designed limit, plus the fields a letter can gain while it is being made.
    .max(LETTER_LIMITS.pages),
  signatoryName: z.string().trim().max(80),
  signatoryTitle: z.string().trim().max(80),
});

/**
 * Correcting a letter that has already been saved.
 *
 * ONLY WHAT THE LETTER SAYS: its pages and the name under the owner's signature. Not who
 * it is for, not its letterhead, not its design — changing any of those makes it a
 * different letter, and a different letter is made on the Make screen and saved as its
 * own row, leaving this one as the record of what was first written.
 */
export const SavedLetterEditRequest = z.object({
  pages: z
    .array(SavedLetterPage)
    .min(1, 'A letter needs at least one page.')
    .max(LETTER_LIMITS.pages),
  signatoryName: z.string().trim().max(80),
  signatoryTitle: z.string().trim().max(80),
});

export type SavedLetterEditRequest = z.infer<typeof SavedLetterEditRequest>;
export type SavedLetterPage = z.infer<typeof SavedLetterPage>;
export type SavedLetterRequest = z.infer<typeof SavedLetterRequest>;
export type LetterKind = z.infer<typeof LetterKind>;
export type LetterSigner = z.infer<typeof LetterSigner>;
export type LetterField = z.infer<typeof LetterField>;
export type LetterPage = z.infer<typeof LetterPage>;
export type LetterLetterhead = z.infer<typeof LetterLetterhead>;
export type LetterTemplateRequest = z.infer<typeof LetterTemplateRequest>;
export type LetterDesignRequest = z.infer<typeof LetterDesignRequest>;
export type LetterSigningRequest = z.infer<typeof LetterSigningRequest>;

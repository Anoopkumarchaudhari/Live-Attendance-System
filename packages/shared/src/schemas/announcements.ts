import { z } from 'zod';
import { AnnouncementAudience } from '../enums.js';
import { IsoDate, Uuid } from './common.js';

/**
 * The noticeboard — what the company said, to whom, and who has read it.
 *
 * WHAT MAKES IT MORE THAN A LIST OF STRINGS is the receipt: every notice carries the
 * count of people who have opened it, and the owner's screen prints "seen by 7 of 12".
 * That is the first question anybody asks after posting one, and a board that cannot
 * answer it is used twice and then abandoned.
 *
 * The write side is owner-only and the receipt side is reader-only, enforced by RLS
 * rather than by these schemas — see 0018's `self_marks`, which is what stops an owner
 * manufacturing evidence that everybody was told.
 */

export const AnnouncementUpsertRequest = z
  .object({
    title: z
      .string()
      .trim()
      .min(3, 'Give the notification a title — it is the only part some people will read.')
      .max(120),
    body: z
      .string()
      .trim()
      .min(3, 'Say what the notification is about.')
      .max(4000),

    /**
     * Everyone, or a named list. Defaulted to 'everyone' because that is what almost
     * every notice is, and because the alternative — making an owner tick twelve boxes
     * to tell the company the office is shut — is how a feature stops being used.
     */
    audience: AnnouncementAudience.default('everyone'),
    /**
     * Ignored unless `audience` is 'chosen'. Refused when empty in that case: a notice
     * addressed to nobody is invisible to everybody, and the owner would have no way to
     * tell that from one nobody has got round to reading.
     */
    recipientIds: z.array(Uuid).max(500).default([]),

    /**
     * URGENT TAKES THE STRIP across the top of every console screen; everything else
     * waits on the board. It is deliberately a boolean and deliberately not the default
     * — a banner that is always populated is one people stop seeing, which costs the
     * genuinely urgent notice the attention it was flagged for.
     */
    urgent: z.boolean().default(false),

    /**
     * The window, in the company's calendar. `startsOn` defaults to today at the route,
     * where the company's timezone is known — a browser cannot be trusted to say what
     * day it is for an office in another zone.
     */
    startsOn: IsoDate.optional(),
    endsOn: IsoDate.optional(),
  })
  /*
   * Checked here rather than only in the database, so the message names the field
   * instead of arriving as a constraint violation. The CHECK on the table is still the
   * control — this is the sentence a person reads.
   */
  .refine((value) => !value.startsOn || !value.endsOn || value.endsOn >= value.startsOn, {
    message: 'The notification cannot stop before it starts.',
    path: ['endsOn'],
  })
  .refine((value) => value.audience !== 'chosen' || value.recipientIds.length > 0, {
    message: 'Choose at least one person, or send it to everyone.',
    path: ['recipientIds'],
  });

export const Announcement = z.object({
  id: Uuid,
  title: z.string(),
  body: z.string(),
  audience: AnnouncementAudience,
  urgent: z.boolean(),
  startsOn: IsoDate,
  endsOn: IsoDate,
  writtenBy: z.string(),
  updatedAt: z.string(),
});

export type AnnouncementUpsertRequest = z.infer<typeof AnnouncementUpsertRequest>;
export type Announcement = z.infer<typeof Announcement>;

/**
 * Giving an award for a month.
 *
 * `month` is 'YYYY-MM' rather than a date, because that is the unit the award is in —
 * the column stores the first of the month and a CHECK constraint enforces it, so a
 * request carrying the 14th could only ever mean one thing anyway.
 *
 * `score` is the figure the owner was looking at when they decided. It is stored beside
 * the award and never recomputed: the leaderboard is derived and will drift as
 * corrections land, and a decision has to be readable in its own context afterwards.
 */
export const AwardCreateRequest = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, 'A month, as YYYY-MM.'),
  userId: Uuid,
  title: z.string().trim().min(2).max(80).default('Employee of the month'),
  note: z.string().trim().max(500).optional(),
  score: z.number().min(0).max(100).optional(),
});

export type AwardCreateRequest = z.infer<typeof AwardCreateRequest>;

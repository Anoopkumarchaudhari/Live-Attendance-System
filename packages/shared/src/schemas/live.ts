import { z } from 'zod';

/**
 * The live channel — what the API tells an open console the moment something changes.
 *
 * A SIGNAL, NEVER THE DATA. A message on this channel says "what you are showing under
 * this heading is out of date" and nothing else: no name, no date, no count. The console
 * answers by re-reading through the ordinary authenticated routes, so every row that
 * reaches a screen has still passed the same RLS policies it always did. That is what
 * lets this stay a few dozen lines instead of becoming a second, weaker copy of every
 * read route — and it means a stream somebody should no longer be holding leaks the
 * timing of an event and nothing about it.
 *
 * ONE ENTRY PER THING A SCREEN WAITS ON, not per event. Three different requests land in
 * the owner's queue and all three are `requests`, because the question a page asks is
 * "has my list changed", not "which route changed it".
 *
 *   requests    the owner's queue: somebody asked to join, for leave, or to change a photo
 *   notices     the bell and the strip: a notice, a holiday, an alert the system raised
 *   attendance  a day somebody is waiting on: a leaving time asked for, given, or decided
 *   leave       the caller's own leave was decided
 *   account     the caller's own request to join was decided
 *   profile     the caller's own photo request was decided
 */
export const LIVE_TOPIC = [
  'requests',
  'notices',
  'attendance',
  'leave',
  'account',
  'profile',
] as const;

export const LiveTopic = z.enum(LIVE_TOPIC);
export type LiveTopic = z.infer<typeof LiveTopic>;

/**
 * What arrives in the browser, one per server-sent event.
 *
 * `spreadMs` is how long the console should take to react, chosen by the server from how
 * many people it just told. One owner hearing about one leave request re-reads at once; a
 * notice to five thousand staff must not become five thousand identical requests in the
 * same second, so each of them waits a random part of this window first.
 *
 * `resync` carries no topic: the server lost its own feed for a moment and cannot say what
 * was missed, so everything on screen is re-read.
 */
export const LiveSignal = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('change'),
    topic: LiveTopic,
    spreadMs: z.number().int().min(0).max(60_000),
  }),
  z.object({
    type: z.literal('resync'),
    spreadMs: z.number().int().min(0).max(60_000),
  }),
]);
export type LiveSignal = z.infer<typeof LiveSignal>;

import { z } from 'zod';
import { IsoDate, Money, Uuid } from './common.js';

/**
 * Subscriptions (0036) — the services the company pays for, the login that manages each,
 * and the day each runs out.
 *
 * Owner-only, at the route (the area is not in DELEGATE_AREAS) and at the policy. The rows
 * carry working logins to the company's own accounts.
 *
 * THE FORM SENDS WHAT IT HAS. Every optional text field accepts a blank and stores NULL, so
 * a field somebody cleared and a field nobody touched end in the same place — there is no
 * third "empty string" state for the list to render as a blank that looks like data.
 */

/**
 * How it is paid for — mirrors the CHECK on subscriptions.billing_cycle (0037).
 *
 * The first two are UNITS, counted by `billingInterval`: monthly + 3 is every quarter,
 * yearly + 2 is every two years. The last two have no term — one is bought outright, the
 * other billed by usage — and their interval is always 1.
 */
export const SUBSCRIPTION_CYCLES = ['monthly', 'yearly', 'one_time', 'pay_per_use'] as const;
export const SubscriptionCycle = z.enum(SUBSCRIPTION_CYCLES);
export type SubscriptionCycle = z.infer<typeof SubscriptionCycle>;

/** The most months, or years, one billing period may be. Mirrors the CHECK in 0037. */
export const SUBSCRIPTION_INTERVAL_MAX = 99;

/** Whether this cycle has a term — and so a count, a next expiry and a yearly cost. */
export function isRecurringCycle(cycle: SubscriptionCycle): cycle is 'monthly' | 'yearly' {
  return cycle === 'monthly' || cycle === 'yearly';
}

/** How many months one billing period lasts, or null when it has no term. */
export function cycleMonths(cycle: SubscriptionCycle, interval: number): number | null {
  if (cycle === 'monthly') return interval;
  if (cycle === 'yearly') return interval * 12;
  return null;
}

/** Mirrors the length CHECKs in 0036. */
export const SUBSCRIPTION_LIMITS = {
  name: 120,
  provider: 120,
  url: 2000,
  username: 200,
  password: 500,
  notes: 2000,
  renewalNotes: 500,
} as const;

/**
 * How close an expiry has to be before the subscription is shown as running out.
 *
 * A month, because the slow renewals are the ones that matter: a domain transfer, a
 * purchase order that needs a second signature, a card that has to be topped up. Seven
 * days' warning is enough to notice and not enough to act.
 */
export const SUBSCRIPTION_DUE_SOON_DAYS = 30;

const blankToNull = (value: string | null | undefined) => (value ? value : null);

const OptionalText = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} can be at most ${max} characters.`)
    .nullish()
    .transform(blankToNull);

const OptionalDate = z
  .union([z.literal(''), IsoDate])
  .nullish()
  .transform(blankToNull);

/**
 * A price, or nothing. "1,499" is how people in India write fifteen hundred, so the
 * separators are taken out rather than refused — the amount is not in doubt.
 */
const OptionalPrice = z
  .string()
  .trim()
  .nullish()
  .transform((value) => (value ? value.replace(/[,\s]/g, '') : null))
  .pipe(
    Money.refine((value) => !value.startsWith('-'), 'A price cannot be negative.').nullable(),
  );

/**
 * Where to sign in or renew — always an http(s) link by the time it is stored.
 *
 * "netflix.com/account" is what people type, so a bare address gets https:// in front of
 * it. Anything that names some OTHER scheme is refused rather than repaired: the console
 * renders this as a link, and `javascript:` in an href is script that runs on the owner's
 * click. The database CHECK says the same, for anything that writes around this.
 *
 * "Names a scheme" is a word and a colon NOT followed by a digit, so "localhost:8080" and
 * "portal.example.com:8443/login" are read as addresses with a port, not as schemes.
 */
export const SubscriptionUrl = z
  .string()
  .trim()
  .nullish()
  .transform((value, ctx) => {
    if (!value) return null;

    const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(value);
    let url: URL;
    try {
      url = new URL(hasScheme ? value : `https://${value}`);
    } catch {
      ctx.addIssue({
        code: 'custom',
        message: 'Enter a web address, like netflix.com/account.',
      });
      return z.NEVER;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      ctx.addIssue({
        code: 'custom',
        message: 'Only a web address (starting http:// or https://) can be saved here.',
      });
      return z.NEVER;
    }
    const href = url.toString();
    if (href.length > SUBSCRIPTION_LIMITS.url) {
      ctx.addIssue({ code: 'custom', message: 'That web address is too long to save.' });
      return z.NEVER;
    }
    return href;
  });

/** ISO 4217 — three capital letters. The console offers a short list; any code is kept. */
export const CurrencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'A currency is a three-letter code, like INR or USD.');

/**
 * Adding one and editing one.
 *
 * ONE SCHEMA FOR BOTH, AND AN EDIT REPLACES EVERYTHING — except the password. The form
 * always has every other field in hand, so it sends them all; it does NOT have the
 * password, which is never sent to the browser unless somebody asks to see it. So:
 *
 *   password absent    keep whatever is saved (an edit that did not touch it)
 *   password null      remove the saved one
 *   password "…"       save this one instead
 *
 * Not trimmed. A password with a space at the end is a different password.
 */
export const SubscriptionUpsertRequest = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Give it a name — "Google Workspace", "Website domain".')
      .max(SUBSCRIPTION_LIMITS.name),
    provider: OptionalText(SUBSCRIPTION_LIMITS.provider, 'The provider'),
    loginUrl: SubscriptionUrl,
    username: OptionalText(SUBSCRIPTION_LIMITS.username, 'The username'),
    password: z
      .string()
      .min(1)
      .max(SUBSCRIPTION_LIMITS.password, 'That password is too long to save.')
      .nullable()
      .optional(),
    price: OptionalPrice,
    currency: CurrencyCode.default('INR'),
    billingCycle: SubscriptionCycle.default('yearly'),
    /**
     * Every HOW MANY months or years — 2 with 'monthly' is every two months. Coerced, so
     * the "2" a text box holds is accepted as the number it is. Ignored, and stored as 1,
     * for a cycle with no term; see the transform below.
     */
    billingInterval: z.coerce
      .number()
      .int('Use a whole number of months or years.')
      .min(
        1,
        `Enter how often it is billed — a whole number from 1 to ${SUBSCRIPTION_INTERVAL_MAX}.`,
      )
      .max(
        SUBSCRIPTION_INTERVAL_MAX,
        `Enter how often it is billed — a whole number from 1 to ${SUBSCRIPTION_INTERVAL_MAX}.`,
      )
      .default(1),
    purchaseDate: OptionalDate,
    expiryDate: OptionalDate,
    autoRenew: z.boolean().default(false),
    notes: OptionalText(SUBSCRIPTION_LIMITS.notes, 'Notes'),
  })
  .superRefine((body, ctx) => {
    // ISO dates compare correctly as strings.
    if (body.purchaseDate && body.expiryDate && body.expiryDate < body.purchaseDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['expiryDate'],
        message: 'The expiry date cannot be before the purchase date.',
      });
    }
  })
  /*
   * "Every 5" means nothing for a one-time purchase or for pay-per-use. A form that kept
   * the box's last value after the cycle was switched would otherwise store it, and the
   * table refuses that combination outright.
   */
  .transform((body) =>
    isRecurringCycle(body.billingCycle) ? body : { ...body, billingInterval: 1 },
  );

/**
 * Recording a renewal: the day it was paid for and the date it is now paid up until.
 *
 * The price is what THIS renewal cost. When given, it also becomes the subscription's
 * price, because the last thing paid is the best guess at the next.
 */
export const SubscriptionRenewRequest = z
  .object({
    renewedOn: IsoDate,
    newExpiry: IsoDate,
    price: OptionalPrice,
    notes: OptionalText(SUBSCRIPTION_LIMITS.renewalNotes, 'The note'),
  })
  .refine((body) => body.newExpiry > body.renewedOn, {
    path: ['newExpiry'],
    message: 'The new expiry date has to be after the day it was renewed.',
  });

export const Subscription = z.object({
  id: Uuid,
  name: z.string(),
  provider: z.string().nullable(),
  loginUrl: z.string().nullable(),
  username: z.string().nullable(),
  /** Whether one is saved. The password itself comes only from the reveal route. */
  hasPassword: z.boolean(),
  price: z.string().nullable(),
  currency: z.string(),
  billingCycle: SubscriptionCycle,
  /** Every how many months or years. Always 1 for one_time and pay_per_use. */
  billingInterval: z.number().int().min(1),
  purchaseDate: IsoDate.nullable(),
  expiryDate: IsoDate.nullable(),
  /** From the company's today. Negative once it has run out; null with no expiry. */
  daysLeft: z.number().int().nullable(),
  autoRenew: z.boolean(),
  notes: z.string().nullable(),
  lastRenewedOn: IsoDate.nullable(),
  renewalCount: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string().nullable(),
});

export const SubscriptionRenewal = z.object({
  id: Uuid,
  renewedOn: IsoDate,
  previousExpiry: IsoDate.nullable(),
  newExpiry: IsoDate,
  price: z.string().nullable(),
  currency: z.string(),
  notes: z.string().nullable(),
  /** Who recorded it, by name as it is now. Null if that account has since gone. */
  renewedBy: z.string().nullable(),
  createdAt: z.string(),
});

export type Subscription = z.infer<typeof Subscription>;
export type SubscriptionRenewal = z.infer<typeof SubscriptionRenewal>;
export type SubscriptionUpsertRequest = z.infer<typeof SubscriptionUpsertRequest>;
export type SubscriptionRenewRequest = z.infer<typeof SubscriptionRenewRequest>;

/**
 * One billing period on from a date: '2026-01-31' + 1 month is '2026-02-28', not 3 March,
 * and '2024-02-29' + 1 year is '2025-02-28'. Null for a cycle with no term.
 *
 * Calendar arithmetic on the date's own digits, never through an instant — a Date built
 * from local midnight is the classic way to land on the 30th in a UTC+5:30 browser.
 */
export function addCycle(
  isoDate: string,
  cycle: SubscriptionCycle,
  interval: number,
): string | null {
  const months = cycleMonths(cycle, interval);
  if (months === null) return null;

  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7)) - 1 + months;
  const day = Number(isoDate.slice(8, 10));

  const targetYear = year + Math.floor(month / 12);
  const targetMonth = month % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();

  const pad = (n: number) => String(n).padStart(2, '0');
  return `${targetYear}-${pad(targetMonth + 1)}-${pad(Math.min(day, lastDay))}`;
}

/**
 * What a renewal made today would most likely run until — the form's starting value.
 *
 * From the CURRENT EXPIRY while it is still in force: renewing early does not give away
 * the days already paid for. From TODAY once it has lapsed, because almost every provider
 * starts the new term when the money arrives. Somebody whose provider backdates can
 * change the date; this is a suggestion, not a rule.
 */
export function suggestedRenewalExpiry(
  expiryDate: string | null,
  cycle: SubscriptionCycle,
  interval: number,
  today: string,
): string | null {
  const from = expiryDate && expiryDate >= today ? expiryDate : today;
  return addCycle(from, cycle, interval);
}

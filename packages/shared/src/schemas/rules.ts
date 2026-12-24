import { z } from 'zod';
import { Money, Percent, TimeOfDay, Uuid } from './common.js';

/** 0 = Sunday … 6 = Saturday, matching attendance_rules.week_off_days smallint[]. */
export const WeekDay = z.number().int().min(0).max(6);

export const GeofenceSchema = z.object({
  label: z.string().trim().max(200).nullable(),
  lat: z.number().min(-90).max(90).nullable(),
  lng: z.number().min(-180).max(180).nullable(),
  /**
   * Default 10 m, as specified by the product owner.
   *
   * Worth knowing what that buys: phone GPS lands within 5–20 m, so a 10 m fence is
   * the same order as its own measurement error. It is safe here only because
   * `strict` defaults to false — an out-of-fence punch is RECORDED AND FLAGGED, not
   * refused, so ordinary GPS drift cannot stop somebody starting work. Turning strict
   * on at this radius will reject legitimate punches; raise the radius first.
   */
  radiusM: z.number().int().min(10).max(5000).default(10),
  /** Default false: flag-and-allow rather than hard rejection. */
  strict: z.boolean().default(false),
});

/**
 * How a punch is proved — the owner's choice, one of two.
 *
 *   'face'     Face match AND geofence. The camera opens, the embedding is compared
 *              server-side against the person's own enrolled template, and a
 *              check-in leaves a photograph behind.
 *   'location' Geofence only. One tap on Check In / Check Out, no camera, no model
 *              download, no template lookup.
 *
 * STATED PLAINLY, because choosing it is a real decision: in 'location' mode the
 * session is the whole of the identity. Anybody holding an employee's password can
 * mark them present from their own phone, standing inside the fence. The geofence
 * still binds a punch to a place; nothing binds it to a person. Punches recorded this
 * way carry `face_verified = NULL` — never `true` — so a day recorded without a face
 * can always be told apart from one that passed the check.
 *
 * Not stored as an enum column: the database has carried `require_face_punch boolean`
 * since 0011, and this is that boolean read as the question it actually answers.
 */
export const AttendanceMode = z.enum(['face', 'location', 'qr']);

/** Which of the three ways a punch is proved a set of ticks amounts to. */
export function attendanceModeOf(requireFacePunch: boolean, requireQrPunch = false): AttendanceMode {
  if (requireQrPunch) return 'qr';
  return requireFacePunch ? 'face' : 'location';
}

/**
 * THE ATTENDANCE CHECK AS THREE TICK BOXES (0040).
 *
 *   Face       the employee's own phone matches them against their profile photo.
 *   Location   the punch — or the scanner — has to be inside the office area.
 *   Card scan  attendance is recorded by holding the ID card up to the console's camera
 *              at the gate; the employee's own Check In button goes away.
 *
 * Face and Card scan are two answers to the same question — "is this the person" — and
 * are never both required. Location is a constraint laid over either, or stands alone.
 *
 * `phoneWithCard` (0044) turns Card scan from "the only way" into "one of two ways": the
 * card at the gate, OR the employee's own Check In, checked by Face and/or Location. As
 * alternatives, Face and Card scan may then both be ticked — it is never both on one
 * punch. Optional on the wire and false when absent, so a screen that predates it saves
 * exactly what it always did.
 * So the five settings a company can hold are: face, face + location, location only,
 * card scan, card scan + location. Nothing at all is not one of them.
 *
 * Stored as three booleans with a CHECK, so the database refuses the sixth and seventh.
 */
export const CheckMethods = z.object({
  requireFacePunch: z.boolean(),
  requireLocationPunch: z.boolean(),
  requireQrPunch: z.boolean(),
  phoneWithCard: z.boolean().optional(),
});
export type CheckMethods = z.infer<typeof CheckMethods>;

/** Why a set of ticks is not allowed, worded for the owner — or null when it is. */
export function checkMethodProblem(v: CheckMethods): string | null {
  const either = v.phoneWithCard === true;
  if (!v.requireFacePunch && !v.requireLocationPunch && !v.requireQrPunch) {
    return 'Tick at least one of Face, Location or Card scan. With none, a punch would be recorded on a password alone.';
  }
  if (either && !v.requireQrPunch) {
    return '"Card or phone" needs Card scan ticked — it is the choice between the card and the phone.';
  }
  if (v.requireFacePunch && v.requireQrPunch && !either) {
    return 'Face and Card scan cannot both be required. Choose "Card or phone" to let people use either one.';
  }
  if (either && !v.requireFacePunch && !v.requireLocationPunch) {
    return 'With "Card or phone", tick Face or Location too — that is what checks a punch made from a phone.';
  }
  return null;
}

/**
 * Whether the employee's OWN Check In is allowed under these ticks (0044): always
 * without Card scan, and with it only when the card is one of two ways rather than the
 * only one.
 */
export function phonePunchAllowed(v: { requireQrPunch: boolean; phoneWithCard?: boolean }): boolean {
  return !v.requireQrPunch || v.phoneWithCard === true;
}

/**
 * The five settings that make a night shift and a forgotten check-out tellable apart.
 *
 * Declared once and spread into both the read shape and the update shape below, because
 * a setting that exists in one and not the other is a control an owner can see and not
 * change (or change and not see).
 */
export const OvernightRules = z.object({
  /**
   * HOW LATE A SHIFT MAY RUN BEFORE A NEW DAY BEGINS.
   *
   * A check-out earlier than this, from somebody whose shift is still open, belongs to
   * YESTERDAY — which is what lets a person who worked until 01:00 simply press CHECK
   * OUT and have the record come out right. Before this existed the app looked at the
   * new calendar day, found no check-in, and offered CHECK IN instead.
   */
  nightCutoff: TimeOfDay,
  /** Minutes past which a day is overtime. Defaults to a full day (480). */
  overtimeAfterMinutes: z.number().int().min(0).max(1440),
  /**
   * The daily ceiling, and the main guard against a forgotten punch: a missed check-out
   * must never be able to produce a fourteen-hour bill.
   */
  overtimeCapMinutes: z.number().int().min(0).max(1440),
  /** On: overtime is a proposal the owner approves. Off: the minutes stand alone. */
  overtimeNeedsApproval: z.boolean(),
  /**
   * Minutes after a full day at which "still at work?" is sent to anybody still checked
   * in. The cheapest fix in the feature — most people who forget will check out the
   * moment they are asked. 0 disables it.
   */
  checkoutReminderMinutes: z.number().int().min(0).max(720),
});

export const AttendanceRules = z.object({
  companyId: Uuid,
  weekOffDays: z.array(WeekDay).max(7),
  workdayStart: TimeOfDay,
  halfDayAfter: TimeOfDay,
  absentAfter: TimeOfDay,
  minFullDayMinutes: z.number().int().min(0).max(1440),
  minHalfDayMinutes: z.number().int().min(0).max(1440),
  ...OvernightRules.shape,
  geofence: GeofenceSchema,
  /** §6.3 / 0040 — the three ways a punch is proved. */
  ...CheckMethods.shape,
  empIdPrefix: z.string().regex(/^[A-Z]{2,5}$/),
  empIdStart: z.number().int().min(1),
  empIdNext: z.number().int().min(1),
  defaultPfPercent: Percent,
  defaultAllowance: Money,
  paidLeavePerMonth: z.number().min(0).max(31),
  autoAbsentHour: z.number().int().min(0).max(23),
  updatedAt: z.string(),
  updatedBy: Uuid.nullable(),
});

/**
 * The employee-ID scheme IS editable here, but only until the first employee code is
 * issued — the route enforces that and returns 409 afterwards.
 *
 * §8.7 rule 5's lock is about not renumbering a workforce whose ID cards are already
 * printed. Before anyone has a card there is nothing to protect, and an owner who
 * accepted the default prefix during signup has no other way to correct it.
 */
export const EmployeeIdScheme = z.object({
  /**
   * Uppercased HERE, not only in the input field: the client cannot be the thing that
   * guarantees the format, or a direct API call produces "gfd1000" alongside every
   * "GFD1001" and nothing downstream can tell they are one scheme.
   */
  empIdPrefix: z
    .string()
    .trim()
    .transform((value) => value.toUpperCase())
    .refine((value) => /^[A-Z]{2,5}$/.test(value), {
      message: 'Two to five letters, e.g. GFD.',
    }),
  /** The owner's own number. The first hire is this + 1. */
  empIdStart: z.number().int().min(1).max(9_999_999),
});

/**
 * THE CARDS THAT CAN HAVE VARIANTS — see 0039.
 *
 * A variant is a copy of ONE Rules card, with its own values, for a named list of
 * employees. Somebody is in at most one variant per card (the database enforces it) and
 * on the company default otherwise. Employee IDs and Pay defaults are deliberately not
 * here: the ID scheme numbers one roster, and the pay defaults seed a compensation row
 * at approval, before anybody could have been put in a group.
 */
export const RULE_SECTIONS = [
  'week',
  'cutoffs',
  'hours',
  'check',
  'area',
  'leave',
  'overtime',
] as const;
export const RuleSection = z.enum(RULE_SECTIONS);

/** Each section's values — exactly the fields of the card it stands in for. */
export const WeekRuleValues = z.object({
  weekOffDays: z.array(WeekDay).max(6, 'At least one day must be a working day.'),
});
export const CutoffRuleValues = z
  .object({
    workdayStart: TimeOfDay,
    halfDayAfter: TimeOfDay,
    absentAfter: TimeOfDay,
  })
  .refine((r) => r.halfDayAfter < r.absentAfter, {
    path: ['absentAfter'],
    message: 'The absent cutoff must be later than the half-day cutoff.',
  });
export const HoursRuleValues = z
  .object({
    minFullDayMinutes: z.number().int().min(0).max(1440),
    minHalfDayMinutes: z.number().int().min(0).max(1440),
  })
  .refine((r) => r.minHalfDayMinutes <= r.minFullDayMinutes, {
    path: ['minHalfDayMinutes'],
    message: 'A half day cannot require more time than a full day.',
  });
export const CheckRuleValues = CheckMethods.superRefine((v, ctx) => {
  const problem = checkMethodProblem(v);
  if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem, path: ['requireQrPunch'] });
});
export const AreaRuleValues = z.object({ geofence: GeofenceSchema });
export const LeaveRuleValues = z.object({ paidLeavePerMonth: z.number().min(0).max(31) });
export const OvertimeRuleValues = OvernightRules;

/**
 * Up to a hundred thousand members, which is the roster ceiling this product is sized
 * for. A variant with NOBODY in it is refused rather than stored: it would judge no one
 * and sit on the screen looking as though it did.
 */
const Members = z
  .array(Uuid)
  .min(1, 'Choose at least one employee for this group.')
  .max(100_000);

const VariantBase = z.object({
  /** Present when editing an existing variant, so its id (and audit trail) is kept. */
  id: Uuid.optional(),
  label: z.string().trim().max(60).nullable().optional(),
  memberIds: Members,
});

export const RuleVariant = z.discriminatedUnion('section', [
  VariantBase.extend({ section: z.literal('week'), values: WeekRuleValues }),
  VariantBase.extend({ section: z.literal('cutoffs'), values: CutoffRuleValues }),
  VariantBase.extend({ section: z.literal('hours'), values: HoursRuleValues }),
  VariantBase.extend({ section: z.literal('check'), values: CheckRuleValues }),
  VariantBase.extend({ section: z.literal('area'), values: AreaRuleValues }),
  VariantBase.extend({ section: z.literal('leave'), values: LeaveRuleValues }),
  VariantBase.extend({ section: z.literal('overtime'), values: OvertimeRuleValues }),
]);

/**
 * A section's variants, as the PATCH replaces them: the list sent is the list that
 * stands afterwards. A section absent from the request is left alone; a section sent
 * as `[]` loses every variant it had.
 *
 * ONE PERSON, ONE VARIANT PER SECTION — refused here as well as by the UNIQUE in 0039,
 * because the database's refusal arrives as a 23505 with no field name and this one
 * can say which section.
 */
const sectionList = <T extends z.ZodType<{ memberIds: string[] }>>(schema: T) =>
  z
    .array(schema)
    .max(50)
    .refine(
      (variants) => {
        const seen = new Set<string>();
        for (const variant of variants) {
          for (const id of variant.memberIds) {
            if (seen.has(id)) return false;
            seen.add(id);
          }
        }
        return true;
      },
      { message: 'An employee can only be in one group for each rule.' },
    );

export const RuleOverridesUpdate = z
  .object({
    week: sectionList(RuleVariant.options[0]),
    cutoffs: sectionList(RuleVariant.options[1]),
    hours: sectionList(RuleVariant.options[2]),
    check: sectionList(RuleVariant.options[3]),
    area: sectionList(RuleVariant.options[4]),
    leave: sectionList(RuleVariant.options[5]),
    overtime: sectionList(RuleVariant.options[6]),
  })
  .partial();

export const RulesUpdateRequest = z
  .object({
    weekOffDays: z.array(WeekDay).max(6, 'At least one day must be a working day.'),
    workdayStart: TimeOfDay,
    halfDayAfter: TimeOfDay,
    absentAfter: TimeOfDay,
    minFullDayMinutes: z.number().int().min(0).max(1440),
    minHalfDayMinutes: z.number().int().min(0).max(1440),
    ...OvernightRules.shape,
    /**
     * `.partial()` on the outer object makes `geofence` optional, but its FIELDS stay
     * required — so sending `{ geofence: { radiusM: 120 } }` to change only the radius
     * fails validation demanding a label, a lat and a lng.
     *
     * The rules screen edits one control at a time (§8.7), so the nested object has to
     * be partial too. Otherwise every radius tweak has to round-trip the whole
     * geofence, and a client that forgets one field silently clears it.
     */
    geofence: GeofenceSchema.partial(),
    /**
     * The attendance mode, as the stored boolean. True = 'face', false = 'location'.
     *
     * Prospective like every other rule here: turning the face check off does not
     * un-verify yesterday's punches, and turning it on does not retroactively demand
     * a face for days already recorded.
     *
     * The other two ticks travel with it (0040). The route checks the three TOGETHER —
     * what is sent laid over what is stored — so a PATCH that turns Card scan on while
     * Face is already on is refused with a sentence rather than by the CHECK constraint.
     */
    requireFacePunch: z.boolean(),
    requireLocationPunch: z.boolean(),
    requireQrPunch: z.boolean(),
    /** 0044 — with Card scan, whether the employee's own Check In works too. */
    phoneWithCard: z.boolean(),
    /** 0047 — whether a late arrival must be explained. Company-wide, not per group. */
    lateReasonRequired: z.boolean(),
    empIdPrefix: EmployeeIdScheme.shape.empIdPrefix,
    empIdStart: EmployeeIdScheme.shape.empIdStart,
    defaultPfPercent: Percent,
    defaultAllowance: Money,
    paidLeavePerMonth: z.number().min(0).max(31),
    /**
     * The per-group variants, section by section — see RuleOverridesUpdate. In the same
     * request as the defaults so one Save is one transaction: a default and the groups
     * that depart from it are one decision, and half of it landing is the wrong state.
     */
    overrides: RuleOverridesUpdate,
  })
  .partial()
  .refine(
    (r) => !r.halfDayAfter || !r.absentAfter || r.halfDayAfter < r.absentAfter,
    { path: ['absentAfter'], message: 'The absent cutoff must be later than the half-day cutoff.' },
  )
  .refine(
    (r) =>
      r.minHalfDayMinutes === undefined ||
      r.minFullDayMinutes === undefined ||
      r.minHalfDayMinutes <= r.minFullDayMinutes,
    { path: ['minHalfDayMinutes'], message: 'A half day cannot require more time than a full day.' },
  );

/**
 * Snapshotted onto every attendance row so a rule change in August cannot silently
 * re-derive July's statuses (invariant 4). Deliberately a narrow subset — only the
 * fields deriveDayStatus actually reads.
 */
export const RulesSnapshot = z.object({
  weekOffDays: z.array(WeekDay),
  halfDayAfter: TimeOfDay,
  absentAfter: TimeOfDay,
  minFullDayMinutes: z.number().int(),
  minHalfDayMinutes: z.number().int(),
  geofenceRadiusM: z.number().int(),
  geofenceStrict: z.boolean(),
  timezone: z.string(),
  /**
   * THE OVERTIME RULES ARE FROZEN TOO, and they have to be for the same reason the
   * cutoffs are: raising the daily cap in December must not silently rewrite how much
   * overtime July recorded. Every one of these is optional, because rows written before
   * 0025 have a snapshot without them and still have to derive to something — see
   * rulesFromSnapshot, which supplies the schema defaults rather than throwing on the
   * durability path.
   */
  nightCutoff: TimeOfDay.optional(),
  overtimeAfterMinutes: z.number().int().optional(),
  overtimeCapMinutes: z.number().int().optional(),
  overtimeNeedsApproval: z.boolean().optional(),
  /**
   * Since 0039 the rules are the PERSON'S, not only the company's, so the reminder
   * grace travels with the day too: the night job reads it off the row to decide when
   * to ask "still at work?", rather than applying one company figure to a floor on two
   * shift lengths.
   */
  checkoutReminderMinutes: z.number().int().optional(),
});

/**
 * Setting the company logo: the storage key, and nothing else.
 *
 * NOT A URL, and not the image. The bytes went straight to storage under a presigned
 * URL the server issued (invariant 9), so all that comes back here is the key it
 * generated — which the route then checks against this company's prefix before it will
 * point the company at it.
 */
export const CompanyLogoRequest = z.object({
  photoKey: z.string().min(1).max(300),
});

/**
 * The company's postal address, edited on §8.2 Profile.
 *
 * IT USED TO BE ASKED AT SIGNUP, folded into a disclosure on step 1, and that was the
 * wrong place for it twice over: it is six optional inputs standing between somebody
 * and an account that does not need them, and the only screen that ever DISPLAYED the
 * result was the profile page. Now it is entered where it is read.
 *
 * EVERY FIELD IS NULLABLE, and that is the difference between this and the signup
 * schema it replaces. A signup form can only ever add an address; a profile form has
 * to be able to take one away, and `null` is how it says so — the route writes exactly
 * what it is given for the keys present and leaves the rest alone.
 *
 * `addressPincode` accepts an empty string as well as six digits, for the same reason:
 * `/^\d{6}$/` alone gives you a PIN code that can be set and never cleared, which is
 * the limitation the signup form shipped with and the one worth not repeating.
 */
export const CompanyAddressRequest = z.object({
  addressLine1: z.string().trim().max(200).nullable().optional(),
  addressLine2: z.string().trim().max(200).nullable().optional(),
  addressCity: z.string().trim().max(100).nullable().optional(),
  addressState: z.string().trim().max(100).nullable().optional(),
  addressPincode: z
    .string()
    .trim()
    .regex(/^(\d{6})?$/, 'An Indian PIN code is 6 digits.')
    .nullable()
    .optional(),
  addressCountry: z.string().trim().max(100).nullable().optional(),
});

/**
 * The company's own details, edited on §8.2 Profile: its name, its GSTIN, its size.
 *
 * THESE WERE TYPED ONCE, AT SIGNUP, AND THEN FROZEN. The profile showed them and nothing
 * could change them — so a company that registered as "Anoop" and later incorporated, or
 * got its GSTIN a month after signing up, carried the wrong name on every payslip and a
 * permanent dash where the GSTIN goes. They are edited where they are read, like the
 * address beside them.
 *
 * PARTIAL BY KEY, the same contract as `CompanyAddressRequest`: a key that is absent
 * leaves its column alone. Only the GSTIN can be CLEARED — an empty string or `null`
 * stores NULL — because it is the only one of the three a company can legitimately not
 * have. A company with no name, or of no people, is not a state the rest of the product
 * can draw.
 *
 * WHAT IS DELIBERATELY NOT HERE.
 *
 *   The COMPANY CODE and, with it, the prefix on every employee ID. Staff sign in with
 *   it, and renaming the company must not change what they type at the gate.
 *
 *   The TIME ZONE. It decides which calendar day every punch belongs to (§6.4). Changing
 *   it on a company with history would move the boundary under a month of attendance
 *   that was judged against the old one — that is a migration, not a text box.
 */
export const CompanyDetailsRequest = z.object({
  // The same bounds the signup wizard holds the name to.
  name: z.string().trim().min(2, 'A company name needs at least two characters.').max(200).optional(),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    // Fifteen characters or nothing — mirrors the CHECK on companies.gstin, plus the
    // empty string, which is how a text box says "cleared".
    .regex(/^([0-9A-Z]{15})?$/, 'A GSTIN is 15 letters and digits.')
    .nullable()
    .optional(),
  organizationSize: z.coerce
    .number({ message: 'Enter how many people work here, as a number.' })
    .int('Enter a whole number of people.')
    .positive('A company has at least one person.')
    .max(100_000)
    .optional(),
});

export type AttendanceMode = z.infer<typeof AttendanceMode>;
export type AttendanceRules = z.infer<typeof AttendanceRules>;
export type RuleSection = z.infer<typeof RuleSection>;
export type RuleVariant = z.infer<typeof RuleVariant>;
export type RuleOverridesUpdate = z.infer<typeof RuleOverridesUpdate>;
export type WeekRuleValues = z.infer<typeof WeekRuleValues>;
export type CutoffRuleValues = z.infer<typeof CutoffRuleValues>;
export type HoursRuleValues = z.infer<typeof HoursRuleValues>;
export type CheckRuleValues = z.infer<typeof CheckRuleValues>;
export type AreaRuleValues = z.infer<typeof AreaRuleValues>;
export type LeaveRuleValues = z.infer<typeof LeaveRuleValues>;
export type OvertimeRuleValues = z.infer<typeof OvertimeRuleValues>;
export type CompanyAddressRequest = z.infer<typeof CompanyAddressRequest>;
export type CompanyDetailsRequest = z.infer<typeof CompanyDetailsRequest>;
export type CompanyLogoRequest = z.infer<typeof CompanyLogoRequest>;
export type RulesUpdateRequest = z.infer<typeof RulesUpdateRequest>;
export type OvernightRules = z.infer<typeof OvernightRules>;
export type RulesSnapshot = z.infer<typeof RulesSnapshot>;
export type GeofenceSchema = z.infer<typeof GeofenceSchema>;

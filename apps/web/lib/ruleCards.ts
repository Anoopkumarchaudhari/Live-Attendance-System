/**
 * The Rules screen's CARDS — what each one owns, what its Save sends, and the one line
 * it shows while it is folded shut.
 *
 * The screen used to be one form with one Save at the bottom: every field on the page
 * went in one PATCH, and a rejected PF percentage cost the working week its save too.
 * Each card now saves ITSELF, and the server has always allowed that — every field in
 * RulesUpdateRequest is optional and the UPDATE coalesces what is absent — so the pure
 * part of "which fields are this card's, and which of them moved" lives here, where it
 * can be tested without a DOM.
 */

import type { GeofenceValue } from '../components/console/GeofencePicker';
import { formatHhMm, formatWorkedDuration } from './dates';
import { formatMoney } from './money';
import type { RuleSection } from './ruleOverrides';

export type Geofence = GeofenceValue & { strict: boolean };

/** The company's rules as GET /owner/rules sends them. */
export interface Rules {
  weekOffDays: number[];
  workdayStart: string;
  halfDayAfter: string;
  absentAfter: string;
  /**
   * How long somebody has to actually WORK, as opposed to when they have to arrive.
   * Both are snapshotted onto every attendance row and read by `deriveDayStatus`.
   */
  minFullDayMinutes: number;
  minHalfDayMinutes: number;
  geofence: Geofence;
  requireFacePunch: boolean;
  /** 0040 — the other two ticks of the Attendance check card. */
  requireLocationPunch: boolean;
  requireQrPunch: boolean;
  /** 0044 — with Card scan, the employee's own Check In works too. */
  phoneWithCard: boolean;
  /** 0047 — a late arrival must be explained. The check-in is recorded either way. */
  lateReasonRequired: boolean;
  empIdPrefix: string;
  empIdStart: number;
  empIdNext: number;
  defaultPfPercent: string;
  defaultAllowance: string;
  paidLeavePerMonth: number;
  /**
   * NIGHT SHIFTS AND OVERTIME — the five settings that make a shift running past
   * midnight and a forgotten check-out tellable apart. See migration 0025.
   */
  nightCutoff: string;
  overtimeAfterMinutes: number;
  overtimeCapMinutes: number;
  overtimeNeedsApproval: boolean;
  checkoutReminderMinutes: number;
  employeeIdLocked: boolean;
}

/** The nine cards, in the order they are drawn. */
export const RULE_CARDS = [
  'week',
  'cutoffs',
  'hours',
  'check',
  'area',
  'ids',
  'pay',
  'leave',
  'overtime',
] as const;

export type RuleCard = (typeof RULE_CARDS)[number];

export const CARD_TITLE: Record<RuleCard, string> = {
  week: 'Working week',
  cutoffs: 'Day cutoffs',
  hours: 'Working hours',
  check: 'Attendance check',
  area: 'Office area',
  ids: 'Employee IDs',
  pay: 'Pay defaults',
  leave: 'Paid leave',
  overtime: 'Night shifts and overtime',
};

/**
 * The fields each card owns. A card is dirty when any of these differ from what was
 * loaded, and its Save sends ALL of them — not only the ones that moved — because the
 * server's cross-field checks (half day before absent, half day shorter than full day)
 * only run when both halves of a pair arrive together.
 */
export const CARD_FIELDS: { readonly [C in RuleCard]: readonly (keyof Rules)[] } = {
  week: ['weekOffDays'],
  cutoffs: ['workdayStart', 'halfDayAfter', 'absentAfter', 'lateReasonRequired'],
  hours: ['minFullDayMinutes', 'minHalfDayMinutes'],
  check: ['requireFacePunch', 'requireLocationPunch', 'requireQrPunch', 'phoneWithCard'],
  area: ['geofence'],
  ids: ['empIdPrefix', 'empIdStart'],
  pay: ['defaultPfPercent', 'defaultAllowance'],
  leave: ['paidLeavePerMonth'],
  overtime: [
    'nightCutoff',
    'overtimeAfterMinutes',
    'overtimeCapMinutes',
    'overtimeNeedsApproval',
    'checkoutReminderMinutes',
  ],
};

/**
 * The group section a card carries, if it has one. Employee IDs and Pay defaults have
 * none — see migration 0039 for why those two are one-per-company by nature.
 */
export const CARD_SECTION: { readonly [C in RuleCard]: RuleSection | null } = {
  week: 'week',
  cutoffs: 'cutoffs',
  hours: 'hours',
  check: 'check',
  area: 'area',
  ids: null,
  pay: null,
  leave: 'leave',
  overtime: 'overtime',
};

/**
 * The two working weeks nearly every company uses, plus an escape hatch.
 *
 * Presets rather than seven bare checkboxes: "Monday to Friday" is the question an
 * owner is actually answering, and deriving it from which boxes are ticked is work
 * the screen should do for them.
 */
export const WEEK_PRESETS = {
  mon_fri: [0, 6],
  mon_sat: [0],
} as const;

export type WeekMode = 'mon_fri' | 'mon_sat' | 'custom';

export function weekModeOf(days: readonly number[]): WeekMode {
  const sorted = [...days].sort().join(',');
  if (sorted === WEEK_PRESETS.mon_fri.join(',')) return 'mon_fri';
  if (sorted === WEEK_PRESETS.mon_sat.join(',')) return 'mon_sat';
  return 'custom';
}

export const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

/**
 * Money and percentages cross the wire as DECIMAL STRINGS, never JS numbers.
 *
 * schemas/common.ts is explicit about why: an IEEE double cannot represent 0.1, and
 * the payroll engine works in decimal.js against NUMERIC(12,2). `toFixed(2)` also
 * normalises what a number input hands over: '', '12', '12.5' and '12.505' all have to
 * arrive as something matching /^\d{1,3}(\.\d{1,2})?$/.
 */
export function decimalString(value: string | number): string {
  const parsed = Number(String(value).trim());
  return Number.isFinite(parsed) ? parsed.toFixed(2) : '0.00';
}

/**
 * A field's value in the form the API takes it — so two values that only differ in
 * how they were typed ('12' and '12.00', or days ticked in a different order) compare
 * equal and do not leave a card looking unsaved.
 */
function encode<K extends keyof Rules>(key: K, value: Rules[K]): unknown {
  switch (key) {
    case 'defaultPfPercent':
    case 'defaultAllowance':
      return decimalString(value as string);
    case 'weekOffDays':
      return [...(value as number[])].sort((a, b) => a - b);
    case 'geofence': {
      const fence = value as Geofence;
      return {
        label: fence.label,
        lat: fence.lat,
        lng: fence.lng,
        radiusM: fence.radiusM,
        strict: fence.strict,
      };
    }
    default:
      return value;
  }
}

/** Which of a card's fields the draft moves away from what was loaded. */
export function changedFields(
  data: Rules,
  draft: Partial<Rules> | null,
  card: RuleCard,
): (keyof Rules)[] {
  if (!draft) return [];
  return CARD_FIELDS[card].filter((key) => {
    if (!(key in draft)) return false;
    const drafted = draft[key] as Rules[typeof key];
    return JSON.stringify(encode(key, drafted)) !== JSON.stringify(encode(key, data[key]));
  });
}

/** Has the owner changed any of this card's own values? Groups are counted separately. */
export function cardFieldsDirty(
  data: Rules,
  draft: Partial<Rules> | null,
  card: RuleCard,
): boolean {
  return changedFields(data, draft, card).length > 0;
}

/**
 * The PATCH body that saves these cards' values: every field of each card that is
 * dirty, encoded the way the API takes it. A card that has not moved sends nothing,
 * and the Employee ID scheme is never sent once codes are issued — the API refuses the
 * fields then, so posting them would 409 forever.
 */
export function cardsPayload(
  data: Rules,
  draft: Partial<Rules> | null,
  cards: readonly RuleCard[],
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const current: Rules = { ...data, ...draft };
  for (const card of cards) {
    if (!cardFieldsDirty(data, draft, card)) continue;
    if (card === 'ids' && data.employeeIdLocked) continue;
    for (const key of CARD_FIELDS[card]) body[key] = encode(key, current[key]);
  }
  return body;
}

/** The draft with these cards' fields taken out — null once nothing is left in it. */
export function dropCards(
  draft: Partial<Rules> | null,
  cards: readonly RuleCard[],
): Partial<Rules> | null {
  if (!draft) return null;
  const dropped = new Set<keyof Rules>(cards.flatMap((card) => CARD_FIELDS[card]));
  const rest = Object.fromEntries(
    Object.entries(draft).filter(([key]) => !dropped.has(key as keyof Rules)),
  ) as Partial<Rules>;
  return Object.keys(rest).length === 0 ? null : rest;
}

/**
 * The one line a folded card shows: its values, in words, so an owner scanning the
 * page can see what each rule says without opening any of them. `groups` is how many
 * groups the card has, named at the end because a rule with groups is a rule where
 * the line above is not the whole story.
 */
export function cardSummary(card: RuleCard, rules: Rules, groups = 0): string {
  const parts: string[] = [];
  switch (card) {
    case 'week': {
      const mode = weekModeOf(rules.weekOffDays);
      if (mode === 'mon_fri') parts.push('Monday to Friday');
      else if (mode === 'mon_sat') parts.push('Monday to Saturday');
      else if (rules.weekOffDays.length === 0) parts.push('No days off');
      else
        parts.push(
          `Off on ${[...rules.weekOffDays]
            .sort((a, b) => a - b)
            .map((day) => DAY_NAMES[day])
            .filter(Boolean)
            .join(', ')}`,
        );
      break;
    }
    case 'cutoffs':
      parts.push(
        `Starts ${formatHhMm(rules.workdayStart)}`,
        `Half day after ${formatHhMm(rules.halfDayAfter)}`,
        `Absent after ${formatHhMm(rules.absentAfter)}`,
        rules.lateReasonRequired ? 'Late reason required' : 'Late reason optional',
      );
      break;
    case 'hours':
      parts.push(
        `Full day ${formatWorkedDuration(rules.minFullDayMinutes)}`,
        `Half day ${formatWorkedDuration(rules.minHalfDayMinutes)}`,
      );
      break;
    case 'check':
      parts.push(checkLabel(rules));
      break;
    case 'area': {
      const fence = rules.geofence;
      parts.push(
        fence.label?.trim() || (fence.lat === null ? 'No location set' : 'Location set'),
        `${fence.radiusM} m`,
        fence.strict ? 'punches outside are refused' : 'punches outside are flagged',
      );
      break;
    }
    case 'ids':
      parts.push(`${rules.empIdPrefix}${rules.empIdStart} onward`);
      if (rules.employeeIdLocked)
        parts.push(`next ${rules.empIdPrefix}${rules.empIdNext}`, 'locked');
      break;
    case 'pay':
      parts.push(
        `PF ${decimalString(rules.defaultPfPercent)}%`,
        `Allowance ${formatMoney(decimalString(rules.defaultAllowance))} per month`,
      );
      break;
    case 'leave':
      parts.push(
        rules.paidLeavePerMonth === 0
          ? 'No paid leave'
          : `${rules.paidLeavePerMonth} paid ${rules.paidLeavePerMonth === 1 ? 'day' : 'days'} per month`,
      );
      break;
    case 'overtime':
      parts.push(
        `Shift may run until ${formatHhMm(rules.nightCutoff)}`,
        `Overtime after ${formatWorkedDuration(rules.overtimeAfterMinutes)}`,
        `up to ${formatWorkedDuration(rules.overtimeCapMinutes)}`,
      );
      if (rules.overtimeNeedsApproval) parts.push('needs approval');
      break;
  }
  if (groups > 0) parts.push(`${groups} ${groups === 1 ? 'group' : 'groups'}`);
  return parts.join(' · ');
}

/**
 * The line a folded group shows under its name: what it says, then who it applies to.
 *
 * A named group lists its people, up to three, because the name alone does not say who
 * is in it. An unnamed group is already titled by its people (variantTitle), so it
 * carries a count instead of saying the same names twice.
 */
export function groupSummary(
  section: RuleSection,
  rules: Rules,
  group: { label: string; values: Partial<Rules>; memberIds: readonly string[] },
  nameOf: (userId: string) => string | undefined,
): string {
  const values = cardSummary(section, { ...rules, ...group.values });
  const count = group.memberIds.length;
  const counted = `${count} ${count === 1 ? 'employee' : 'employees'}`;
  if (count === 0) return `${values} · nobody yet`;
  if (group.label.trim() === '') return `${values} · ${counted}`;
  const names = group.memberIds.map(nameOf).filter((name): name is string => Boolean(name));
  if (names.length === 0 || names.length > 3) return `${values} · ${counted}`;
  return `${values} · ${names.join(', ')}`;
}

// ---------------------------------------------------------------------------
// The Attendance check card — three ticks, two rules (0040)
// ---------------------------------------------------------------------------

export interface CheckValues {
  requireFacePunch: boolean;
  requireLocationPunch: boolean;
  requireQrPunch: boolean;
  /**
   * 0044 — "Card or phone": with Card scan, the employee's own Check In works too,
   * checked by Face and/or Location. Absent or false = the card is the only way.
   */
  phoneWithCard?: boolean;
}

/** The three tick boxes. `phoneWithCard` is a choice under Card scan, not a fourth tick. */
export type CheckKey = 'requireFacePunch' | 'requireLocationPunch' | 'requireQrPunch';

export const CHECK_KEYS: readonly CheckKey[] = [
  'requireFacePunch',
  'requireLocationPunch',
  'requireQrPunch',
];

export const CHECK_LABEL: Record<CheckKey, string> = {
  requireFacePunch: 'Face',
  requireLocationPunch: 'Location',
  requireQrPunch: 'Card scan',
};

/** Card scan as one of two ways — the card or the phone (0044). */
export function cardOrPhone(values: CheckValues): boolean {
  return values.requireQrPunch && values.phoneWithCard === true;
}

/**
 * One tick, pressed. Face and Card scan are two answers to "is this the person", so
 * when the card is the ONLY way, turning one on turns the other off. Under "Card or
 * phone" they are alternatives and sit together. The last tick standing cannot be
 * removed, because a punch proved by nothing is not a setting — and under "Card or
 * phone" neither can the last of Face and Location, which are what check the phone.
 */
export function toggleCheck(values: CheckValues, key: CheckKey): CheckValues {
  const next: CheckValues = { ...values, [key]: !values[key] };
  const either = cardOrPhone(values);
  if (!either) {
    if (key === 'requireFacePunch' && next.requireFacePunch) next.requireQrPunch = false;
    if (key === 'requireQrPunch' && next.requireQrPunch) next.requireFacePunch = false;
  }
  // No card, no "card or phone".
  if (key === 'requireQrPunch' && !next.requireQrPunch && next.phoneWithCard) next.phoneWithCard = false;
  if (!next.requireFacePunch && !next.requireLocationPunch && !next.requireQrPunch) return values;
  if (cardOrPhone(next) && !next.requireFacePunch && !next.requireLocationPunch) return values;
  return next;
}

/**
 * The choice under Card scan: the card only, or the card OR the phone.
 *
 * Choosing the phone with nothing to check it ticks Location — a phone punch has to be
 * checked by something, and the office area is the one every company already has.
 * Going back to card only drops Face, which a card at the gate never uses.
 */
export function setCardOrPhone(values: CheckValues, on: boolean): CheckValues {
  if (!values.requireQrPunch) return values;
  if (on) {
    const next: CheckValues = { ...values, phoneWithCard: true };
    if (!next.requireFacePunch && !next.requireLocationPunch) next.requireLocationPunch = true;
    return next;
  }
  return { ...values, phoneWithCard: false, requireFacePunch: false };
}

/** "Face + location", "Card scan only", "Card or phone (location)", … — the one-line summary. */
export function checkLabel(values: CheckValues): string {
  if (cardOrPhone(values)) {
    const phone = [values.requireFacePunch && 'face', values.requireLocationPunch && 'location']
      .filter(Boolean)
      .join(' + ');
    return `Card or phone (${phone})`;
  }
  const who = values.requireQrPunch ? 'Card scan' : values.requireFacePunch ? 'Face' : null;
  if (who) return values.requireLocationPunch ? `${who} + location` : `${who} only`;
  return 'Location only';
}

export interface CheckExplanation {
  /** One sentence, for a group's caption. */
  short: string;
  /** What happens at a punch, in full. */
  long: string;
  /** The trade the choice makes, when it makes one. */
  caution: string | null;
}

/**
 * What a set of ticks means, for the owner choosing it or the employee living with it.
 * The two audiences get different sentences for the same setting: the owner is told
 * the trade, the employee is told what to do.
 */
export function checkExplanation(values: CheckValues, audience: 'owner' | 'employee'): CheckExplanation {
  const area = values.requireLocationPunch;
  if (cardOrPhone(values)) {
    const face = values.requireFacePunch;
    const phoneCheck =
      face && area
        ? 'checks their face and that they are inside the office area'
        : face
          ? 'checks their face against their profile photo'
          : 'checks that they are inside the office area';
    if (audience === 'employee') {
      return {
        short: 'Your ID card at the gate, or Check In on your phone.',
        long:
          'Card or phone — whichever you have with you. Have your ID card scanned at the gate, ' +
          'or press Check In on your own phone. A phone check-in ' +
          phoneCheck.replace(/\btheir\b/g, 'your').replace(/\bthey are\b/g, 'you are') +
          '. Use one or the other for a punch, not both.',
        caution: 'Do not lend your card — a scan records whose card it is.',
      };
    }
    return {
      short: `ID card at the gate, or the employee's own phone (${face && area ? 'face + location' : face ? 'face' : 'location'}).`,
      long:
        'Either way works, so staff without a smartphone are not left out. Staff with a phone ' +
        'press Check In themselves, and the app ' +
        phoneCheck +
        '. Staff without one show their ID card, and whoever is scanning — you, or a delegate ' +
        'with change access to Live — records it from Scan a card on the Live page' +
        (area ? ', with the scanner inside the office area.' : '.') +
        ' Check-in and check-out can each be done either way.',
      caution:
        'A card can be lent, so keep the scanner with somebody who knows the faces' +
        (face
          ? '.'
          : '; and a phone punch without the face check records whoever is signed in, so staff should keep their passwords to themselves.') +
        ' Cards are printed from the Employees page.',
    };
  }
  if (values.requireQrPunch) {
    if (audience === 'employee') {
      return {
        short: 'Your ID card is scanned at the gate.',
        long:
          'Card scan. Your attendance is recorded when your ID card is scanned at the gate, ' +
          'so there is no Check In button on your Live page. Keep your card with you' +
          (area ? '; the scanner has to be inside the office area.' : '.'),
        caution: 'Only your card records your day, so do not lend it — a scan records whose card it is.',
      };
    }
    return {
      short: area
        ? 'ID cards scanned at the gate, with the scanner inside the office area.'
        : 'ID cards scanned at the gate; where the scanner is does not matter.',
      long:
        'Staff show their ID card. Whoever is scanning — you, or a delegate with change ' +
        'access to Live — opens Scan a card on the Live page, and the punch is recorded for ' +
        'the person on the card' +
        (area ? ', with the scanner inside the office area.' : '.') +
        ' Staff have no Check In button of their own; the card is the punch.',
      caution:
        'A card can be lent. Keep the scanner with somebody who knows the faces, because a ' +
        'scan records whose card was shown, not who was standing there. Cards are printed ' +
        'from the Employees page.',
    };
  }
  if (values.requireFacePunch) {
    if (audience === 'employee') {
      return {
        short: area ? 'Face and location.' : 'Face only.',
        long:
          'Face' +
          (area ? ' and location' : '') +
          '. The app checks your face against your profile photo, on your own device, and ' +
          'records the punch if it matches' +
          (area ? ' and you are inside the office area.' : '. Where you are is not checked.'),
        caution:
          'You need a profile photo before you can punch. You can retake it from your ' +
          'profile — your employer approves the change.',
      };
    }
    return {
      short: area
        ? 'Face and location for these people. They need a profile photo before they can punch.'
        : 'Face for these people, wherever they are. They need a profile photo before they can punch.',
      long:
        'Staff open the camera, the app matches them against their profile photo, and the ' +
        'punch is recorded only if it matches' +
        (area ? ' and they are inside the office area.' : '. Where they are is not checked.') +
        ' A check-in also keeps the photo it took. Everyone needs a profile photo first; ' +
        'anybody without one is sent to their profile to take it.',
      caution:
        'Two things to know. The check runs on the employee’s own device, so it deters ' +
        'buddy-punching and gives you a photo to look at — it is not proof on its own. And a ' +
        'face template is biometric data: staff are asked to agree before it is taken, and ' +
        'can remove it from their profile at any time.',
    };
  }
  if (audience === 'employee') {
    return {
      short: 'Location only.',
      long:
        'Location only. Press Check In or Check Out and your attendance is recorded — ' +
        'there is no camera step. Your location is checked against the office area.',
      caution:
        'Your account is what identifies you, so keep your password to yourself: anybody ' +
        'who has it can record attendance as you.',
    };
  }
  return {
    short: 'One tap and the office area for these people. Whoever is signed in is who gets marked present.',
    long:
      'Staff press Check In or Check Out and that is the whole punch. No camera opens. The ' +
      'office area is still checked, so attendance is still tied to a place.',
    caution:
      'Worth being clear about the trade: without a face or a card, whoever is signed in is ' +
      'who gets marked present. Somebody who shares their password can be checked in by a ' +
      'colleague standing inside the office area. You can switch at any time, and past ' +
      'attendance is unaffected either way.',
  };
}

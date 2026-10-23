/**
 * The Rules screen's per-group variants (0039), as the screen edits them.
 *
 * A VARIANT is a copy of one Rules card — its whole set of values — for a named list of
 * employees. A person is in at most one variant per card; everybody else is on the
 * company default. These helpers are the pure part of that editing, kept out of the page
 * so the one rule that matters can be tested without a DOM: ticking somebody into a group
 * TAKES them out of whichever group of the same card they were in, which is what makes
 * the invariant hold on screen before the server is asked to enforce it.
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

export type RuleSection = (typeof RULE_SECTIONS)[number];

/** How each card is named when a variant of it is shown or mentioned. */
export const SECTION_LABEL: Record<RuleSection, string> = {
  week: 'Working week',
  cutoffs: 'Day cutoffs',
  hours: 'Working hours',
  check: 'Attendance check',
  area: 'Office area',
  leave: 'Paid leave',
  overtime: 'Night shifts and overtime',
};

/**
 * One variant as the screen holds it. `key` is the screen's own handle — stable across
 * renders whether or not the server has given the row an `id` yet — and is never sent.
 */
export interface VariantDraft<V> {
  key: string;
  /** Present once saved; sent back so the server keeps the row rather than replacing it. */
  id?: string;
  label: string;
  values: V;
  memberIds: string[];
}

/** A variant as the API sends and takes it. */
export interface VariantPayload<V> {
  id?: string;
  label: string | null;
  values: V;
  memberIds: string[];
}

let keySeed = 0;
/** A fresh handle for a variant the screen has just created. */
export function nextVariantKey(): string {
  keySeed += 1;
  return `new-${keySeed}`;
}

/** From the API's shape to the screen's: a key per row, and a label that is a string. */
export function toDrafts<V>(
  variants: readonly (VariantPayload<V> & { id: string })[],
): VariantDraft<V>[] {
  return variants.map((variant) => ({
    key: variant.id,
    id: variant.id,
    label: variant.label ?? '',
    values: variant.values,
    memberIds: [...variant.memberIds],
  }));
}

/** From the screen's shape to the API's: no key, a blank label sent as null. */
export function toPayload<V>(variants: readonly VariantDraft<V>[]): VariantPayload<V>[] {
  return variants.map((variant) => ({
    ...(variant.id ? { id: variant.id } : {}),
    label: variant.label.trim() === '' ? null : variant.label.trim(),
    values: variant.values,
    memberIds: [...variant.memberIds],
  }));
}

/**
 * Ticks or unticks one person in one variant of a section.
 *
 * ON takes them out of every other variant of the same section first — the screen's
 * copy of the UNIQUE in 0039. OFF only removes them from the one named. Variants other
 * than those touched are returned as the same objects, so React re-renders only what
 * changed.
 */
export function assignMember<V>(
  variants: readonly VariantDraft<V>[],
  variantKey: string,
  userId: string,
  on: boolean,
): VariantDraft<V>[] {
  return variants.map((variant) => {
    const has = variant.memberIds.includes(userId);
    if (variant.key === variantKey) {
      if (on && !has) return { ...variant, memberIds: [...variant.memberIds, userId] };
      if (!on && has)
        return { ...variant, memberIds: variant.memberIds.filter((id) => id !== userId) };
      return variant;
    }
    if (on && has)
      return { ...variant, memberIds: variant.memberIds.filter((id) => id !== userId) };
    return variant;
  });
}

/**
 * Ticks everybody listed into one variant, taking each out of any other variant of the
 * section — "all employees", as one action.
 */
export function assignAll<V>(
  variants: readonly VariantDraft<V>[],
  variantKey: string,
  userIds: readonly string[],
): VariantDraft<V>[] {
  const chosen = new Set(userIds);
  return variants.map((variant) => {
    if (variant.key === variantKey) {
      const kept = variant.memberIds.filter((id) => !chosen.has(id));
      return { ...variant, memberIds: [...kept, ...userIds] };
    }
    const remaining = variant.memberIds.filter((id) => !chosen.has(id));
    return remaining.length === variant.memberIds.length
      ? variant
      : { ...variant, memberIds: remaining };
  });
}

/**
 * Who is in SOME OTHER variant of the section than the one named, by user id — so a
 * picker can say "in Night shift" beside a name before the owner moves them.
 */
export function heldElsewhere<V>(
  variants: readonly VariantDraft<V>[],
  variantKey: string,
): Map<string, VariantDraft<V>> {
  const held = new Map<string, VariantDraft<V>>();
  for (const variant of variants) {
    if (variant.key === variantKey) continue;
    for (const id of variant.memberIds) held.set(id, variant);
  }
  return held;
}

/**
 * What a variant is called on screen: its label, or its members' names while they fit,
 * or a count. Never blank — an unnamed group with no members yet is still "a new group",
 * because a heading that is an empty string reads as a rendering fault.
 */
export function variantTitle(
  variant: { label: string; memberIds: readonly string[] },
  nameOf: (userId: string) => string | undefined,
  maxNames = 3,
): string {
  const label = variant.label.trim();
  if (label) return label;
  const names = variant.memberIds.map(nameOf).filter((n): n is string => Boolean(n));
  if (names.length === 0) return 'New group';
  if (names.length <= maxNames) return names.join(', ');
  return `${names.length} employees`;
}

/**
 * The reasons a section cannot be saved as drafted, or none. One sentence each, in the
 * owner's words, so the page can say what to fix rather than grey the button out.
 */
export function variantProblems<V>(variants: readonly VariantDraft<V>[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  variants.forEach((variant, index) => {
    if (variant.memberIds.length === 0) {
      problems.push(
        `Group ${index + 1} has nobody in it yet. Choose at least one employee or remove it.`,
      );
    }
    for (const id of variant.memberIds) {
      if (seen.has(id)) problems.push('Somebody is in two groups for the same rule.');
      seen.add(id);
    }
  });
  return [...new Set(problems)];
}

/**
 * Has a section's list changed from what was loaded? Compared as payloads, so reordering
 * keys or re-typing the same label is not a change and an untouched section is not sent.
 */
export function sectionChanged<V>(
  loaded: readonly VariantDraft<V>[],
  draft: readonly VariantDraft<V>[],
): boolean {
  return JSON.stringify(toPayload(loaded)) !== JSON.stringify(toPayload(draft));
}

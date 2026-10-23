import { describe, expect, it } from 'vitest';
import {
  assignAll,
  assignMember,
  heldElsewhere,
  sectionChanged,
  toDrafts,
  toPayload,
  variantProblems,
  variantTitle,
  type VariantDraft,
} from '../lib/ruleOverrides';

/**
 * The pure half of the per-group rule editor.
 *
 * The invariant worth pinning is the one the database also enforces: a person is in at
 * most one group per rule. On screen that has to hold BEFORE the save, or the owner ticks
 * somebody into a second group, presses Save, and is told about a conflict they could
 * not see.
 */

type Week = { weekOffDays: number[] };

function group(key: string, members: string[], label = ''): VariantDraft<Week> {
  return { key, label, values: { weekOffDays: [0] }, memberIds: members };
}

describe('assignMember', () => {
  it('moves a person out of the group they were in when ticked into another', () => {
    const before = [group('a', ['u1', 'u2']), group('b', ['u3'])];
    const after = assignMember(before, 'b', 'u1', true);
    expect(after[0]?.memberIds).toEqual(['u2']);
    expect(after[1]?.memberIds).toEqual(['u3', 'u1']);
  });

  it('unticking removes from the named group only', () => {
    const before = [group('a', ['u1']), group('b', ['u2'])];
    const after = assignMember(before, 'a', 'u1', false);
    expect(after[0]?.memberIds).toEqual([]);
    expect(after[1]).toBe(before[1]); // untouched objects are the same objects
  });

  it('is a no-op when the tick already matches', () => {
    const before = [group('a', ['u1'])];
    expect(assignMember(before, 'a', 'u1', true)[0]).toBe(before[0]);
  });
});

describe('assignAll', () => {
  it('takes everybody into one group and out of the others', () => {
    const before = [group('a', ['u1']), group('b', ['u2', 'u9'])];
    const after = assignAll(before, 'a', ['u1', 'u2', 'u3']);
    expect(after[0]?.memberIds).toEqual(['u1', 'u2', 'u3']);
    expect(after[1]?.memberIds).toEqual(['u9']);
  });
});

describe('heldElsewhere', () => {
  it('names the other group a person is in', () => {
    const variants = [group('a', ['u1'], 'Night shift'), group('b', ['u2'])];
    const held = heldElsewhere(variants, 'b');
    expect(held.get('u1')?.label).toBe('Night shift');
    expect(held.has('u2')).toBe(false);
  });
});

describe('variantTitle', () => {
  const names: Record<string, string> = {
    u1: 'Anoop',
    u2: 'Jayant',
    u3: 'Himanshu',
    u4: 'Ravi',
  };
  const nameOf = (id: string) => names[id];

  it('prefers the label', () => {
    expect(variantTitle(group('a', ['u1'], 'Saturday crew'), nameOf)).toBe('Saturday crew');
  });
  it('falls back to the names while they fit, then a count', () => {
    expect(variantTitle(group('a', ['u1', 'u2']), nameOf)).toBe('Anoop, Jayant');
    expect(variantTitle(group('a', ['u1', 'u2', 'u3', 'u4']), nameOf)).toBe('4 employees');
  });
  it('is never blank', () => {
    expect(variantTitle(group('a', []), nameOf)).toBe('New group');
  });
});

describe('variantProblems', () => {
  it('refuses an empty group and a double membership', () => {
    const problems = variantProblems([group('a', []), group('b', ['u1']), group('c', ['u1'])]);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('Group 1');
    expect(problems[1]).toContain('two groups');
  });
  it('is empty for a sound list', () => {
    expect(variantProblems([group('a', ['u1']), group('b', ['u2'])])).toEqual([]);
  });
});

describe('payload round trip', () => {
  it('sends a blank label as null and keeps saved ids', () => {
    const drafts = toDrafts<Week>([
      { id: 'row-1', label: null, values: { weekOffDays: [0, 6] }, memberIds: ['u1'] },
    ]);
    expect(drafts[0]?.key).toBe('row-1');
    expect(drafts[0]?.label).toBe('');

    const payload = toPayload([...drafts, group('new', ['u2'], '  Night  ')]);
    expect(payload[0]).toEqual({
      id: 'row-1',
      label: null,
      values: { weekOffDays: [0, 6] },
      memberIds: ['u1'],
    });
    expect(payload[1]).toEqual({
      label: 'Night',
      values: { weekOffDays: [0] },
      memberIds: ['u2'],
    });
    expect('id' in (payload[1] ?? {})).toBe(false);
  });

  it('does not count re-typing the same thing as a change', () => {
    const loaded = toDrafts<Week>([
      { id: 'row-1', label: 'A', values: { weekOffDays: [0] }, memberIds: ['u1'] },
    ]);
    const same = loaded.map((v) => ({ ...v, label: 'A ' }));
    expect(sectionChanged(loaded, same)).toBe(false);
    expect(sectionChanged(loaded, assignMember(loaded, 'row-1', 'u2', true))).toBe(true);
  });
});

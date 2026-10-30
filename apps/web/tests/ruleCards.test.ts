import { describe, expect, it } from 'vitest';
import {
  CARD_FIELDS,
  RULE_CARDS,
  cardFieldsDirty,
  cardSummary,
  cardsPayload,
  checkLabel,
  toggleCheck,
  changedFields,
  dropCards,
  groupSummary,
  type Rules,
} from '../lib/ruleCards';

/**
 * The per-card half of the Rules screen.
 *
 * What matters: a card's Save sends ITS fields and nobody else's, a value re-typed the
 * same way does not leave a card looking unsaved, and saving one card leaves the other
 * cards' unsaved edits where they were.
 */

function rules(patch: Partial<Rules> = {}): Rules {
  return {
    weekOffDays: [0],
    workdayStart: '09:00',
    halfDayAfter: '10:00',
    absentAfter: '11:00',
    minFullDayMinutes: 480,
    minHalfDayMinutes: 240,
    geofence: { label: 'Head office', lat: 28.6, lng: 77.2, radiusM: 100, strict: false },
    requireFacePunch: true,
    requireLocationPunch: true,
    requireQrPunch: false,
    empIdPrefix: 'EMP',
    empIdStart: 1000,
    empIdNext: 1004,
    defaultPfPercent: '12.00',
    defaultAllowance: '0.00',
    paidLeavePerMonth: 1,
    nightCutoff: '06:00',
    overtimeAfterMinutes: 480,
    overtimeCapMinutes: 240,
    overtimeNeedsApproval: true,
    checkoutReminderMinutes: 60,
    employeeIdLocked: false,
    ...patch,
  };
}

describe('CARD_FIELDS', () => {
  it('covers every editable rule exactly once', () => {
    const all = RULE_CARDS.flatMap((card) => CARD_FIELDS[card]);
    expect(new Set(all).size).toBe(all.length);
    const editable = Object.keys(rules()).filter(
      (key) => !['empIdNext', 'employeeIdLocked'].includes(key),
    );
    expect([...all].sort()).toEqual(editable.sort());
  });
});

describe('changedFields / cardFieldsDirty', () => {
  it('is clean with no draft', () => {
    expect(changedFields(rules(), null, 'week')).toEqual([]);
    expect(cardFieldsDirty(rules(), null, 'week')).toBe(false);
  });

  it('names only the fields of the card asked about', () => {
    const draft = { weekOffDays: [0, 6], halfDayAfter: '10:30' };
    expect(changedFields(rules(), draft, 'week')).toEqual(['weekOffDays']);
    expect(changedFields(rules(), draft, 'cutoffs')).toEqual(['halfDayAfter']);
    expect(changedFields(rules(), draft, 'hours')).toEqual([]);
  });

  it('does not count a value typed the same way again', () => {
    expect(cardFieldsDirty(rules(), { defaultPfPercent: '12' }, 'pay')).toBe(false);
    expect(cardFieldsDirty(rules(), { weekOffDays: [0] }, 'week')).toBe(false);
    expect(
      cardFieldsDirty(rules({ weekOffDays: [0, 6] }), { weekOffDays: [6, 0] }, 'week'),
    ).toBe(false);
  });

  it('sees a change inside the geofence', () => {
    const data = rules();
    expect(
      cardFieldsDirty(data, { geofence: { ...data.geofence, radiusM: 150 } }, 'area'),
    ).toBe(true);
    expect(cardFieldsDirty(data, { geofence: { ...data.geofence } }, 'area')).toBe(false);
  });
});

describe('cardsPayload', () => {
  it('sends every field of a dirty card and nothing of the others', () => {
    const body = cardsPayload(rules(), { halfDayAfter: '10:30', weekOffDays: [0, 6] }, [
      'cutoffs',
    ]);
    expect(body).toEqual({
      workdayStart: '09:00',
      halfDayAfter: '10:30',
      absentAfter: '11:00',
    });
  });

  it('sends nothing for a card that has not moved', () => {
    expect(cardsPayload(rules(), { halfDayAfter: '10:30' }, ['week'])).toEqual({});
    expect(cardsPayload(rules(), null, ['week', 'pay'])).toEqual({});
  });

  it('encodes money as decimal strings and the fence as the five API fields', () => {
    const data = rules();
    const body = cardsPayload(
      data,
      {
        defaultPfPercent: '12.5',
        defaultAllowance: '',
        geofence: { ...data.geofence, radiusM: 120 },
      },
      ['pay', 'area'],
    );
    expect(body).toEqual({
      defaultPfPercent: '12.50',
      defaultAllowance: '0.00',
      geofence: { label: 'Head office', lat: 28.6, lng: 77.2, radiusM: 120, strict: false },
    });
  });

  it('never sends the ID scheme once codes are issued', () => {
    expect(
      cardsPayload(rules({ employeeIdLocked: true }), { empIdPrefix: 'GFD' }, ['ids']),
    ).toEqual({});
    expect(cardsPayload(rules(), { empIdPrefix: 'GFD' }, ['ids'])).toEqual({
      empIdPrefix: 'GFD',
      empIdStart: 1000,
    });
  });

  it('combines several cards for Save all', () => {
    const body = cardsPayload(rules(), { paidLeavePerMonth: 2, requireFacePunch: false }, [
      'leave',
      'check',
      'week',
    ]);
    // The check card sends all three of its ticks, as every card sends all of its fields.
    expect(body).toEqual({
      paidLeavePerMonth: 2,
      requireFacePunch: false,
      requireLocationPunch: true,
      requireQrPunch: false,
    });
  });
});

describe('dropCards', () => {
  it('removes the saved card and leaves the rest of the draft alone', () => {
    const draft = { halfDayAfter: '10:30', paidLeavePerMonth: 2 };
    expect(dropCards(draft, ['cutoffs'])).toEqual({ paidLeavePerMonth: 2 });
  });

  it('is null once nothing is left', () => {
    expect(dropCards({ paidLeavePerMonth: 2 }, ['leave'])).toBeNull();
    expect(dropCards(null, ['leave'])).toBeNull();
  });
});

describe('cardSummary', () => {
  it('names the preset week, or the days off', () => {
    expect(cardSummary('week', rules({ weekOffDays: [0, 6] }))).toBe('Monday to Friday');
    expect(cardSummary('week', rules({ weekOffDays: [0] }))).toBe('Monday to Saturday');
    expect(cardSummary('week', rules({ weekOffDays: [6, 2] }))).toBe(
      'Off on Tuesday, Saturday',
    );
    expect(cardSummary('week', rules({ weekOffDays: [] }))).toBe('No days off');
  });

  it('prints clock times and durations the way the employee screen does', () => {
    expect(cardSummary('cutoffs', rules())).toBe(
      'Starts 9:00 AM · Half day after 10:00 AM · Absent after 11:00 AM',
    );
    expect(cardSummary('hours', rules({ minFullDayMinutes: 465 }))).toBe(
      'Full day 7h 45m · Half day 4h 00m',
    );
  });

  it('counts the groups at the end', () => {
    expect(cardSummary('check', rules(), 1)).toBe('Face + location · 1 group');
    expect(cardSummary('check', rules({ requireFacePunch: false }), 2)).toBe(
      'Location only · 2 groups',
    );
  });

  it('says when the ID scheme is locked', () => {
    expect(cardSummary('ids', rules())).toBe('EMP1000 onward');
    expect(cardSummary('ids', rules({ employeeIdLocked: true }))).toBe(
      'EMP1000 onward · next EMP1004 · locked',
    );
  });

  it('describes the fence by its label, radius and what happens outside it', () => {
    expect(cardSummary('area', rules())).toBe(
      'Head office · 100 m · punches outside are flagged',
    );
    const unset = rules({
      geofence: { label: '', lat: null, lng: null, radiusM: 100, strict: true },
    });
    expect(cardSummary('area', unset)).toBe(
      'No location set · 100 m · punches outside are refused',
    );
  });

  it('reads paid leave and overtime in plain words', () => {
    expect(cardSummary('leave', rules({ paidLeavePerMonth: 0 }))).toBe('No paid leave');
    expect(cardSummary('leave', rules({ paidLeavePerMonth: 1.5 }))).toBe(
      '1.5 paid days per month',
    );
    expect(cardSummary('overtime', rules())).toBe(
      'Shift may run until 6:00 AM · Overtime after 8h 00m · up to 4h 00m · needs approval',
    );
  });
});

describe('groupSummary', () => {
  const names: Record<string, string> = {
    u1: 'Anoop Kumar',
    u2: 'ram',
    u3: 'john',
    u4: 'JAYANT BHOLA',
  };
  const nameOf = (id: string) => names[id];

  it('says what the group changes and who is in it', () => {
    const group = {
      label: 'Saturday Employee',
      values: { weekOffDays: [6] },
      memberIds: ['u1'],
    };
    expect(groupSummary('week', rules(), group, nameOf)).toBe('Off on Saturday · Anoop Kumar');
  });

  it('counts instead of naming when the group has no name, or more than three people', () => {
    const values = { paidLeavePerMonth: 0 };
    expect(
      groupSummary('leave', rules(), { label: '', values, memberIds: ['u1', 'u2'] }, nameOf),
    ).toBe('No paid leave · 2 employees');
    expect(
      groupSummary(
        'leave',
        rules(),
        { label: 'Probation', values, memberIds: ['u1', 'u2', 'u3', 'u4'] },
        nameOf,
      ),
    ).toBe('No paid leave · 4 employees');
  });

  it('counts when the roster has not loaded, and says so when nobody is ticked', () => {
    const values = { requireFacePunch: false, requireLocationPunch: true, requireQrPunch: false };
    expect(
      groupSummary(
        'check',
        rules(),
        { label: 'Field', values, memberIds: ['x'] },
        () => undefined,
      ),
    ).toBe('Location only · 1 employee');
    expect(
      groupSummary('check', rules(), { label: 'Field', values, memberIds: [] }, nameOf),
    ).toBe('Location only · nobody yet');
  });
});

describe('the three ticks', () => {
  const faceAndArea = { requireFacePunch: true, requireLocationPunch: true, requireQrPunch: false };

  it('names the five settings', () => {
    expect(checkLabel(faceAndArea)).toBe('Face + location');
    expect(checkLabel({ ...faceAndArea, requireLocationPunch: false })).toBe('Face only');
    expect(checkLabel({ requireFacePunch: false, requireLocationPunch: true, requireQrPunch: false })).toBe('Location only');
    expect(checkLabel({ requireFacePunch: false, requireLocationPunch: true, requireQrPunch: true })).toBe('Card scan + location');
    expect(checkLabel({ requireFacePunch: false, requireLocationPunch: false, requireQrPunch: true })).toBe('Card scan only');
  });

  it('lets a card scan replace the face, and the face replace the card scan', () => {
    const scanned = toggleCheck(faceAndArea, 'requireQrPunch');
    expect(scanned).toEqual({ requireFacePunch: false, requireLocationPunch: true, requireQrPunch: true });
    expect(toggleCheck(scanned, 'requireFacePunch')).toEqual(faceAndArea);
  });

  it('keeps the last tick', () => {
    const faceOnly = { requireFacePunch: true, requireLocationPunch: false, requireQrPunch: false };
    expect(toggleCheck(faceOnly, 'requireFacePunch')).toEqual(faceOnly);
    expect(toggleCheck(faceAndArea, 'requireLocationPunch')).toEqual(faceOnly);
  });
});

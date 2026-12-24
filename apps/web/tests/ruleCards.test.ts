import { describe, expect, it } from 'vitest';
import {
  CARD_FIELDS,
  RULE_CARDS,
  cardFieldsDirty,
  cardSummary,
  cardsPayload,
  checkExplanation,
  checkLabel,
  setCardOrPhone,
  toggleCheck,
  changedFields,
  dropCards,
  groupSummary,
  type Rules,
} from '../lib/ruleCards';
import { checkMethodProblem, phonePunchAllowed } from '@liveattendance/shared';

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
    phoneWithCard: false,
    lateReasonRequired: true,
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
      lateReasonRequired: true,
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
    // The check card sends all three of its ticks and the card-or-phone choice, as
    // every card sends all of its fields.
    expect(body).toEqual({
      paidLeavePerMonth: 2,
      requireFacePunch: false,
      requireLocationPunch: true,
      requireQrPunch: false,
      phoneWithCard: false,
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
      'Starts 9:00 AM · Half day after 10:00 AM · Absent after 11:00 AM · Late reason required',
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

describe('card or phone (0044)', () => {
  const cardOnly = { requireFacePunch: false, requireLocationPunch: true, requireQrPunch: true };
  const either = { ...cardOnly, phoneWithCard: true };

  it('names it with what checks the phone', () => {
    expect(checkLabel(either)).toBe('Card or phone (location)');
    expect(checkLabel({ ...either, requireFacePunch: true })).toBe('Card or phone (face + location)');
    // Without Card scan the flag means nothing, and is not mentioned.
    expect(checkLabel({ ...either, requireQrPunch: false })).toBe('Location only');
  });

  it('lets Face sit beside Card scan instead of replacing it', () => {
    const withFace = toggleCheck(either, 'requireFacePunch');
    expect(withFace).toMatchObject({ requireFacePunch: true, requireQrPunch: true, phoneWithCard: true });
    expect(checkMethodProblem(withFace)).toBeNull();
  });

  it('keeps one of Face and Location to check the phone', () => {
    expect(toggleCheck(either, 'requireLocationPunch')).toEqual(either);
  });

  it('drops "card or phone" with the card', () => {
    const noCard = toggleCheck(either, 'requireQrPunch');
    expect(noCard.requireQrPunch).toBe(false);
    expect(noCard.phoneWithCard).toBe(false);
    expect(checkMethodProblem(noCard)).toBeNull();
  });

  it('choosing the phone with nothing to check it ticks Location', () => {
    const bare = { requireFacePunch: false, requireLocationPunch: false, requireQrPunch: true };
    const chosen = setCardOrPhone(bare, true);
    expect(chosen).toMatchObject({ phoneWithCard: true, requireLocationPunch: true });
    expect(checkMethodProblem(chosen)).toBeNull();
  });

  it('going back to card only drops Face, which the gate never uses', () => {
    const back = setCardOrPhone({ ...either, requireFacePunch: true }, false);
    expect(back).toMatchObject({ phoneWithCard: false, requireFacePunch: false, requireQrPunch: true });
    expect(checkMethodProblem(back)).toBeNull();
  });

  it('every reachable setting is one the server accepts', () => {
    const keys = ['requireFacePunch', 'requireLocationPunch', 'requireQrPunch'] as const;
    let states = [cardOnly as typeof either | typeof cardOnly];
    const seen = new Set<string>();
    for (let round = 0; round < 4; round++) {
      const next: typeof states = [];
      for (const state of states) {
        const moves = [
          ...keys.map((k) => toggleCheck(state, k)),
          setCardOrPhone(state, true),
          setCardOrPhone(state, false),
        ];
        for (const m of moves) {
          const id = JSON.stringify({ ...m, phoneWithCard: m.phoneWithCard === true });
          if (seen.has(id)) continue;
          seen.add(id);
          expect(checkMethodProblem(m), id).toBeNull();
          next.push(m);
        }
      }
      states = next;
    }
    expect(seen.size).toBeGreaterThan(5);
  });

  it('keeps the employee\'s own Check In only when the card is one of two ways', () => {
    expect(phonePunchAllowed({ requireQrPunch: false })).toBe(true);
    expect(phonePunchAllowed({ requireQrPunch: true })).toBe(false);
    expect(phonePunchAllowed({ requireQrPunch: true, phoneWithCard: true })).toBe(true);
  });

  it('tells the employee both ways', () => {
    const text = checkExplanation(either, 'employee').long;
    expect(text).toContain('ID card');
    expect(text).toContain('Check In');
    expect(text).toContain('you are inside the office area');
  });
});

describe('the server refuses what the screen cannot produce', () => {
  it('refuses Face with Card scan unless it is card OR phone', () => {
    expect(checkMethodProblem({ requireFacePunch: true, requireLocationPunch: false, requireQrPunch: true })).not.toBeNull();
    expect(
      checkMethodProblem({ requireFacePunch: true, requireLocationPunch: false, requireQrPunch: true, phoneWithCard: true }),
    ).toBeNull();
  });

  it('refuses "card or phone" with no card, or with nothing to check the phone', () => {
    expect(
      checkMethodProblem({ requireFacePunch: false, requireLocationPunch: true, requireQrPunch: false, phoneWithCard: true }),
    ).not.toBeNull();
    expect(
      checkMethodProblem({ requireFacePunch: false, requireLocationPunch: false, requireQrPunch: true, phoneWithCard: true }),
    ).not.toBeNull();
  });
});

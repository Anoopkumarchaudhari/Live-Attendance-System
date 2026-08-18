import { describe, expect, it } from 'vitest';
import {
  formatDate,
  formatDateTime,
  formatHhMm,
  formatWorkedDuration,
  formatWorkedHours,
  parseWorkedHours,
  instantFromLocalTime,
  timeInZone,
  weekdayName,
  weekdayOf,
} from '../lib/dates';

/**
 * One date format across both consoles, and a weekday that is right everywhere.
 *
 * These are cheap to test and expensive to get wrong: a date is the one field on these
 * screens that can be WRONG WITHOUT LOOKING WRONG. 08-05-2026 for the fifth of August is
 * a real date in the same month, and nobody reading a payslip would think to question it.
 */

describe('formatDate', () => {
  it('writes a calendar day as dd-mm-yyyy', () => {
    expect(formatDate('2026-08-05')).toBe('05-08-2026');
    expect(formatDate('2026-12-31')).toBe('31-12-2026');
    // Zero-padded, always: an unpadded 5-8-2026 breaks the tabular alignment every
    // attendance column is built on.
    expect(formatDate('2026-01-01')).toBe('01-01-2026');
  });

  /**
   * A CALENDAR DAY IS NOT AN INSTANT. '2026-08-05' is the fifth of August in every zone
   * on earth, so no conversion may be applied to it — the same string must come back
   * whatever the host or the company is set to, or a whole month of attendance rows
   * shifts by a day for anyone west of UTC.
   */
  it('never shifts a calendar day, whatever zone is passed', () => {
    expect(formatDate('2026-08-05', 'Pacific/Kiritimati')).toBe('05-08-2026');
    expect(formatDate('2026-08-05', 'America/Los_Angeles')).toBe('05-08-2026');
    expect(formatDate('2026-08-05', 'Asia/Kolkata')).toBe('05-08-2026');
  });

  /** An instant genuinely has a zone, and 00:30 IST is still the 4th in UTC. */
  it('resolves an instant in the zone it is given', () => {
    const justAfterMidnightIST = '2026-08-04T19:00:00Z';
    expect(formatDate(justAfterMidnightIST, 'Asia/Kolkata')).toBe('05-08-2026');
    expect(formatDate(justAfterMidnightIST, 'UTC')).toBe('04-08-2026');
  });

  it('shows an em dash for nothing, never a placeholder date', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDate(undefined)).toBe('—');
    expect(formatDate('')).toBe('—');
  });

  it('returns unparseable input untouched rather than "Invalid Date"', () => {
    expect(formatDate('not a date')).toBe('not a date');
  });
});

describe('formatDateTime', () => {
  it('writes dd-mm-yyyy hh:mm with AM/PM', () => {
    expect(formatDateTime('2026-08-05T09:12:00Z', 'UTC')).toBe('05-08-2026 09:12 AM');
    /*
     * 18:30 UTC is 00:00 the next day in IST — the date has to move with the time, and
     * midnight is the case a naive 12-hour conversion writes as "00:00 AM".
     */
    expect(formatDateTime('2026-08-04T18:30:00Z', 'Asia/Kolkata')).toBe(
      '05-08-2026 12:00 AM',
    );
  });

  it('shows an em dash for nothing', () => {
    expect(formatDateTime(null)).toBe('—');
  });
});

/**
 * The wall-clock helpers behind the rules screen and the correction drawer.
 *
 * `instantFromLocalTime` is the one worth testing hardest: it is what turns "make it
 * 12:14" into something stored, and getting it wrong moves a punch by hours without
 * anything on screen looking wrong.
 */
describe('formatHhMm', () => {
  it('writes a rule time the way people say it', () => {
    expect(formatHhMm('16:15')).toBe('4:15 PM');
    expect(formatHhMm('09:15')).toBe('9:15 AM');
  });

  it('gets the two that a bare `hour % 12` writes as zero', () => {
    // Both land on 0, and neither "0:00 AM" nor "0:30 PM" is a time anybody writes.
    expect(formatHhMm('00:00')).toBe('12:00 AM');
    expect(formatHhMm('12:30')).toBe('12:30 PM');
  });

  it('leaves anything that is not a time alone', () => {
    expect(formatHhMm('')).toBe('—');
    expect(formatHhMm(null)).toBe('—');
    expect(formatHhMm('not a time')).toBe('not a time');
  });
});

describe('timeInZone / instantFromLocalTime', () => {
  it('reads an instant as the company sees it', () => {
    // 06:44 UTC is 12:14 in IST. The <input type="time"> wants it zero-padded and 24h.
    expect(timeInZone('2026-08-07T06:44:00Z', 'Asia/Kolkata')).toBe('12:14');
    expect(timeInZone('2026-08-07T06:44:00Z', 'UTC')).toBe('06:44');
  });

  it('turns a wall-clock time on a given day back into an instant', () => {
    expect(instantFromLocalTime('2026-08-07', '12:14', 'Asia/Kolkata')).toBe(
      '2026-08-07T06:44:00.000Z',
    );
    expect(instantFromLocalTime('2026-08-07', '12:14', 'UTC')).toBe(
      '2026-08-07T12:14:00.000Z',
    );
  });

  /**
   * THE PAIR HAS TO ROUND-TRIP, because the correction drawer runs them back to back:
   * it seeds the field with `timeInZone` and sends what comes out of
   * `instantFromLocalTime`. An owner who opens the drawer and saves WITHOUT TOUCHING
   * the field must not move the punch — and with the two disagreeing by an offset, that
   * no-op edit would silently shift every corrected row.
   */
  it('round-trips, so opening the drawer and saving changes nothing', () => {
    for (const zone of ['Asia/Kolkata', 'UTC', 'America/New_York']) {
      const original = '2026-08-07T06:44:00.000Z';
      const shown = timeInZone(original, zone);
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(
        new Date(original),
      );
      expect(instantFromLocalTime(day, shown, zone)).toBe(original);
    }
  });

  it('crosses a DST boundary without landing an hour out', () => {
    /*
     * New York moves to EDT on 8 March 2026. The offset is measured twice — once at a
     * guessed instant and again at the corrected one — because a single pass measured
     * on the wrong side of the boundary is exactly an hour wrong.
     */
    expect(instantFromLocalTime('2026-03-07', '12:00', 'America/New_York')).toBe(
      '2026-03-07T17:00:00.000Z',
    );
    expect(instantFromLocalTime('2026-03-09', '12:00', 'America/New_York')).toBe(
      '2026-03-09T16:00:00.000Z',
    );
  });
});

describe('weekdayOf / weekdayName', () => {
  it('names the day a calendar date fell on', () => {
    // 2026-08-02 is a Sunday and 2026-07-29 a Wednesday. Everywhere.
    expect(weekdayOf('2026-08-02')).toBe(0);
    expect(weekdayName('2026-08-02')).toBe('Sunday');
    expect(weekdayOf('2026-07-29')).toBe(3);
    expect(weekdayName('2026-07-29')).toBe('Wednesday');
    expect(weekdayName('2026-08-01')).toBe('Saturday');
  });

  /**
   * REGRESSION GUARD. `new Date('2026-08-02')` is midnight UTC, which is still the 1st
   * of August in any negative-offset zone — read with getDay() rather than getUTCDay(),
   * every cell in the calendar would be labelled with the previous day's name, and the
   * grid would be one column out without anything looking broken.
   */
  it('is computed from the date parts, not from a local-time parse', () => {
    expect(weekdayOf('2026-08-02')).toBe(new Date(Date.UTC(2026, 7, 2)).getUTCDay());
  });
});

/**
 * Worked time, as hours and minutes.
 *
 * The columns printed one decimal place — 8.7 — which is not a length of time anybody
 * works, and turning it back into 8:42 is a conversion people get wrong in their heads.
 * These are the assertions that keep the padding and the rounding honest, because both
 * fail silently: a wrong pad only shows as a column that stops lining up, and a wrong
 * remainder as a figure that is plausible and off by minutes.
 */
describe('formatWorkedHours', () => {
  it('writes hours and minutes, not a fraction of an hour', () => {
    // 8.7 decimal hours — the value that prompted this. It is 8h 42m, not 8h 70m.
    expect(formatWorkedHours(522)).toBe('08:42');
    expect(formatWorkedHours(480)).toBe('08:00');
    expect(formatWorkedHours(485)).toBe('08:05');
  });

  it('pads the hours so a column of them lines up', () => {
    // With .tnum, equal width is what makes the colons align down the column — the
    // whole reason it is a column rather than a sentence.
    expect(formatWorkedHours(0)).toBe('00:00');
    expect(formatWorkedHours(59)).toBe('00:59');
    expect(formatWorkedHours(60)).toBe('01:00');
  });

  it('does not truncate a total past 24 hours', () => {
    // A month's worth, summed for a group heading. Wrapping at 24 would quietly
    // report 164 hours as 20.
    expect(formatWorkedHours(9870)).toBe('164:30');
  });

  it('clamps a negative, rather than printing two minus signs', () => {
    // Only reachable through a bug upstream — and "-1:-30" would be a second bug
    // printed on top of the first.
    expect(formatWorkedHours(-90)).toBe('00:00');
  });
});

/**
 * The inverse, for the working-hours rules an owner TYPES.
 *
 * This decides what number is written to `min_full_day_minutes` and
 * `min_half_day_minutes` — the thresholds `deriveDayStatus` judges every day against. A
 * parser that guesses turns a typo into a month of wrong attendance, and nothing about
 * the screen would look broken while it happened.
 */
describe('parseWorkedHours', () => {
  it('round-trips whatever formatWorkedHours produced', () => {
    // The pair is used together on one field: format into the box, parse back out.
    for (const minutes of [0, 59, 60, 240, 464, 480, 1439, 1440]) {
      expect(parseWorkedHours(formatWorkedHours(minutes))).toBe(minutes);
    }
  });

  it('reads H:MM, padded or not', () => {
    expect(parseWorkedHours('7:44')).toBe(464);
    expect(parseWorkedHours('07:44')).toBe(464);
    expect(parseWorkedHours('0:30')).toBe(30);
  });

  it('takes a bare number as whole HOURS', () => {
    // What people type when the answer is round. Reading '8' as eight minutes would be
    // technically defensible and completely wrong about what was meant.
    expect(parseWorkedHours('8')).toBe(480);
    expect(parseWorkedHours('0')).toBe(0);
  });

  it('ignores surrounding space', () => {
    expect(parseWorkedHours('  7:44  ')).toBe(464);
  });

  it('returns null for input that is still being typed', () => {
    /*
     * THE LOAD-BEARING CASE. This runs on every keystroke, so these are the normal
     * states of a box somebody is editing, not errors. Null tells the caller to keep the
     * last good value and leave the text alone — anything else rewrites the field under
     * the cursor, which is how '7:4' on the way to '7:44' becomes '7:04'.
     */
    expect(parseWorkedHours('')).toBeNull();
    expect(parseWorkedHours('7:')).toBeNull();
    expect(parseWorkedHours(':')).toBeNull();
  });

  it('refuses minutes past 59 rather than carrying them', () => {
    // '7:75' is a typo. Reading it as 8:15 would silently save something nobody typed.
    expect(parseWorkedHours('7:75')).toBeNull();
    expect(parseWorkedHours('7:60')).toBeNull();
  });

  it('refuses a total longer than a day', () => {
    // 1440 is the ceiling RulesUpdateRequest enforces. Letting it through would fail the
    // whole PATCH — and this form saves every rule on the page in one.
    expect(parseWorkedHours('24:00')).toBe(1440);
    expect(parseWorkedHours('24:01')).toBeNull();
    expect(parseWorkedHours('99')).toBeNull();
  });

  it('refuses anything that is not a duration', () => {
    expect(parseWorkedHours('abc')).toBeNull();
    expect(parseWorkedHours('-1:00')).toBeNull();
    expect(parseWorkedHours('7.5')).toBeNull();
    expect(parseWorkedHours('7:44:00')).toBeNull();
  });
});

/**
 * The same total, written for a place with no column heading over it.
 *
 * THE FAILURE THIS GUARDS AGAINST IS A MISREADING, not a wrong number. On a phone row
 * the worked total sits beside the two clock times it came from — `09:12 – 18:04 · …` —
 * and in that sentence a bare `08:52` is a third time of day. The units are the only
 * thing making it a length, so an edit that "tidied" them back to the padded form would
 * produce a row that is entirely correct and reads as a shift ending at ten to nine in
 * the morning.
 */
describe('formatWorkedDuration', () => {
  it('spells the units, because there is no heading to carry them', () => {
    expect(formatWorkedDuration(532)).toBe('8h 52m');
    expect(formatWorkedDuration(480)).toBe('8h 00m');
  });

  it('pads the minutes and not the hours', () => {
    // '8h 5m' reads as a typo; '08h 05m' is a column format, and this is a sentence.
    expect(formatWorkedDuration(485)).toBe('8h 05m');
    expect(formatWorkedDuration(59)).toBe('0h 59m');
    expect(formatWorkedDuration(0)).toBe('0h 00m');
  });

  it('does not wrap past 24 hours, and clamps a negative', () => {
    expect(formatWorkedDuration(9870)).toBe('164h 30m');
    expect(formatWorkedDuration(-90)).toBe('0h 00m');
  });

  it('agrees with the column format on the same minutes', () => {
    // The two run side by side — the table uses one, the phone card the other — and a
    // day that reported different totals in the two places would be unarguable proof to
    // the reader that one of them is lying.
    for (const minutes of [0, 1, 59, 60, 485, 532, 9870]) {
      const [h, m] = formatWorkedHours(minutes).split(':') as [string, string];
      expect(formatWorkedDuration(minutes)).toBe(`${Number(h)}h ${m}m`);
    }
  });
});

import { describe, expect, it } from 'vitest';
import { offlineDay } from '../src/punch/lastDay';
import { beforeNightCutoff, todayState, type AttendanceResponse } from '../src/punch/today';
import { ZONE } from './fixtures';

const day = (today: string, openOn: string | null): AttendanceResponse => ({
  today,
  timezone: ZONE,
  period: { from: today, to: today },
  openShift: openOn ? { id: 's', workDate: openOn, firstIn: `${openOn}T16:30:00Z`, workedMinutes: 0 } : null,
  rows: [],
});
const queued = (direction: 'in' | 'out', punchedAt: string, workDate: string) => ({ direction, punchedAt, workDate });
const TODAY = '2026-12-25';

describe('opened with no signal after midnight', () => {
  it("offers check-out for last night's shift, known to the server", () => {
    const offline = offlineDay(day('2026-12-24', '2026-12-24'), TODAY, ZONE, true);
    expect(todayState(offline, [], true)).toMatchObject({ kind: 'live', overnight: true, workDate: '2026-12-24' });
  });

  it("offers check-out for last night's shift, still queued on the phone", () => {
    const checkIn = queued('in', '2026-12-24T16:30:00Z', '2026-12-24');
    const offline = offlineDay(null, TODAY, ZONE, true);
    expect(todayState(offline, [checkIn], true)).toMatchObject({ kind: 'live', overnight: true });
  });

  it('leaves today open for tonight once last night is checked out', () => {
    const offline = offlineDay(day('2026-12-24', '2026-12-24'), TODAY, ZONE, true);
    const out = queued('out', '2026-12-24T20:00:00Z', TODAY);
    expect(todayState(offline, [out], true).kind).toBe('not_started');
    const tonight = queued('in', '2026-12-25T16:30:00Z', TODAY);
    expect(todayState(offline, [out, tonight], false)).toMatchObject({ kind: 'live', overnight: false });
  });

  it('starts a new day after the cut-off, when the server has closed the old shift', () => {
    const offline = offlineDay(day('2026-12-24', '2026-12-24'), TODAY, ZONE, false);
    expect(todayState(offline, [queued('in', '2026-12-24T16:30:00Z', '2026-12-24')], false).kind).toBe('not_started');
  });

  it('ignores a shift older than yesterday', () => {
    expect(offlineDay(day('2026-12-22', '2026-12-22'), TODAY, ZONE, true).openShift).toBeNull();
  });
});

it("keeps a day shift's check-in and check-out as one finished day", () => {
  const punches = [queued('in', '2026-12-25T03:30:00Z', TODAY), queued('out', '2026-12-25T12:30:00Z', TODAY)];
  expect(todayState(day(TODAY, null), punches).kind).toBe('checked_out');
});

it("uses the company's own night cut-off, or 04:00", () => {
  const at = (utc: string) => new Date(`2026-12-24T${utc}:00Z`);
  expect(beforeNightCutoff(at('22:29'), { timezone: ZONE })).toBe(true); // 03:59
  expect(beforeNightCutoff(at('22:30'), { timezone: ZONE })).toBe(false); // 04:00
  expect(beforeNightCutoff(at('23:30'), { timezone: ZONE, nightCutoff: '10:00' })).toBe(true); // 05:00
});

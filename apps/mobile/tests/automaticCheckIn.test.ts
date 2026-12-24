import { describe, expect, it, vi } from 'vitest';
import { accepted, fixAt, refreshed, rules, sentPunches, signIn, user, ZONE } from './fixtures';
import { phone } from './phone';

/** Thursday 24 December 2026, 08:55 in the office's zone. */
const ARRIVING = new Date('2026-12-24T03:25:00Z');

async function wake(trigger: 'geofence' | 'periodic', at = ARRIVING, own: Partial<typeof rules> = {}, punch: { status?: number; body: unknown } = accepted) {
  signIn();
  phone.secure['vision.autoOn'] = user.id;
  phone.secure['vision.autoContext'] = JSON.stringify({ userId: user.id, rules: { ...rules, ...own }, savedAt: '' });
  phone.reply = (path) => {
    if (path === '/auth/refresh') return refreshed;
    if (path === '/me/rules') return { body: { ...rules, ...own } };
    if (path === '/me/notices') return { body: { holidays: [] } };
    if (path === '/me/attendance') {
      const today = '2026-12-24';
      return { body: { today, timezone: ZONE, period: { from: today, to: today }, openShift: null, rows: [] } };
    }
    return punch;
  };
  const { backgroundCheck } = await import('../src/auto/attempt');
  await backgroundCheck(trigger, at);
  return sentPunches();
}

describe('automatic check-in, app closed, office area 30 m', () => {
  it.each(['geofence', 'periodic'] as const)('does nothing 90 m away (%s)', async (trigger) => {
    phone.lastKnown = fixAt(90);
    phone.currentFix = async () => fixAt(90);
    expect(await wake(trigger)).toEqual([]);
    // The day is not used up: a later wake-up, inside, still checks in.
    expect(phone.secure['vision.autoCheckin']).toBeUndefined();
  });

  it.each(['geofence', 'periodic'] as const)('checks in inside the area (%s)', async (trigger) => {
    phone.lastKnown = fixAt(10);
    expect(await wake(trigger)).toEqual(['/attendance/check-in']);
  });

  it('takes a new fix on arrival when the last one was from outside', async () => {
    phone.lastKnown = fixAt(90);
    phone.currentFix = async () => fixAt(10);
    expect(await wake('geofence')).toEqual(['/attendance/check-in']);
  });

  it('checks in on the office Wi-Fi when GPS is poor indoors', async () => {
    phone.lastKnown = fixAt(90, 200);
    phone.wifi = { ssid: 'Office', bssid: 'aa:bb:cc:dd:ee:01' };
    expect(await wake('geofence')).toEqual(['/attendance/check-in']);
  });
});

describe('arriving after the half-day time (09:15), app closed', () => {
  const LATE = new Date('2026-12-24T05:00:00Z'); // 10:30
  const wakeLate = (own: Partial<typeof rules>, punch?: { status?: number; body: unknown }) => {
    vi.useFakeTimers({ now: LATE, toFake: ['Date'] });
    phone.lastKnown = fixAt(10);
    return wake('periodic', LATE, own, punch);
  };
  const alarms = () => [...phone.scheduled].filter(([id]) => id.includes('late-reason')).map(([, at]) => at.toISOString());

  it('reason optional: checks in and asks nothing', async () => {
    expect(await wakeLate({ lateReasonRequired: false })).toEqual(['/attendance/check-in']);
    expect(phone.notifications).toEqual(['Checked in']);
    expect(alarms()).toEqual([]);
  });

  it('reason required: checks in all the same, and asks twice more until it is written', async () => {
    expect(await wakeLate({ lateReasonRequired: true })).toEqual(['/attendance/check-in']);
    expect(phone.notifications).toEqual(['Checked in']);
    expect(alarms()).toEqual(['2026-12-24T06:00:00.000Z', '2026-12-24T09:00:00.000Z']);
    const { remindLateReason } = await import('../src/auto/notify');
    await remindLateReason(LATE.toISOString());
    expect(alarms()).toHaveLength(2);
    await remindLateReason(null);
    expect(alarms()).toEqual([]);
  });

  it('keeps the check-in when the server has a fault', async () => {
    const { outbox } = await import('../src/punch/outbox');
    await wakeLate({}, { status: 500, body: { error: { code: 'INTERNAL', message: 'x' } } });
    expect(outbox.getSnapshot().entries).toHaveLength(1);
  });

  it('does not keep one the server refused', async () => {
    const { outbox } = await import('../src/punch/outbox');
    await wakeLate({}, { status: 403, body: { error: { code: 'SCAN_ONLY', message: 'x' } } });
    expect(outbox.getSnapshot().entries).toEqual([]);
    expect(phone.notifications).toEqual([]);
  });
});

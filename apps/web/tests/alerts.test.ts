/**
 * The two dashboards' alerts: what is listed, how urgent it is, and who may see it.
 *
 * Every failure here is a silent one — an expired domain sorted under a holiday is an
 * alert nobody read — so the order and the levels are pinned, not just the presence.
 */

import { describe, expect, it } from 'vitest';
import {
  awayWords,
  employeeAlerts,
  expiryWords,
  ownerAlerts,
  type AttentionData,
  type EmployeeAlertInput,
  type NeedsYouData,
} from '../lib/alerts';
import { employeeFeatures, ownerFeatures } from '../lib/features';

const NOTHING: NeedsYouData = {
  pendingJoins: 0,
  pendingLeave: 0,
  lateNoReason: 0,
  deviceAlerts: 0,
  unsetSalary: 0,
};

const QUIET: AttentionData = {
  photoRequests: 0,
  checkoutAnswers: 0,
  subscriptions: { expired: 0, dueSoon: 0, next: [] },
  holidays: [],
};

const sub = (daysLeft: number, autoRenew = false, id = String(daysLeft)) => ({
  id,
  name: 'Company domain',
  expiryDate: '2026-12-21',
  daysLeft,
  autoRenew,
});

const withSubs = (
  next: ReturnType<typeof sub>[],
  expired = 0,
  dueSoon = next.length - expired,
): AttentionData => ({ ...QUIET, subscriptions: { expired, dueSoon, next } });

describe("the owner's alerts", () => {
  it('lists nothing when nothing is waiting — not a row of zeros', () => {
    expect(ownerAlerts(NOTHING, QUIET, null)).toEqual([]);
  });

  it('is urgent about a subscription that has run out, or will within the week', () => {
    const level = (daysLeft: number, autoRenew = false) =>
      ownerAlerts(NOTHING, withSubs([sub(daysLeft, autoRenew)]), null)[0]?.level;
    expect(level(-3)).toBe('urgent');
    expect(level(0)).toBe('urgent');
    expect(level(7)).toBe('urgent');
    expect(level(8)).toBe('soon');
  });

  it('is calmer about one that renews by itself, until it has actually lapsed', () => {
    const level = (daysLeft: number) =>
      ownerAlerts(NOTHING, withSubs([sub(daysLeft, true)]), null)[0]?.level;
    expect(level(20)).toBe('info');
    expect(level(3)).toBe('soon');
    // Set to renew, and it did not: that is the failed card, and it is urgent.
    expect(level(-1)).toBe('urgent');
  });

  it('counts the subscriptions it did not name', () => {
    const alerts = ownerAlerts(NOTHING, withSubs([sub(-2), sub(3)], 4, 5), null);
    const more = alerts.find((a) => a.key === 'subscriptions-more');
    expect(more?.title).toBe('7 more subscriptions running out');
  });

  it('puts what is broken above what is waiting, and what is waiting above news', () => {
    const alerts = ownerAlerts(
      { ...NOTHING, pendingLeave: 2, lateNoReason: 3 },
      {
        ...withSubs([sub(-1)], 1),
        holidays: [{ date: '2026-12-25', name: 'Christmas Day', daysAway: 6 }],
      },
      null,
    );
    expect(alerts.map((a) => a.level)).toEqual(['urgent', 'soon', 'info', 'info']);
    expect(alerts[0]?.href).toBe('/owner/subscriptions');
  });

  it('mentions a holiday only when it is close', () => {
    const at = (daysAway: number) =>
      ownerAlerts(
        NOTHING,
        { ...QUIET, holidays: [{ date: '2026-12-25', name: 'Christmas Day', daysAway }] },
        null,
      );
    expect(at(7)).toHaveLength(1);
    expect(at(8)).toHaveLength(0);
  });

  it('gives a delegate only the alerts whose screen they may open', () => {
    const alerts = ownerAlerts(
      { ...NOTHING, pendingJoins: 1, deviceAlerts: 1, unsetSalary: null },
      { ...QUIET, photoRequests: null, checkoutAnswers: 2, subscriptions: null },
      ['dashboard', 'attendance'],
    );
    expect(alerts.map((a) => a.href)).toEqual(['/owner/attendance']);
  });

  it('every alert leads to a console screen', () => {
    const alerts = ownerAlerts(
      { pendingJoins: 1, pendingLeave: 1, lateNoReason: 1, deviceAlerts: 1, unsetSalary: 1 },
      { ...withSubs([sub(2)]), photoRequests: 1, checkoutAnswers: 1 },
      null,
    );
    expect(alerts).toHaveLength(8);
    for (const alert of alerts) expect(alert.href).toMatch(/^\/owner\//);
    expect(new Set(alerts.map((a) => a.key)).size).toBe(alerts.length);
  });
});

describe("the employee's alerts", () => {
  const input = (over: Partial<EmployeeAlertInput> = {}): EmployeeAlertInput => ({
    today: '2026-12-16',
    notCheckedIn: false,
    pendingLeave: [],
    decidedLeave: [],
    upcomingHolidays: [],
    notices: null,
    ...over,
  });

  it('says nothing when there is nothing, and while the notices are still loading', () => {
    expect(employeeAlerts(input())).toEqual([]);
  });

  it('asks about a missing check-out before anything else', () => {
    const alerts = employeeAlerts(
      input({
        notCheckedIn: true,
        notices: { unread: 1, announcement: null, checkoutAsk: { workDate: '2026-12-15' } },
      }),
    );
    expect(alerts.map((a) => a.key)).toEqual(['checkout', 'checkin', 'unread']);
    expect(alerts[0]?.title).toContain('15-12-2026');
  });

  it('does not count an urgent notice twice', () => {
    const alerts = employeeAlerts(
      input({ notices: { unread: 1, announcement: { title: 'Office shut tomorrow' } } }),
    );
    expect(alerts.map((a) => a.key)).toEqual(['announcement']);
  });

  it('tells a person how their leave was decided', () => {
    const leave = { id: 'x', fromDate: '2026-12-18', toDate: '2026-12-19' };
    const [yes] = employeeAlerts(input({ decidedLeave: [{ ...leave, status: 'approved' }] }));
    const [no] = employeeAlerts(input({ decidedLeave: [{ ...leave, status: 'rejected' }] }));
    expect(yes).toMatchObject({ title: 'Your leave was approved', level: 'info' });
    expect(no).toMatchObject({ title: 'Your leave was not approved', level: 'soon' });
    expect(no?.detail).toBe('18-12-2026 to 19-12-2026');
  });
});

describe('words', () => {
  it('counts days the way a person says them', () => {
    expect([-5, -1, 0, 1, 6].map(expiryWords)).toEqual([
      'expired 5 days ago',
      'expired yesterday',
      'expires today',
      'expires tomorrow',
      'expires in 6 days',
    ]);
    expect([0, 1, 4].map(awayWords)).toEqual(['today', 'tomorrow', 'in 4 days']);
  });
});

describe('the sheet of screens', () => {
  const facts = {
    now: { headcount: 10, live: 4, late: 1 },
    workdayStart: '09:30',
    needsYou: NOTHING,
    attention: QUIET,
    net: null,
  };

  it('links an owner to every screen once, and a delegate to theirs', () => {
    const all = ownerFeatures({ ...facts, areas: null });
    expect(new Set(all.map((f) => f.href)).size).toBe(all.length);
    expect(all.map((f) => f.href)).toContain('/owner/subscriptions');

    const some = ownerFeatures({ ...facts, areas: ['dashboard', 'attendance'] });
    expect(some.map((f) => f.href)).toContain('/owner/attendance');
    expect(some.map((f) => f.href)).not.toContain('/owner/subscriptions');
  });

  it('marks the screens with something waiting', () => {
    const tiles = ownerFeatures({
      ...facts,
      areas: null,
      attention: withSubs([sub(3)]),
      needsYou: { ...NOTHING, pendingLeave: 2 },
    });
    const marked = tiles.filter((f) => f.attention).map((f) => f.href);
    expect(marked.sort()).toEqual(['/owner/requests', '/owner/subscriptions']);
  });

  it('does not call an unset salary a salary of nothing', () => {
    const payroll = employeeFeatures({
      liveStatus: null,
      shiftStart: null,
      workedMinutes: 0,
      lateDays: 0,
      payable: null,
      unread: 0,
      nextHoliday: null,
    }).find((f) => f.href === '/employee/salary');
    expect(payroll?.note).toBe('Salary not set yet');
  });
});

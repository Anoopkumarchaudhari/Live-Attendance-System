import { describe, expect, it } from 'vitest';
import { DELEGATE_AREAS } from '@liveattendance/shared';
import { areaOf, permittedNav, viewOnlyHere } from '../lib/delegateNav';

/**
 * The owner console's navigation, as ConsoleShell declares it.
 *
 * Copied rather than imported because the shell is a client component pulling in the
 * whole console tree, and these tests run in a bare node environment. The copy is
 * checked against the real list below, so it cannot drift silently.
 */
const NAV = [
  { href: '/owner/dashboard', label: 'Dashboard' },
  { href: '/owner/employees', label: 'Employees' },
  { href: '/owner/requests', label: 'Requests' },
  { href: '/owner/attendance', label: 'Attendance' },
  { href: '/owner/live', label: 'Live' },
  { href: '/owner/salary', label: 'Payroll' },
  { href: '/owner/leaderboard', label: 'Leaderboard' },
  { href: '/owner/rules', label: 'Rules' },
  { href: '/owner/holidays', label: 'Holidays' },
  { href: '/owner/announcements', label: 'Notifications' },
  { href: '/owner/offer-letter', label: 'Offer letter' },
  { href: '/owner/leaving-letter', label: 'Leaving letter' },
  { href: '/owner/subscriptions', label: 'Subscriptions' },
] as const;

/**
 * The screens ConsoleShell lists behind Settings instead of in the sidebar. A separate
 * list there, so a separate copy here — and filtered by the same function.
 */
const SETTINGS_NAV = [
  { href: '/owner/profile', label: 'Profile' },
  { href: '/owner/permissions', label: 'Permissions' },
] as const;

const labels = (items: readonly { label: string }[]) => items.map((i) => i.label);

describe('areaOf', () => {
  it('takes the area from the href', () => {
    expect(areaOf('/owner/attendance')).toBe('attendance');
    // A deeper page belongs to the screen it sits under — the "view only" note reads the
    // current pathname, which is not always a nav root.
    expect(areaOf('/owner/attendance/abc/evidence')).toBe('attendance');
    expect(areaOf('/owner/offer-letter')).toBe('offer-letter');
    expect(areaOf('/owner/salary?period=2026-08')).toBe('salary');
  });

  it('reads the HREF, never the label', () => {
    // "Notifications" is labelled nothing like its area. A hand-written label->area map is
    // exactly the drift this avoids.
    expect(areaOf('/owner/announcements')).toBe('announcements');
  });

  it('returns null for anything that is not an owner-console screen', () => {
    expect(areaOf('/employee/live')).toBeNull();
    expect(areaOf('/owner')).toBeNull();
    expect(areaOf('/')).toBeNull();
  });
});

describe('permittedNav', () => {
  it('leaves an owner the whole navigation', () => {
    // An owner has NO permission list — undefined means "not a delegate", and must not
    // be confused with a delegate granted nothing.
    expect(permittedNav(NAV, undefined)).toHaveLength(NAV.length);
  });

  it('offers a delegate only the screens they were granted', () => {
    expect(labels(permittedNav(NAV, ['attendance', 'live']))).toEqual([
      'Attendance',
      'Live',
    ]);
  });

  it('shows a delegate granted nothing an empty navigation, not a full one', () => {
    // The distinction the `?? []` mistake destroys, in the other direction.
    expect(permittedNav(NAV, [])).toEqual([]);
  });

  it('keeps the declared order rather than the granted order', () => {
    // The rail should read the same for everybody who can see a given pair of screens.
    expect(labels(permittedNav(NAV, ['live', 'dashboard']))).toEqual([
      'Dashboard',
      'Live',
    ]);
  });

  it('offers the letters and Subscriptions once the owner grants them', () => {
    // Owner-only until 0038; now the owner's call, screen by screen, like the rest.
    expect(labels(permittedNav(NAV, ['offer-letter', 'subscriptions']))).toEqual([
      'Offer letter',
      'Subscriptions',
    ]);
  });

  it('NEVER offers Permissions or Profile, whatever is in the list', () => {
    /*
     * Neither is in DELEGATE_AREAS, so neither can be granted — and a session whose list
     * named one would not survive token verification anyway (see the delegates API test).
     * Asserted regardless, because it is the contract of THIS function rather than a
     * consequence of a schema in another package: it never returns a screen an owner
     * could not have granted.
     */
    const overreaching = [...DELEGATE_AREAS, 'permissions', 'profile'];
    const shown = labels(permittedNav(NAV, overreaching));
    expect(shown).not.toContain('Permissions');
    expect(shown).not.toContain('Profile');
    // Everything a delegate CAN be granted still comes through.
    expect(shown).toHaveLength(DELEGATE_AREAS.length);

    /*
     * THE SAME ANSWER FROM THE SETTINGS SHEET, which is where those two screens are
     * listed now. Moving them out of the sidebar must not have moved them out from
     * behind this rule: a delegate's Settings sheet has no screens in it at all.
     */
    expect(permittedNav(SETTINGS_NAV, overreaching)).toEqual([]);
    expect(permittedNav(SETTINGS_NAV, [])).toEqual([]);
  });

  it('gives an owner both settings screens', () => {
    expect(labels(permittedNav(SETTINGS_NAV, undefined))).toEqual(['Profile', 'Permissions']);
  });

  it('covers every grantable area with exactly one nav entry', () => {
    /*
     * THE DRIFT TEST, and the reason the NAV copy above is safe.
     *
     * A screen added to DELEGATE_AREAS without a nav entry is a permission an owner can
     * grant that leads nowhere; a nav entry whose area is not grantable is a link that
     * 403s for every delegate. Both are silent, and both are caught here.
     */
    const navAreas = NAV.map((item) => areaOf(item.href)).filter(
      (area): area is string => area !== null,
    );

    for (const area of DELEGATE_AREAS) {
      expect(navAreas, `${area} is grantable but has no nav entry`).toContain(area);
    }

    // Every sidebar screen is grantable now; only the two Settings screens are owner-only.
    const notGrantable = navAreas.filter(
      (area) => !(DELEGATE_AREAS as readonly string[]).includes(area),
    );
    expect(notGrantable).toEqual([]);

    // And neither settings screen is grantable either — they are owner-only by design.
    for (const item of SETTINGS_NAV) {
      expect(DELEGATE_AREAS as readonly string[]).not.toContain(areaOf(item.href));
    }
  });
});

describe('viewOnlyHere', () => {
  it('says nothing to an owner, who has no lists', () => {
    expect(viewOnlyHere('/owner/holidays', undefined, undefined)).toBe(false);
  });

  it('warns a delegate who may view a screen but not change it', () => {
    expect(viewOnlyHere('/owner/holidays', ['holidays'], [])).toBe(true);
    // Including a page deeper inside that screen.
    expect(viewOnlyHere('/owner/attendance/abc', ['attendance'], ['holidays'])).toBe(true);
  });

  it('says nothing where they may change it', () => {
    expect(viewOnlyHere('/owner/holidays', ['holidays'], ['holidays'])).toBe(false);
  });

  it('says nothing on a report, where there is nothing to change', () => {
    for (const report of ['/owner/dashboard', '/owner/salary']) {
      expect(viewOnlyHere(report, ['dashboard', 'live', 'salary'], [])).toBe(false);
    }
  });

  it('says so on Live, where the card scanner is the change (0040)', () => {
    expect(viewOnlyHere('/owner/live', ['live'], [])).toBe(true);
    expect(viewOnlyHere('/owner/live', ['live'], ['live'])).toBe(false);
  });

  it('says nothing on a screen they cannot open at all — the server answers that one', () => {
    expect(viewOnlyHere('/owner/rules', ['holidays'], [])).toBe(false);
  });
});

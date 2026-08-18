/**
 * Which console screens a delegate is offered.
 *
 * NOT A CONTROL — the server is. `requireOwner` refuses any `/owner/<area>` GET whose
 * area is missing from the account's permission list (403 NOT_PERMITTED) and refuses
 * every non-GET outright (403 READ_ONLY_ACCOUNT), whatever this function returns. What
 * this fixes is a navigation that offered twelve destinations to somebody granted two, so
 * ten of them answered with an error page. A menu that is mostly traps teaches people to
 * distrust the two entries that work.
 *
 * THE AREA IS DERIVED FROM THE HREF, and that is the point of doing it this way rather
 * than with a hand-written table. `DELEGATE_AREAS` are URL segments precisely so the
 * server can map a path straight to a permission — `/owner/attendance/x/evidence` ->
 * 'attendance' — so taking the same segment from the same href means this cannot drift
 * from what the guard will decide. A screen renamed in the nav (Notices, whose href is
 * still `/owner/announcements`) stays correct for free, because the label was never
 * consulted.
 *
 * IN lib/ AND NOT INSIDE THE SHELL because the failure is silent in both directions: too
 * few entries and a delegate cannot reach a screen they were granted, too many and they
 * are back to clicking into 403s. Neither shows up as a crash, and there is no DOM test
 * setup in this app — a rule left in a component is a rule nothing can check. Same
 * reasoning as lib/syncBadge.ts.
 */

import { DELEGATE_AREAS } from '@liveattendance/shared';

/** The screens an owner can actually grant. Anything else is not a permission at all. */
const GRANTABLE: ReadonlySet<string> = new Set(DELEGATE_AREAS);

/** The `/owner/<area>` segment a console href belongs to, or null if it is not one. */
export function areaOf(href: string): string | null {
  return /^\/owner\/([^/?#]+)/.exec(href)?.[1] ?? null;
}

/**
 * Filters a nav list to what this session may open.
 *
 * @param permissions The account's granted areas, or `undefined` for an owner — who has
 *   no permission list because they are not restricted by one. Undefined therefore means
 *   "not a delegate, show everything", and an EMPTY ARRAY means a delegate granted
 *   nothing, which correctly shows nothing. Those two must never collapse into each
 *   other: `permissions ?? []` would hide the entire navigation from every owner, and
 *   `permissions?.length ? … : all` would show a nothing-granted delegate the full menu.
 */
export function permittedNav<T extends { href: string }>(
  nav: readonly T[],
  permissions: readonly string[] | undefined,
): T[] {
  if (!permissions) return [...nav];

  return nav.filter((item) => {
    const area = areaOf(item.href);
    if (area === null) return false;

    /*
     * BOTH GRANTABLE AND GRANTED.
     *
     * The first half is belt-and-braces, and it is worth being clear that it is: an
     * ungrantable area cannot reach this function. `AccessTokenClaims` parses the
     * permissions claim as `z.array(DelegateArea)`, so a session whose list named
     * `permissions` or `profile` would fail token verification outright and this
     * navigation would never render for it. The delegates test pins that down.
     *
     * It stays because it makes THIS function's contract true on its own terms —
     * "never returns a screen an owner could not grant" — rather than true by way of a
     * proof that runs through a token schema in another package. That is a property worth
     * being able to test here, and it costs one set lookup per item.
     */
    return GRANTABLE.has(area) && permissions.includes(area);
  });
}

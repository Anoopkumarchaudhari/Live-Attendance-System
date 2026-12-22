import { DELEGATE_AREAS, type DelegateArea } from '@liveattendance/shared';

/**
 * WHICH SCREEN EACH OWNER-CONSOLE ROUTE BELONGS TO — the whole of what a delegate's
 * permission list is checked against.
 *
 * WHY A TABLE AND NOT THE URL. The guard used to read the area off the path:
 * `/owner/attendance/x` -> 'attendance'. That was right for the screens whose endpoints
 * share their name, and quietly wrong for the rest. Requests reads `/owner/leave` and
 * `/owner/photo-requests`; the letters live at `/owner/letters/:kind`; Attendance needs
 * the roster from `/owner/employees`. While a delegate could only read, the cost was a
 * screen that half-loaded. Now that a permission can be the power to approve leave, a
 * route answering to the wrong screen is a grant nobody gave — so every route is named
 * here, against the screens whose buttons actually call it.
 *
 * FAIL CLOSED. A route missing from this table is refused to every delegate, whatever
 * they were granted. Forgetting to add a new route makes it owner-only, which is the safe
 * way round; the delegates test lists every /owner route and fails on one that is in
 * neither this table nor OWNER_ONLY_ROUTES, so the omission is noticed rather than lived
 * with.
 *
 * THE METHOD DECIDES THE LEVEL. A GET needs the screen on the view list; anything else
 * needs it on the change list. That includes the one POST that only reads —
 * revealing a saved subscription password — which is exactly the step that should need
 * more than "may look at the list".
 *
 * Keys are `METHOD /path` with the route's own parameter names, as Fastify reports them
 * in `req.routeOptions.url` (less the /api prefix).
 */

/** The screens a route answers to — fixed, or worked out from its parameters. */
type AreaRule =
  readonly DelegateArea[] | ((params: Record<string, string>) => readonly DelegateArea[]);

/**
 * `/owner/letters/:kind/...` belongs to whichever letter `kind` names. An unknown kind
 * belongs to nothing, and the route's own validation refuses it for the owner too.
 */
const letterOfKind: AreaRule = (params) =>
  params.kind === 'offer'
    ? ['offer-letter']
    : params.kind === 'leaving'
      ? ['leaving-letter']
      : [];

const BOTH_LETTERS: readonly DelegateArea[] = ['offer-letter', 'leaving-letter'];

/**
 * The roster's screens. Several screens pick people from it — Attendance and Salary
 * filter by person, Notifications chooses recipients, a letter names its recipient —
 * so any of them may read it. Pay is removed from it for the ones that would not
 * otherwise see pay; see ROSTER_PAY_AREAS.
 */
const ROSTER: readonly DelegateArea[] = [
  'employees',
  'attendance',
  'salary',
  'announcements',
  'offer-letter',
  'leaving-letter',
  // The Rules screen's groups are lists of names to tick (0039); pay stays blanked for
  // it, as for every area outside ROSTER_PAY_AREAS.
  'rules',
];

export const DELEGATE_ROUTES: Readonly<Record<string, AreaRule>> = {
  // Dashboard
  'GET /owner/dashboard': ['dashboard'],
  'GET /owner/dashboard/day/:date': ['dashboard'],
  'GET /owner/dashboard/tile/:tile': ['dashboard'],

  // Employees — the roster, and what is changed from it: department, status, salary.
  'GET /owner/employees': ROSTER,
  'GET /owner/employees/pending': ['employees', 'requests'],
  /*
   * The QR join link lives on the Employees screen, so whoever runs hiring there may
   * show it (view) and replace it (change). A request it produces still has to be
   * approved on Requests, which is a separate grant.
   */
  'GET /owner/join-link': ['employees'],
  'POST /owner/join-link/rotate': ['employees'],
  'GET /owner/employees/:id/compensation': ['employees'],
  'GET /owner/employees/:id/card': ['employees'],
  'GET /owner/employees/card-context': ['employees'],
  'PATCH /owner/employees/:id/department': ['employees'],
  'PATCH /owner/employees/:id/joining-date': ['employees'],
  'PATCH /owner/employees/:id/status': ['employees'],
  'POST /owner/employees/:id/unlock': ['employees'],
  'POST /owner/employees/:id/compensation': ['employees'],

  // Requests — join requests, leave, and photo changes, all decided on one screen.
  'GET /owner/requests/count': ['requests'],
  'GET /owner/employees/decisions': ['requests'],
  'GET /owner/leave': ['requests'],
  'GET /owner/photo-requests': ['requests'],
  'POST /owner/employees/:id/approve': ['requests'],
  'POST /owner/employees/:id/reject': ['requests'],
  'POST /owner/leave/:id/decision': ['requests'],
  'POST /owner/photo-requests/:id/decision': ['requests'],

  // Attendance — the register, its evidence, corrections and the review queue. Live
  // draws today's table from the same read.
  'GET /owner/attendance': ['attendance', 'live'],
  'GET /owner/attendance/:id/evidence': ['attendance'],
  'PATCH /owner/attendance/:id': ['attendance'],
  'POST /owner/attendance/:id/status': ['attendance'],
  'PUT /owner/attendance/:id/reason': ['attendance'],
  'DELETE /owner/attendance/:id/reason': ['attendance'],
  'POST /owner/attendance/:id/resolve': ['attendance'],
  'POST /owner/checkout-claims/:id/decide': ['attendance'],

  /*
   * The company's name, address and logo — the letterhead on a printed register and on
   * every letter. Read-only here whatever the grant: changing them is the owner's
   * Profile, which is never delegated.
   */
  'GET /owner/profile': ['attendance', 'offer-letter', 'leaving-letter'],

  // Salary — a report. Nothing on it writes.
  'GET /owner/salary': ['salary'],
  'GET /owner/salary/:id': ['salary'],
  'GET /owner/salary/export': ['salary'],
  'GET /owner/salary/slips': ['salary'],

  // Rules — Live reads them too, for whether a punch needs a face.
  'GET /owner/rules': ['rules', 'live'],
  // Live — the card scanner records a punch for whoever's card is shown, so it is a change.
  'POST /owner/live/scan': ['live'],
  'GET /owner/rules/overrides': ['rules'],
  'PATCH /owner/rules': ['rules'],

  // Holidays
  'GET /owner/holidays': ['holidays'],
  'PUT /owner/holidays/:date': ['holidays'],
  'DELETE /owner/holidays/:date': ['holidays'],

  // Notifications
  'GET /owner/announcements': ['announcements'],
  'GET /owner/announcements/:id/readers': ['announcements'],
  'POST /owner/announcements': ['announcements'],
  'PATCH /owner/announcements/:id': ['announcements'],
  'DELETE /owner/announcements/:id': ['announcements'],

  // Leaderboard
  'GET /owner/leaderboard': ['leaderboard'],
  'POST /owner/leaderboard/awards': ['leaderboard'],
  'DELETE /owner/leaderboard/awards/:id': ['leaderboard'],

  // Offer letter / Leaving letter
  'GET /owner/letters/:kind': letterOfKind,
  'PUT /owner/letters/:kind': letterOfKind,
  'PUT /owner/letters/:kind/design': letterOfKind,
  'GET /owner/letters/:kind/saved': letterOfKind,
  'POST /owner/letters/:kind/saved': letterOfKind,
  'GET /owner/letters/:kind/saved/:id': letterOfKind,
  'PUT /owner/letters/:kind/saved/:id': letterOfKind,
  'DELETE /owner/letters/:kind/saved/:id': letterOfKind,
  'GET /owner/letters/recipients/:id': BOTH_LETTERS,
  /*
   * ONE SIGNATURE AND STAMP FOR BOTH LETTERS (0029), saved from either designer. Either
   * letter's change access may save it — a delegate trusted to design the offer letter
   * who could not save its signature block would have a designer that errors on Save.
   */
  'PUT /owner/letters/signing': BOTH_LETTERS,

  // Subscriptions — the reveal is a POST, so it needs change access. See the header.
  'GET /owner/subscriptions': ['subscriptions'],
  'GET /owner/subscriptions/:id/renewals': ['subscriptions'],
  'POST /owner/subscriptions': ['subscriptions'],
  'PUT /owner/subscriptions/:id': ['subscriptions'],
  'DELETE /owner/subscriptions/:id': ['subscriptions'],
  'POST /owner/subscriptions/:id/renew': ['subscriptions'],
  'POST /owner/subscriptions/:id/password': ['subscriptions'],
};

/**
 * The /owner routes NO delegate may reach, at any level — named so the coverage test can
 * tell "deliberately owner-only" from "forgotten".
 *
 *   Permissions   the access-control configuration. A delegate able to change it could
 *                 grant themselves everything; able to read it, they learn which other
 *                 accounts exist and what each may do (0019).
 *   Profile       the owner's own identity, the company's legal details, and the audit
 *                 trail — which is the record of what delegates did.
 */
export const OWNER_ONLY_ROUTES: readonly string[] = [
  'GET /owner/permissions',
  'POST /owner/permissions',
  'PATCH /owner/permissions/:id',
  'DELETE /owner/permissions/:id',
  'POST /owner/permissions/:id/password',
  'PATCH /owner/profile',
  'PATCH /owner/company/details',
  'PATCH /owner/company/address',
  'PUT /owner/company/logo',
  'DELETE /owner/company/logo',
  'GET /owner/audit',
  // Office Wi-Fi (0046, officeWifi.routes.ts). Owner-only like the rest of the company's
  // own settings: a trusted router lets a phone skip the location check, so who may add
  // one is the owner's decision alone.
  'GET /owner/office-wifi',
  'PUT /owner/office-wifi/settings',
  'POST /owner/office-wifi/networks',
  'DELETE /owner/office-wifi/networks/:id',
  'POST /owner/office-wifi/networks/:id/access-points',
  'DELETE /owner/office-wifi/networks/:id/access-points/:bssid',
];

/**
 * Screens whose holder sees salaries anyway, and so may see the roster's pay column.
 * Employees sets pay, Salary reports it, and a letter states it. A delegate reading the
 * roster for any other screen — Attendance's person filter, a notice's recipients — gets
 * it without.
 */
export const ROSTER_PAY_AREAS: readonly DelegateArea[] = [
  'employees',
  'salary',
  'offer-letter',
  'leaving-letter',
];

/**
 * Only the screens that exist, in the console's order.
 *
 * `delegates.permissions` is not validated against an enum (0019) — adding a screen is a
 * TypeScript change, not a migration — so whatever reads the column filters it through
 * this. A hand-written 'permissions' or 'profile' in the row grants nothing.
 */
export function knownAreas(areas: readonly string[]): DelegateArea[] {
  return DELEGATE_AREAS.filter((area) => areas.includes(area));
}

/** What a delegate holds, read live from their row on every request. */
export interface DelegateGrant {
  permissions: readonly string[];
  writePermissions: readonly string[];
}

export type DelegateDecision =
  /** Admitted. `change` is true when it must run with the owner's authority. */
  | { allowed: true; change: boolean }
  /**
   * Refused. READ_ONLY_ACCOUNT when they may view the screen but not change it — worth
   * telling apart, because "ask the owner for change access" is a fix and "this is not
   * your screen" is not.
   */
  | {
      allowed: false;
      code: 'NOT_PERMITTED' | 'READ_ONLY_ACCOUNT';
      areas: readonly DelegateArea[];
    };

/** `METHOD /owner/...` for a request, from the route Fastify matched. */
export function routeKey(method: string, routeUrl: string | undefined): string {
  return `${method.toUpperCase()} ${(routeUrl ?? '').replace(/^\/api(?=\/)/, '')}`;
}

/** The screens a matched route answers to, or none if it is not delegable. */
export function areasFor(key: string, params: unknown): readonly DelegateArea[] {
  const rule = DELEGATE_ROUTES[key];
  if (!rule) return [];
  if (typeof rule !== 'function') return rule;
  return rule((params ?? {}) as Record<string, string>);
}

/**
 * May this delegate make this request?
 *
 * Any one of the route's screens is enough — the roster is legitimately read from six of
 * them. HEAD is not GET here: nothing in the console sends one, and an unrecognised
 * method is refused like an unrecognised route.
 */
export function decideDelegate(
  method: string,
  routeUrl: string | undefined,
  params: unknown,
  grant: DelegateGrant,
): DelegateDecision {
  const areas = areasFor(routeKey(method, routeUrl), params);
  const viewable = areas.some((area) => grant.permissions.includes(area));

  if (method.toUpperCase() === 'GET') {
    return viewable
      ? { allowed: true, change: false }
      : { allowed: false, code: 'NOT_PERMITTED', areas };
  }

  if (areas.some((area) => grant.writePermissions.includes(area))) {
    return { allowed: true, change: true };
  }
  return { allowed: false, code: viewable ? 'READ_ONLY_ACCOUNT' : 'NOT_PERMITTED', areas };
}

/**
 * How a delegate is named in the audit trail and anywhere a decision is attributed —
 * "Approved by Asha (Designate Owner)". The owner reading their history must never
 * mistake a delegate's change for their own; that is what delegates exist to prevent.
 */
export function delegateActorName(name: string): string {
  return `${name} (Designate Owner)`;
}

/**
 * The two lists as they are stored: a screen on the change list is always on the view
 * list too, each list once, in the console's own order. One function for create and
 * update, so the rule cannot be applied on one path and forgotten on the other.
 */
export function delegateAccessLists(
  permissions: readonly string[],
  writePermissions: readonly string[],
): { permissions: DelegateArea[]; writePermissions: DelegateArea[] } {
  const view = new Set([...permissions, ...writePermissions]);
  const change = new Set(writePermissions);
  return {
    permissions: DELEGATE_AREAS.filter((area) => view.has(area)),
    writePermissions: DELEGATE_AREAS.filter((area) => change.has(area)),
  };
}

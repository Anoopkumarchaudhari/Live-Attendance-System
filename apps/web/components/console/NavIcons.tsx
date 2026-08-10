/**
 * The console navigation icons.
 *
 * Inline SVG, not an icon package: the sidebar is on every console page, and a library
 * would add a dependency and a bundle for seven shapes. Same reasoning as the header
 * logo and the disclosure chevron — no extra request, no 404 on a fresh deploy.
 *
 * All seven share one geometry so the rail does not look assembled from parts: a
 * 20×20 box, `currentColor` strokes at 1.6, round caps and joins, no fills. Colour is
 * inherited from the link, so the active and hover states need no icon-specific rules.
 *
 * They are DECORATIVE. Every nav item renders its visible text label, or an sr-only
 * one when the rail is collapsed, so the icon never carries the meaning alone — it is
 * a landmark for the eye, not the accessible name.
 */

export type NavIconName =
  | 'dashboard'
  | 'employees'
  | 'requests'
  | 'attendance'
  | 'live'
  | 'salary'
  | 'rules'
  | 'holidays'
  | 'announcements'
  | 'permissions'
  | 'leaderboard'
  | 'profile';

const SHARED = {
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

/** The four-panel layout of a dashboard. */
function DashboardIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <rect x="2.5" y="2.5" width="6" height="6" />
      <rect x="11.5" y="2.5" width="6" height="6" />
      <rect x="2.5" y="11.5" width="6" height="6" />
      <rect x="11.5" y="11.5" width="6" height="6" />
    </svg>
  );
}

/** Two people — the roster. */
function EmployeesIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <circle cx="7.5" cy="6.5" r="2.75" />
      <path d="M2.5 16.5c0-2.5 2.2-4.25 5-4.25s5 1.75 5 4.25" />
      <path d="M13.5 4.2a2.75 2.75 0 0 1 0 5.1" />
      <path d="M14.5 12.5c1.9.35 3 1.9 3 4" />
    </svg>
  );
}

/** An in-tray with something arriving: people waiting on a decision. */
function RequestsIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <path d="M2.5 12.5h4l1 2h5l1-2h4" />
      <path d="M2.5 12.5v4a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-4" />
      <path d="M10 2.5v6" />
      <path d="M7.5 6l2.5 2.5L12.5 6" />
    </svg>
  );
}

/** A calendar with a tick — days recorded. */
function AttendanceIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <rect x="2.5" y="4" width="15" height="13.5" />
      <path d="M2.5 8h15" />
      <path d="M6.5 2.5V5M13.5 2.5V5" />
      <path d="M7 12.5l2 2 4-4" />
    </svg>
  );
}

/** A broadcast pulse — happening right now. */
function LiveIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <circle cx="10" cy="10" r="2" />
      <path d="M5.8 5.8a6 6 0 0 0 0 8.4M14.2 14.2a6 6 0 0 0 0-8.4" />
      <path d="M3.2 3.2a9.6 9.6 0 0 0 0 13.6M16.8 16.8a9.6 9.6 0 0 0 0-13.6" />
    </svg>
  );
}

/** A banknote — what the month comes to. */
function SalaryIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <rect x="2" y="5" width="16" height="10" rx="1" />
      <circle cx="10" cy="10" r="2.4" />
      <path d="M5 8.2v3.6M15 8.2v3.6" />
    </svg>
  );
}

/** Sliders — the thresholds an owner sets. */
function RulesIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <path d="M3 6h10M16 6h1M3 14h1M7 14h10" />
      <circle cx="14.5" cy="6" r="1.9" />
      <circle cx="5.5" cy="14" r="1.9" />
    </svg>
  );
}

/**
 * A wall calendar with one day marked — the holidays.
 *
 * Deliberately NOT the attendance icon with a variation: these sit two apart in the
 * rail, and two calendars that differ by a tick are two icons nobody can tell apart at
 * 20px. The marked day is a filled square, which reads at that size.
 */
function HolidaysIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <rect x="2.5" y="4" width="15" height="13.5" rx="1.5" />
      <path d="M2.5 8h15M6.5 2.5v3M13.5 2.5v3" />
      <rect x="12" y="11.5" width="3" height="3" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** A single person in a frame — the account. */
function ProfileIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <circle cx="10" cy="10" r="7.5" />
      <circle cx="10" cy="8" r="2.6" />
      <path d="M5.2 16.2c.8-2.1 2.6-3.2 4.8-3.2s4 1.1 4.8 3.2" />
    </svg>
  );
}

/**
 * A bell — notices, and how many are waiting.
 *
 * It WAS a megaphone, which said "somebody is announcing something" and nothing about
 * whether it concerned you. A bell is the shape everybody already reads as "there is
 * something unread here", and it is the one nav item whose whole job is to be counted:
 * the badge beside it carries the number, which is why the glyph should say nothing
 * about quantity itself.
 *
 * Drawn in the same 1.6px stroke as its neighbours rather than filled. A solid icon in a
 * rail of outlines reads as the selected one, and this is the item most likely to be
 * unselected while still demanding attention.
 */
function AnnouncementsIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <path d="M10 2.5a4.75 4.75 0 0 0-4.75 4.75c0 3.1-.65 4.5-1.3 5.3a.55.55 0 0 0 .42.95h11.26a.55.55 0 0 0 .42-.95c-.65-.8-1.3-2.2-1.3-5.3A4.75 4.75 0 0 0 10 2.5z" />
      {/* The clapper, which is what stops it reading as a dome or a tent at 20px. */}
      <path d="M8.4 16.1a1.75 1.75 0 0 0 3.2 0" />
    </svg>
  );
}

/**
 * A key — accounts you have handed a limited one to.
 *
 * Not a padlock: a padlock says "this is locked", which is the opposite of what the
 * screen is about. A key says somebody else can open something, which is exactly the
 * decision being managed here.
 */
function PermissionsIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <circle cx="7" cy="13" r="3.25" />
      <path d="M9.3 10.7 16 4" />
      <path d="M13.4 6.6 15.4 8.6" />
    </svg>
  );
}

/** A podium — three places, tallest in the middle. The leaderboard. */
function LeaderboardIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <rect x="7.5" y="4.5" width="5" height="12" />
      <rect x="2.5" y="9.5" width="5" height="7" />
      <rect x="12.5" y="8" width="5" height="8.5" />
    </svg>
  );
}

/**
 * Settings — two tracks with a knob on each.
 *
 * NOT A GEAR, which is the other obvious choice. At 20px with a 1.6 stroke a cog's teeth
 * collapse into a fuzzy ring, and the two shapes that survive that — a plain circle and a
 * ring — are what the sync dot and the profile avatar already are, three rows apart.
 * Sliders stay legible at this size and say "controls" rather than "machinery", which is
 * what is actually behind this one: your password, your session, your sync state.
 *
 * Exported separately rather than added to NAV_ICONS below: that map is keyed by
 * destination, and this opens a panel in place.
 */
export function SettingsIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <path d="M3 6.5h8M15.5 6.5h1.5" />
      <circle cx="13" cy="6.5" r="2.2" />
      <path d="M3 13.5h1.5M9 13.5h8" />
      <circle cx="6.7" cy="13.5" r="2.2" />
    </svg>
  );
}

/** The disclosure caret. Points down when the panel is open — see RailSettings. */
export function ChevronIcon({ className }: { className?: string }) {
  return (
    <svg {...SHARED} className={className}>
      <path d="M6.5 12.5 10 9l3.5 3.5" />
    </svg>
  );
}

export const NAV_ICONS: Record<
  NavIconName,
  (props: { className?: string }) => React.ReactElement
> = {
  dashboard: DashboardIcon,
  employees: EmployeesIcon,
  requests: RequestsIcon,
  attendance: AttendanceIcon,
  live: LiveIcon,
  salary: SalaryIcon,
  rules: RulesIcon,
  holidays: HolidaysIcon,
  announcements: AnnouncementsIcon,
  permissions: PermissionsIcon,
  leaderboard: LeaderboardIcon,
  profile: ProfileIcon,
};

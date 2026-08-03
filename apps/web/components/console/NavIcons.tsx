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
  profile: ProfileIcon,
};

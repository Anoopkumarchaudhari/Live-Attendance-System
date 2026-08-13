"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { authedFetch, restoreSession } from "../../lib/useApi";
import { syncPushSubscription } from "../../lib/push";
import { NoticeBanner, type Notices } from "./NoticeBanner";
import {
  AppShell,
  ShellLoading,
  ShellSignedOut,
  type NavItem,
} from "./AppShell";

/**
 * §8.1 — the owner console.
 *
 * The chrome itself is DESIGN_PROMPT §3.1's AppShell; what lives here is the session
 * handling, which is the only part that differs between the two consoles.
 */

const NAV: readonly NavItem[] = [
  { href: "/owner/dashboard", label: "Dashboard", icon: "dashboard" },
  { href: "/owner/employees", label: "Employees", icon: "employees" },
  // Directly after Employees: both queues on it are about people, and an owner
  // looking for "who is waiting on me" looks next to the roster.
  { href: "/owner/requests", label: "Requests", icon: "requests" },
  { href: "/owner/attendance", label: "Attendance", icon: "attendance" },
  { href: "/owner/live", label: "Live", icon: "live" },
  { href: "/owner/salary", label: "Salary", icon: "salary" },
  // After Salary: both read the same month of attendance, and an owner deciding an
  // award has usually just been looking at what that month cost.
  { href: "/owner/leaderboard", label: "Leaderboard", icon: "leaderboard" },
  { href: "/owner/rules", label: "Rules", icon: "rules" },
  // Beside Rules, because it is one: a holiday is a company-wide setting that changes
  // how every day is derived, not a record of something that happened.
  { href: "/owner/holidays", label: "Holidays", icon: "holidays" },
  // Beside Holidays: both are things the owner TELLS the company, as opposed to the
  // screens above them, which are records of what the company did.
  { href: "/owner/announcements", label: "Notices", icon: "announcements" },
  // Last before Profile: it is the one screen that is about who else may look at all
  // the others, so it reads as a setting rather than a destination.
  { href: "/owner/permissions", label: "Permissions", icon: "permissions" },
  { href: "/owner/profile", label: "Profile", icon: "profile" },
];

/**
 * The raised centre button on a phone. Live is where the punch card is, and the owner
 * is an employee too — they check in like everyone else.
 */
const PRIMARY = NAV.find((item) => item.href === "/owner/live");

interface Session {
  user: { name: string; role: string; employeeCode: string | null };
  company: {
    name: string;
    companyCode: string;
    timezone: string;
    /** Signed by /auth/me, so the header needs no request of its own. */
    logoUrl: string | null;
  };
}

/** How often the waiting-decisions count is re-read while the console is open. */
const REQUESTS_POLL_MS = 60_000;

export function ConsoleShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [session, setSession] = useState<Session | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "signed-out">(
    "loading",
  );
  const [waiting, setWaiting] = useState(0);
  /**
   * What is waiting for this owner: the strip above the page AND the number on the bell,
   * from ONE read. They were two — a poll here for the count and a fetch inside the
   * banner for the notice — which asked for the same payload twice on every navigation
   * and let the two disagree for up to a minute afterwards.
   */
  const [notices, setNotices] = useState<Notices & { unread: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // The access token lives in memory, so a refresh loses it. The httpOnly
      // refresh cookie is what restores the session — that is the whole reason it is
      // a cookie and not something JavaScript can read.
      const restored = await restoreSession();
      if (!restored) {
        if (!cancelled) setState("signed-out");
        return;
      }
      try {
        const me = await authedFetch<{
          user: {
            name: string;
            role: string;
            employeeCode: string | null;
            companyName: string;
            companyCode: string;
            companyLogoUrl: string | null;
            timezone: string;
          };
        }>("/auth/me");
        if (cancelled) return;
        setSession({
          user: me.user,
          company: {
            name: me.user.companyName,
            companyCode: me.user.companyCode,
            timezone: me.user.timezone,
            logoUrl: me.user.companyLogoUrl,
          },
        });
        setState("ready");
      } catch {
        if (!cancelled) setState("signed-out");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * The count behind the Requests badge.
   *
   * POLLED, AND RE-READ ON EVERY NAVIGATION. The interval is what makes a request that
   * arrives while the owner is reading another screen show up at all; the pathname
   * dependency is what makes the badge disappear the moment they approve something and
   * leave the Requests page, rather than a minute later.
   *
   * Failures are swallowed on purpose. This is decoration on the chrome: an owner whose
   * network blipped should see the previous count, not an error dialog thrown over the
   * page they are working on. Everything it points at reports its own errors.
   */
  /**
   * Re-reads the strip and the bell together.
   *
   * A `useCallback` rather than a closure inside the poll, because the banner calls it
   * too: pressing "Got it" records the receipt and then asks for this, so the strip
   * disappears and the badge drops in the same paint instead of a minute apart.
   */
  const refreshNotices = useCallback(
    () =>
      authedFetch<Notices & { unread: number }>("/me/notices")
        .then(setNotices)
        // Decoration on the chrome: a blipped network costs the number, never a dialog
        // thrown over the page somebody is working on.
        .catch(() => {}),
    [],
  );

  useEffect(() => {
    if (state !== "ready") return;
    let cancelled = false;

    const read = () => {
      void authedFetch<{ total: number }>("/owner/requests/count")
        .then((result) => {
          if (!cancelled) setWaiting(result.total);
        })
        .catch(() => {});

      /*
       * THE NUMBER ON THE BELL, read the same way and for the same reasons.
       *
       * `/me/notices` is the path the strip above the page already uses — it carries
       * `unread` precisely so the badge needs no endpoint of its own — but this is a
       * poll rather than a `useApi` subscription, and that is deliberate: `useApi`
       * re-runs on its PATH, which never changes here, so a badge fed by it would go
       * stale the moment somebody marked a notice read and stay stale for the session.
       * The pathname dependency is what makes the count drop as they leave the screen
       * they read it on.
       */
      void refreshNotices();
    };

    read();
    const timer = setInterval(read, REQUESTS_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [state, pathname, refreshNotices]);

  /**
   * Keep the server's idea of this device in step with the browser's — see the twin of
   * this effect in EmployeeShell for what drifts and why.
   *
   * A DELEGATE REACHES THIS TOO, and the request is refused: they have no row in `users`
   * for a subscription to point at (0019). It costs one 403 per session and nothing else,
   * because `syncPushSubscription` swallows its own failures — and the toggle in Settings
   * reports the refusal honestly rather than showing a switch that would do nothing.
   */
  useEffect(() => {
    if (state !== "ready") return;
    void syncPushSubscription();
  }, [state]);

  if (state === "loading") return <ShellLoading />;
  if (state === "signed-out")
    return <ShellSignedOut loginHref="/owner/login" />;

  /*
   * The badges are attached HERE rather than stored in NAV, because NAV is a module
   * constant shared by every mount — writing a count into it would leak one session's
   * backlog into the next one rendered in the same tab.
   */
  const navWithBadge = NAV.map((item) => {
    if (item.href === "/owner/requests" && waiting > 0) {
      return { ...item, badge: waiting };
    }
    if (item.href === "/owner/announcements" && (notices?.unread ?? 0) > 0) {
      return { ...item, badge: notices?.unread ?? 0 };
    }
    return item;
  });

  return (
    <AppShell
      nav={navWithBadge}
      pathname={pathname}
      tenantName={session?.company.name ?? ""}
      tenantSub={`${session?.user.role === "owner" ? "Owner" : "Employee"} · ${session?.user.name ?? ""}`}
      tenantLogoUrl={session?.company.logoUrl ?? null}
      {...(PRIMARY ? { primary: PRIMARY } : {})}
      banner={<NoticeBanner data={notices} onRead={() => void refreshNotices()} />}
    >
      {children}
    </AppShell>
  );
}

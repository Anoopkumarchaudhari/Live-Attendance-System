"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { authedFetch, restoreSession } from "../../lib/useApi";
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
  { href: "/owner/rules", label: "Rules", icon: "rules" },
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
  useEffect(() => {
    if (state !== "ready") return;
    let cancelled = false;

    const read = () =>
      void authedFetch<{ total: number }>("/owner/requests/count")
        .then((result) => {
          if (!cancelled) setWaiting(result.total);
        })
        .catch(() => {});

    read();
    const timer = setInterval(read, REQUESTS_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [state, pathname]);

  if (state === "loading") return <ShellLoading />;
  if (state === "signed-out")
    return <ShellSignedOut loginHref="/owner/login" />;

  /*
   * The badge is attached HERE rather than stored in NAV, because NAV is a module
   * constant shared by every mount — writing a count into it would leak one session's
   * backlog into the next one rendered in the same tab.
   */
  const navWithBadge = NAV.map((item) =>
    item.href === "/owner/requests" && waiting > 0
      ? { ...item, badge: waiting }
      : item,
  );

  return (
    <AppShell
      nav={navWithBadge}
      pathname={pathname}
      tenantName={session?.company.name ?? ""}
      tenantSub={`${session?.user.role === "owner" ? "Owner" : "Employee"} · ${session?.user.name ?? ""}`}
      tenantLogoUrl={session?.company.logoUrl ?? null}
      {...(PRIMARY ? { primary: PRIMARY } : {})}
    >
      {children}
    </AppShell>
  );
}

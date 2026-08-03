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
  company: { name: string; companyCode: string; timezone: string };
}

export function ConsoleShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [session, setSession] = useState<Session | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "signed-out">(
    "loading",
  );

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

  if (state === "loading") return <ShellLoading />;
  if (state === "signed-out")
    return <ShellSignedOut loginHref="/owner/login" />;

  return (
    <AppShell
      nav={NAV}
      pathname={pathname}
      tenantName={session?.company.name ?? ""}
      tenantSub={`${session?.user.role === "owner" ? "Owner" : "Employee"} · ${session?.user.name ?? ""}`}
      {...(PRIMARY ? { primary: PRIMARY } : {})}
    >
      {children}
    </AppShell>
  );
}

"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  AppShell,
  ShellLoading,
  ShellSignedOut,
  type NavItem,
} from "./AppShell";
import { authedFetch, restoreSession } from "../../lib/useApi";

/**
 * §9 — the employee console.
 *
 * A pending employee is redirected to /employee/pending and nothing else is reachable.
 * That redirect is CONVENIENCE ONLY: the server refuses every console route for a
 * pending account regardless, so this exists to avoid showing someone a wall of errors
 * rather than to enforce anything.
 */

const NAV: readonly NavItem[] = [
  { href: "/employee/dashboard", label: "Dashboard", icon: "dashboard" },
  { href: "/employee/attendance", label: "Attendance", icon: "attendance" },
  { href: "/employee/live", label: "Live", icon: "live" },
  { href: "/employee/salary", label: "Salary", icon: "salary" },
  { href: "/employee/rules", label: "Rules", icon: "rules" },
  { href: "/employee/profile", label: "Profile", icon: "profile" },
];

/**
 * The raised centre button on a phone — punching in is the whole reason an employee
 * opens this, so it is not one tab among five.
 */
const PRIMARY = NAV.find((item) => item.href === "/employee/live");

/**
 * A pending employee gets the shell with an EMPTY nav — the tab bar and sidebar
 * disappear rather than showing links that will be refused. `AppShell` handles an
 * empty list without collapsing its layout.
 */
const NAV_PENDING: readonly NavItem[] = [];

interface Me {
  user: {
    name: string;
    role: string;
    status: string;
    employeeCode: string | null;
    companyName: string;
    /** Signed by /auth/me. Null for a company that has not uploaded one. */
    companyLogoUrl: string | null;
  };
}

export function EmployeeShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [me, setMe] = useState<Me["user"] | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "signed-out">(
    "loading",
  );

  const onPendingPage = pathname === "/employee/pending";

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!(await restoreSession())) {
        if (!cancelled) setState("signed-out");
        return;
      }
      try {
        const result = await authedFetch<Me>("/auth/me");
        if (cancelled) return;

        /**
         * An owner belongs in the owner console, not here.
         *
         * The API now refuses an owner at the staff sign-in, but a session established
         * before that — or an owner who simply types /employee/… — would still land on
         * a staff navigation with no Employees or Requests, reading "your own record
         * only" on every page. Send them where their console actually is.
         *
         * Convenience, not a control: nothing on these pages is privileged, and the
         * server scopes every /me/ query to the caller regardless of role.
         */
        if (result.user.role === "owner") {
          router.replace("/owner/dashboard");
          return;
        }

        setMe(result.user);
        setState("ready");
        if (result.user.status === "pending" && !onPendingPage) {
          router.replace("/employee/pending");
        }
      } catch {
        if (!cancelled) setState("signed-out");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router, onPendingPage]);

  if (state === "loading") return <ShellLoading />;
  if (state === "signed-out")
    return <ShellSignedOut loginHref="/employee/login" />;

  const pending = me?.status === "pending";

  return (
    <AppShell
      nav={pending ? NAV_PENDING : NAV}
      pathname={pathname}
      tenantName={me?.name ?? ""}
      tenantSub={me?.companyName ?? ""}
      // The employee console leads with the PERSON, so their employer's mark sits
      // beside their name rather than the company name — same slot, same meaning:
      // whose workplace this record belongs to.
      tenantLogoUrl={me?.companyLogoUrl ?? null}
      showSync={!pending}
      // A pending employee has no nav, so no bar and nothing to raise into it.
      {...(PRIMARY && !pending ? { primary: PRIMARY } : {})}
    >
      {children}
    </AppShell>
  );
}

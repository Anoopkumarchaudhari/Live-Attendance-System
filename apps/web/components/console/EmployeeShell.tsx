"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { NoticeBanner, type Notices } from "./NoticeBanner";
import {
  AppShell,
  ShellLoading,
  ShellSignedOut,
  type NavItem,
} from "./AppShell";
import { authedFetch, restoreSession } from "../../lib/useApi";
import { syncPushSubscription } from "../../lib/push";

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
  // Beside Rules for the same reason it sits there in the owner's nav: both answer
  // "what am I judged by" rather than "what happened". A holiday is the one entry on
  // that list somebody looks up to plan around rather than to settle an argument.
  { href: "/employee/holidays", label: "Holidays", icon: "holidays" },
  { href: "/employee/announcements", label: "Notices", icon: "announcements" },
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

/** How often the unread-notice count is re-read while the console is open. */
const NOTICES_POLL_MS = 60_000;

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
  /**
   * What is waiting for this employee: the strip above the page AND the number on the
   * bell, from ONE read. Two copies of the same payload — a poll here and a fetch inside
   * the banner — cost a duplicate request per navigation and let the two disagree for up
   * to a minute afterwards.
   */
  const [notices, setNotices] = useState<Notices & { unread: number } | null>(null);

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

  /**
   * The number on the bell.
   *
   * POLLED, AND RE-READ ON EVERY NAVIGATION — the same shape the owner console uses for
   * its Requests badge, and for the same two reasons. The interval catches a notice
   * posted while somebody is on another screen; the pathname dependency is what makes
   * the count drop as they leave the page they just read it on, rather than a minute
   * later.
   *
   * `/me/notices` is the path the strip above the page already reads, and it carries
   * `unread` so the badge needs no endpoint of its own. Failures are swallowed: this is
   * decoration on the chrome, and a blipped network should cost the number rather than
   * throw a dialog over the screen somebody is working on.
   *
   * A PENDING EMPLOYEE IS SKIPPED. The server refuses every console route for one, so
   * this would be a guaranteed 403 behind a screen whose whole message is "you are not
   * approved yet" — and they have no navigation to hang a badge on.
   */
  /**
   * Re-reads the strip and the bell together — see the owner console for why this is a
   * callback rather than a closure: the banner calls it after recording a receipt, so
   * both surfaces settle in the same paint.
   */
  const refreshNotices = useCallback(
    () =>
      authedFetch<Notices & { unread: number }>("/me/notices")
        .then(setNotices)
        .catch(() => {}),
    [],
  );

  useEffect(() => {
    if (state !== "ready" || me?.status !== "approved") return;

    void refreshNotices();
    const timer = setInterval(() => void refreshNotices(), NOTICES_POLL_MS);
    return () => clearInterval(timer);
  }, [state, me?.status, pathname, refreshNotices]);

  /**
   * Keep the server's idea of this device in step with the browser's.
   *
   * NOT GATED ON `approved`, unlike the poll above, and that is the point. A pending
   * employee is precisely the person waiting on a notification they cannot get any other
   * way — "you are on the roster" — and their console is the one screen that says nothing
   * but "waiting". The subscribe route is behind requireAuth rather than requireApproved
   * for the same reason.
   *
   * NEVER PROMPTS. `syncPushSubscription` returns immediately unless permission has
   * already been granted, so this cannot put a browser dialog over somebody's dashboard;
   * it exists to repair a subscription that expired, was pruned, or belongs to whoever
   * used this device last. Once per session rather than per navigation — nothing it
   * repairs changes between screens.
   */
  useEffect(() => {
    if (state !== "ready") return;
    void syncPushSubscription();
  }, [state]);

  if (state === "loading") return <ShellLoading />;
  if (state === "signed-out")
    return <ShellSignedOut loginHref="/employee/login" />;

  const pending = me?.status === "pending";

  /*
   * Attached here rather than in NAV, which is a module constant shared by every mount:
   * a count written into it would follow the next session rendered in the same tab.
   */
  const navWithBadge = NAV.map((item) =>
    item.href === "/employee/announcements" && (notices?.unread ?? 0) > 0
      ? { ...item, badge: notices?.unread ?? 0 }
      : item,
  );

  return (
    <AppShell
      nav={pending ? NAV_PENDING : navWithBadge}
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
      // A pending employee has no console to put a strip above.
      banner={
        pending ? null : <NoticeBanner data={notices} onRead={() => void refreshNotices()} />
      }
    >
      {children}
    </AppShell>
  );
}

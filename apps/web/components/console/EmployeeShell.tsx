"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { NoticeBanner, type Notices } from "./NoticeBanner";
import {
  AppShell,
  ShellLoading,
  ShellOffline,
  ShellSignedOut,
  type NavItem,
} from "./AppShell";
import { isOfflineError } from "../../lib/api";
import {
  authedFetch,
  rememberSession,
  restoreSession,
  resumeSession,
  setSessionUserId,
  takeRestoredMe,
} from "../../lib/useApi";
import { syncPushSubscription } from "../../lib/push";
import { rememberConsoleHome } from "../../lib/consoleHome";
import { isLiveConnected, startLive, useLiveReload } from "../../lib/live";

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
  { href: "/employee/salary", label: "Payroll", icon: "salary" },
  { href: "/employee/rules", label: "Rules", icon: "rules" },
  // Beside Rules for the same reason it sits there in the owner's nav: both answer
  // "what am I judged by" rather than "what happened". A holiday is the one entry on
  // that list somebody looks up to plan around rather than to settle an argument.
  { href: "/employee/holidays", label: "Holidays", icon: "holidays" },
  { href: "/employee/announcements", label: "Notifications", icon: "announcements" },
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

/** While the live stream is up, only every fifth tick asks — see the owner console. */
const POLL_EVERY_WHEN_LIVE = 5;

interface Me {
  user: {
    /** Stamped onto queued punches so they can never drain under another account. */
    id: string;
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
  /**
   * `offline` IS NOT `signed-out`, and collapsing the two is what made staff on a weak
   * connection believe they had been logged out. See ShellOffline for the full account.
   */
  const [state, setState] = useState<
    "loading" | "ready" | "signed-out" | "offline"
  >("loading");
  /** Bumped by the offline screen's Try again, which re-runs the restore below. */
  const [attempt, setAttempt] = useState(0);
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
    /** Routes the person, or paints their console. False when they were sent elsewhere. */
    const show = (result: Me): boolean => {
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
        return false;
      }

      /*
       * BEFORE the state flips to ready, so the Live screen cannot mount and read an
       * empty queue in the frame between. See `setSessionUserId` for what this guards.
       */
      setSessionUserId(result.user.id);
      setMe(result.user);
      setState("ready");
      if (result.user.status === "pending" && !onPendingPage) {
        router.replace("/employee/pending");
      }
      return true;
    };

    /*
     * PAINT FIRST, CHECK BEHIND IT — a reload paints from the session kept in storage and
     * the refresh below confirms it, so staff see their Live screen at once. Not on Try
     * again: that follows a failed check, and the reason is on screen.
     */
    const resumed = attempt === 0 ? resumeSession<Me>() : null;
    if (resumed && !show(resumed)) return;

    void (async () => {
      // With the session payload attached — one round trip instead of two before the
      // console can render. See restoreSession.
      const session = await restoreSession({ withMe: true });
      if (session !== "ok") {
        // Offline after a resume keeps the painted console — see ShellOffline: no signal
        // is not a refused session, and the punch queue works without one.
        if (!cancelled && (session === "signed-out" || !resumed)) setState(session);
        return;
      }
      try {
        const result = takeRestoredMe<Me>() ?? (await authedFetch<Me>("/auth/me"));
        if (cancelled) return;
        rememberSession(result);
        show(result);
      } catch (err) {
        /*
         * The refresh succeeded, so the session is real — this is /auth/me failing. A
         * dropped connection between the two requests is not a reason to declare somebody
         * signed out, for exactly the reasons in ShellOffline.
         */
        if (!cancelled && !(resumed && isOfflineError(err))) {
          setState(isOfflineError(err) ? "offline" : "signed-out");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router, onPendingPage, attempt]);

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
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      if (isLiveConnected() && ticks % POLL_EVERY_WHEN_LIVE !== 0) return;
      void refreshNotices();
    }, NOTICES_POLL_MS);
    return () => clearInterval(timer);
  }, [state, me?.status, pathname, refreshNotices]);

  /**
   * THE LIVE STREAM — see lib/live.ts, and the owner console for why the shell holds it.
   *
   * NOT GATED ON `approved`, for the reason the push subscription below is not: the
   * person with the most to gain from hearing something the moment it happens is the
   * one on the pending screen, waiting to be let in.
   */
  useEffect(() => {
    if (state !== "ready") return;
    return startLive();
  }, [state]);

  /** The strip and the bell, the moment anything changes. Skipped while pending. */
  useLiveReload(() => {
    if (me?.status === "approved") void refreshNotices();
  });

  /**
   * "YOU ARE ON THE ROSTER", WITHOUT SIGNING IN AGAIN.
   *
   * A pending employee used to be told to "check back here, or sign in again later",
   * because the status this shell holds was read once and nothing ever re-read it. The
   * owner's decision now arrives as a signal: re-read who this is, and if they have
   * been approved, take them to the console they have just been given — the navigation
   * appears with it, since that is drawn from the same `me`.
   *
   * Only while pending. An approved account has nothing to learn from this topic, and
   * re-reading `/auth/me` on every reconnect for the whole workforce would be a request
   * per person every quarter hour to confirm what was already known.
   *
   * Quiet on failure, like every other read on the chrome: the pending page is still
   * there, and still says what it said.
   */
  useLiveReload(() => {
    if (me?.status !== "pending") return;
    void authedFetch<Me>("/auth/me")
      .then((result) => {
        setMe(result.user);
        if (result.user.status === "approved") router.replace("/employee/dashboard");
      })
      .catch(() => {});
  }, ["account"]);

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

  /**
   * Tell the service worker where this browser's app actually starts.
   *
   * The installed app launches at `/`, and on a slow network the worker used to answer
   * that from cache with the LANDING PAGE — the middleware never ran, so no session fix
   * could reach it. With this recorded, an unreachable `/` redirects here instead, which
   * on a phone with no signal is the punch screen rather than a marketing page.
   */
  useEffect(() => {
    if (state !== "ready") return;
    void rememberConsoleHome("/employee/live");
  }, [state]);

  /** Re-runs the session restore. The offline screen's button, and the listener below. */
  const retry = useCallback(() => {
    setState("loading");
    setAttempt((n) => n + 1);
  }, []);

  /**
   * COME BACK BY ITSELF when the network does.
   *
   * Without this, somebody who walked out of a dead spot is still looking at "No
   * connection" until they think to press a button — and the whole complaint this work
   * came from is that these are people who should not have to think about the app at all.
   * `online` is a coarse signal (it means "an interface came up", not "the server is
   * reachable"), which is fine: a retry that fails simply lands back on this screen.
   */
  useEffect(() => {
    if (state !== "offline") return;
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [state, retry]);

  if (state === "loading") return <ShellLoading />;
  if (state === "offline")
    return <ShellOffline loginHref="/employee/login" onRetry={retry} />;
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
      loginHref="/employee/login"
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

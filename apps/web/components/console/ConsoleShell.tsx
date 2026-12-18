"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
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
import { NOTICES_CHANGED_EVENT, NoticeBanner, type Notices } from "./NoticeBanner";
import {
  AppShell,
  ShellLoading,
  ShellOffline,
  ShellSignedOut,
  type NavItem,
} from "./AppShell";
import { isOfflineError } from "../../lib/api";
import { permittedNav, viewOnlyHere } from "../../lib/delegateNav";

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
  { href: "/owner/salary", label: "Payroll", icon: "salary" },
  // After Payroll: both read the same month of attendance, and an owner deciding an
  // award has usually just been looking at what that month cost.
  { href: "/owner/leaderboard", label: "Leaderboard", icon: "leaderboard" },
  { href: "/owner/rules", label: "Rules", icon: "rules" },
  // Beside Rules, because it is one: a holiday is a company-wide setting that changes
  // how every day is derived, not a record of something that happened.
  { href: "/owner/holidays", label: "Holidays", icon: "holidays" },
  // Beside Holidays: both are things the owner TELLS the company, as opposed to the
  // screens above them, which are records of what the company did.
  { href: "/owner/announcements", label: "Notifications", icon: "announcements" },
  // After Notifications: these are also things the company SAYS, but to one person and on
  // paper. Two entries rather than one "Letters" screen with tabs, because an owner
  // looking for the offer letter looks for those two words.
  //
  // Grantable to a delegate since 0038, each on its own — the Permissions screen says
  // what they expose (the owner's signature and the company stamp) before it is ticked.
  { href: "/owner/offer-letter", label: "Offer letter", icon: "offerLetter" },
  { href: "/owner/leaving-letter", label: "Leaving letter", icon: "leavingLetter" },
  // Last: not about the staff at all, but about what keeps the company running. Also
  // grantable since 0038; viewing shows the list, and only change access reveals a saved
  // password.
  { href: "/owner/subscriptions", label: "Subscriptions", icon: "subscriptions" },
];

/**
 * The two screens that live behind Settings rather than in the sidebar.
 *
 * THEY WERE THE LAST TWO ROWS OF THE RAIL, and they were never the same kind of thing as
 * the rows above them. Everything in NAV is somewhere an owner goes to do the day's work
 * — who is in, what is owed, who is waiting. These two are about the ACCOUNT: who else
 * may look at the console, and what the company and its owner are called. They are
 * opened a handful of times a year, and the rail's own note on Permissions already said
 * it "reads as a setting rather than a destination".
 *
 * So they sit where the other things-you-set-once already are — beside notifications,
 * appearance and the password — and the rail is two rows shorter for the work it is
 * actually used for.
 *
 * A SEPARATE LIST, NOT A FLAG ON NavItem. The two lists go to different places in the
 * shell (the rail and the phone's tab bar; the Settings sheet), and a flag would mean
 * every consumer of `nav` filtering it the same way and one of them forgetting to.
 *
 * Neither is grantable to a delegate, so `permittedNav` returns an empty list for one and
 * their Settings sheet simply has no screens in it.
 */
const SETTINGS_NAV: readonly NavItem[] = [
  // Profile first: it is the one people come looking for by name.
  { href: "/owner/profile", label: "Profile", icon: "profile" },
  { href: "/owner/permissions", label: "Permissions", icon: "permissions" },
];

/**
 * The raised centre button on a phone. Live is where the punch card is, and the owner
 * is an employee too — they check in like everyone else.
 */
const PRIMARY = NAV.find((item) => item.href === "/owner/live");

interface Session {
  user: {
    name: string;
    role: string;
    employeeCode: string | null;
    /**
     * The console areas a DELEGATE was granted. Absent for an owner, who is not
     * restricted by a list — that difference is load-bearing, see `permittedNav`.
     */
    permissions?: readonly string[];
    /** The delegate's screens they may also change. See `viewOnlyHere`. */
    writePermissions?: readonly string[];
  };
  company: {
    name: string;
    companyCode: string;
    timezone: string;
    /** Signed by /auth/me, so the header needs no request of its own. */
    logoUrl: string | null;
  };
}

/**
 * Fired on `window` by a screen that has just changed something the HEADER shows — the
 * company's name or logo, or the name of whoever is signed in. See the listener below.
 */
export const SESSION_CHANGED_EVENT = "liveattendance:session-changed";

/** How often the waiting-decisions count is re-read while the console is open. */
const REQUESTS_POLL_MS = 60_000;

/**
 * While the live stream is up, only every fifth tick of that poll actually asks.
 *
 * The stream (lib/live.ts) now says the moment either number changes, so the poll has
 * gone from being how the badges update to being what catches a signal that was lost —
 * and five minutes is plenty for that. The moment the stream is NOT up, every tick asks
 * again, exactly as before: live is the fast path and this is still the floor under it.
 */
const POLL_EVERY_WHEN_LIVE = 5;

/**
 * What the header calls whoever is signed in.
 *
 * "Designate Owner" for a delegate — the name on the sign-in button they used, and the
 * one the owner gave the account on their Permissions screen. It was "Viewer" while a
 * delegate could only look; that stopped being true once a screen could be granted with
 * change access, and what each screen allows is now said on the screen itself (see
 * `viewOnlyHere`) rather than once for the whole console.
 */
const ROLE_LABEL: Record<string, string> = {
  owner: "Owner",
  viewer: "Designate Owner",
  employee: "Employee",
};

export function ConsoleShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [session, setSession] = useState<Session | null>(null);
  /** `offline` is not `signed-out` — see ShellOffline for why the two must not merge. */
  const [state, setState] = useState<
    "loading" | "ready" | "signed-out" | "offline"
  >("loading");
  /** Bumped by Try again, which re-runs the restore below. */
  const [attempt, setAttempt] = useState(0);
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
    type Me = {
      user: {
        /** Stamped onto queued punches — an owner punches like everybody else. */
        id: string;
        name: string;
        role: string;
        employeeCode: string | null;
        companyName: string;
        companyCode: string;
        companyLogoUrl: string | null;
        timezone: string;
        /** Delegate only — see the note on Session.user.permissions. */
        permissions?: readonly string[];
        writePermissions?: readonly string[];
      };
    };
    const show = (me: Me) => {
      // Before `ready`, so Live cannot mount and read an empty queue in between.
      setSessionUserId(me.user.id);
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
    };

    /*
     * PAINT FIRST, CHECK BEHIND IT. A reload paints from the session kept in storage and
     * the refresh below confirms it — so the console appears at once instead of after a
     * round trip. Only on the first load: Try again means the last check failed, and the
     * person is looking at the reason why.
     */
    const resumed = attempt === 0 ? resumeSession<Me>() : null;
    if (resumed) show(resumed);

    void (async () => {
      // The refresh cookie is what actually vouches for the session. With the session
      // payload attached, so the console needs no /auth/me round trip — see restoreSession.
      const restored = await restoreSession({ withMe: true });
      if (restored !== "ok") {
        // Offline after a resume keeps the painted console: the session was never refused,
        // and every screen already copes with a dropped connection.
        if (!cancelled && (restored === "signed-out" || !resumed)) setState(restored);
        return;
      }
      try {
        const me = takeRestoredMe<Me>() ?? (await authedFetch<Me>("/auth/me"));
        if (cancelled) return;
        rememberSession(me);
        show(me);
      } catch (err) {
        // The refresh already succeeded, so this is /auth/me failing on the way. A dead
        // connection is not a revoked session.
        if (!cancelled && !(resumed && isOfflineError(err))) {
          setState(isOfflineError(err) ? "offline" : "signed-out");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  /**
   * The header's copy of the company and the owner, re-read when a screen says it changed.
   *
   * The session above is read ONCE, at sign-in, and held for as long as the console is
   * open. That is right for nearly everything in it — and wrong for what an owner can now
   * edit: rename the company or themselves on the profile, and the names printed across
   * the top of that same screen stay the old ones until the tab is reloaded. A save that
   * leaves its own evidence looking unchanged reads as a save that did not work.
   *
   * AN EVENT RATHER THAN A PROP, because the profile page is rendered through `children`
   * and has no handle on this component. QUIET ON FAILURE: the save already succeeded,
   * and a header that is a few minutes stale is not worth a dialog over the confirmation
   * the owner is reading.
   */
  useEffect(() => {
    if (state !== "ready") return;

    const refresh = () => {
      void authedFetch<{
        user: { name: string; companyName: string; companyLogoUrl: string | null };
      }>("/auth/me")
        .then((me) =>
          setSession((current) =>
            current
              ? {
                  ...current,
                  user: { ...current.user, name: me.user.name },
                  company: {
                    ...current.company,
                    name: me.user.companyName,
                    logoUrl: me.user.companyLogoUrl,
                  },
                }
              : current,
          ),
        )
        .catch(() => {});
    };

    window.addEventListener(SESSION_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(SESSION_CHANGED_EVENT, refresh);
  }, [state]);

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

  const refreshWaiting = useCallback(
    () =>
      authedFetch<{ total: number }>("/owner/requests/count")
        .then((result) => setWaiting(result.total))
        .catch(() => {}),
    [],
  );

  useEffect(() => {
    if (state !== "ready") return;

    const read = () => {
      void refreshWaiting();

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
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      if (isLiveConnected() && ticks % POLL_EVERY_WHEN_LIVE !== 0) return;
      read();
    }, REQUESTS_POLL_MS);
    return () => clearInterval(timer);
  }, [state, pathname, refreshNotices, refreshWaiting]);

  /**
   * THE LIVE STREAM, held for as long as the console is open — see lib/live.ts.
   *
   * Opened here rather than by each page because it is one connection for the whole
   * console, and the shell is the one component that is mounted on every screen of it.
   */
  useEffect(() => {
    if (state !== "ready") return;
    return startLive();
  }, [state]);

  /**
   * Both badges, the moment the server says anything at all has changed.
   *
   * NO TOPIC FILTER, unlike the pages. These are two small reads that between them
   * cover everything the chrome shows — the queue, the bell, the strip — and working out
   * which signal moves which number would be a table to keep in step with the server
   * for the sake of saving one request.
   */
  useLiveReload(() => {
    void refreshWaiting();
    void refreshNotices();
  });

  /**
   * Re-read the bell the moment a screen says its count has changed — see
   * NOTICES_CHANGED_EVENT. The poll above would get there within a minute; this is what
   * makes marking an alert read and the badge dropping one action instead of two.
   */
  useEffect(() => {
    if (state !== "ready") return;
    const refresh = () => void refreshNotices();
    window.addEventListener(NOTICES_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(NOTICES_CHANGED_EVENT, refresh);
  }, [state, refreshNotices]);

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

  /** Where an unreachable `/` should land instead of the landing page — see EmployeeShell. */
  useEffect(() => {
    if (state !== "ready") return;
    void rememberConsoleHome("/owner/live");
  }, [state]);

  /** Re-runs the session restore. The offline screen's button, and the listener below. */
  const retry = useCallback(() => {
    setState("loading");
    setAttempt((n) => n + 1);
  }, []);

  /** Come back by itself when the network does — see EmployeeShell for the reasoning. */
  useEffect(() => {
    if (state !== "offline") return;
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [state, retry]);

  if (state === "loading") return <ShellLoading />;
  if (state === "offline")
    return <ShellOffline loginHref="/owner/login" onRetry={retry} />;
  if (state === "signed-out")
    return <ShellSignedOut loginHref="/owner/login" />;

  /*
   * The badges are attached HERE rather than stored in NAV, because NAV is a module
   * constant shared by every mount — writing a count into it would leak one session's
   * backlog into the next one rendered in the same tab.
   */
  /**
   * A DELEGATE IS OFFERED ONLY WHAT THEY WERE GRANTED.
   *
   * `permissions` is present only on a delegate session — an owner has no list because
   * they are not restricted by one — so this is `undefined` for an owner and the whole
   * nav survives. See lib/delegateNav.ts, where the rule lives so it can be tested.
   *
   * The server refuses the rest either way; what this removes is a rail of twelve
   * entries, ten of which answer with "This account has not been given access to that
   * screen" for somebody granted two.
   */
  const visibleNav = permittedNav(NAV, session?.user.permissions);

  /*
   * The badges are attached HERE rather than stored in NAV, because NAV is a module
   * constant shared by every mount — writing a count into it would leak one session's
   * backlog into the next one rendered in the same tab.
   */
  const navWithBadge = visibleNav.map((item) => {
    if (item.href === "/owner/requests" && waiting > 0) {
      return { ...item, badge: waiting };
    }
    if (item.href === "/owner/announcements" && (notices?.unread ?? 0) > 0) {
      return { ...item, badge: notices?.unread ?? 0 };
    }
    return item;
  });

  /*
   * The raised centre button on a phone, but only if Live is one of the screens this
   * account can actually open. Left unconditional it would put the single most prominent
   * control in the interface on top of a 403 for a delegate without `live`.
   */
  const primary = visibleNav.find((item) => item.href === PRIMARY?.href);

  return (
    <AppShell
      nav={navWithBadge}
      pathname={pathname}
      tenantName={session?.company.name ?? ""}
      /*
       * THREE ROLES REACH THIS CONSOLE, not two. The ternary here read "Owner" or
       * "Employee", so a delegate — who is neither, and whose whole defining property is
       * that they may look and not touch — was labelled "Employee" beside their own name.
       * On a screen showing the entire company's attendance, that is the one label that
       * misrepresents what the person holding it can do.
       */
      tenantSub={`${ROLE_LABEL[session?.user.role ?? ""] ?? "Employee"} · ${session?.user.name ?? ""}`}
      tenantLogoUrl={session?.company.logoUrl ?? null}
      loginHref="/owner/login"
      {...(primary ? { primary } : {})}
      settingsNav={permittedNav(SETTINGS_NAV, session?.user.permissions)}
      banner={
        <>
          {viewOnlyHere(
            pathname,
            session?.user.permissions,
            session?.user.writePermissions,
          ) && <ViewOnlyNote />}
          <NoticeBanner data={notices} onRead={() => void refreshNotices()} />
        </>
      }
    >
      {children}
    </AppShell>
  );
}

/**
 * "You can look at this screen but not change it", said before they try.
 *
 * Quiet on purpose — a line, not an alarm. It is not a problem with what they are doing;
 * it is what the owner chose, and the server refuses a change either way. What it saves
 * is the person who fills in a form and only then learns it will not save.
 */
function ViewOnlyNote() {
  return (
    <p
      role="note"
      className="mb-5 border-y border-line bg-surface px-4 py-2 text-label text-ink2 print:hidden"
    >
      <span className="font-semibold text-ink">View only.</span> You can look at this screen
      but not change anything on it. Ask the owner if you need to.
    </p>
  );
}

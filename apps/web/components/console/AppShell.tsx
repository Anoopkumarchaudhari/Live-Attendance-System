"use client";

import Link from "next/link";
import type { Route } from "next";
import { useEffect, useState } from "react";
import { env } from "../../lib/env";
import { SyncPill } from "./SyncPill";
import { NAV_ICONS, type NavIconName } from "./NavIcons";
import { SignOutButton } from "./SignOutButton";
import { ChangePasswordButton } from "./ChangePasswordButton";
import { NotificationToggle } from "./NotificationToggle";
import { ThemeToggle } from "./ThemeToggle";
import { RailSettings } from "./RailSettings";
import { SHEET_ROW, SHEET_ROW_ICON } from "./railRow";
import { Drawer } from "../ui/Drawer";
import { InstallButton } from "../pwa/InstallButton";

/**
 * DESIGN_PROMPT.md §3.1 — the console shell.
 *
 *   56px header · 232px sidebar collapsing to a 68px rail · mobile bottom tab bar
 *
 * Purely presentational: both consoles bring their own session handling and hand this
 * the resolved identities. That split matters because the header's two halves come
 * from different places and must not be allowed to blur —
 *
 *   left  = PLATFORM identity, from env, identical for every customer
 *   right = TENANT identity, from the company row, never from configuration
 *
 * An owner who is unsure whose data is on screen is the failure this prevents.
 */

export interface NavItem {
  href: Route;
  label: string;
  /**
   * Which icon from NAV_ICONS to draw. A name from a fixed set rather than a free
   * glyph string, so a typo is a compile error instead of a blank square in the rail.
   */
  icon: NavIconName;
  /**
   * How many things on this screen are waiting on the user. Omitted or 0 draws nothing.
   *
   * Passed IN rather than fetched by the nav, because the nav renders three times on a
   * phone — the rail, the tab bar and the overflow sheet — and all three are mounted at
   * once (`lg:hidden` is CSS, not a conditional). A component that fetched its own
   * count would ask the server three times for one number.
   */
  badge?: number;
}

const COLLAPSE_KEY = "la.sidebar.collapsed";

/**
 * The unread count on a nav item.
 *
 * A NUMBER, NOT A DOT. "Someone is waiting" and "eleven people are waiting" are
 * different situations and only one of them can be left until tomorrow. Capped at 9+
 * so a runaway queue cannot widen the rail or shove a tab label off-centre.
 *
 * The accessible name says what the number MEANS. On its own, "3" beside "Requests"
 * announces as "Requests 3", which could as easily be a shortcut key as a backlog.
 */
function NavBadge({
  count,
  className = "",
}: {
  count: number;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-pill bg-leave-soft px-1 text-[11px] font-semibold leading-none text-white ${className}`}
    >
      <span aria-hidden="true">{count > 9 ? "9+" : count}</span>
      <span className="sr-only">{count} waiting for a decision</span>
    </span>
  );
}

export function AppShell({
  nav,
  pathname,
  tenantName,
  tenantSub,
  tenantLogoUrl = null,
  showSync = true,
  loginHref,
  primary,
  settingsNav = [],
  banner,
  children,
}: {
  nav: readonly NavItem[];
  pathname: string;
  tenantName: string;
  tenantSub: string;
  /**
   * WHERE SIGNING OUT LANDS — the sign-in form for THIS console's role.
   *
   * It used to land on `/`, the marketing page, for every one of the four sign-out
   * controls below. That is the wrong destination for essentially everybody who reaches
   * it: signing out of a shop-floor handset is almost always the handover to the next
   * person on shift, and what they need is the form, not a product pitch with a "Create
   * an account" button on it. Staff who are not confident with phones read the landing
   * page as "the app has logged me out and lost me", and have to find their way through
   * Sign in → Staff before they can type anything.
   *
   * Required rather than defaulted, deliberately: a default is how the old `/` survived
   * in four call sites without anybody deciding it should. Each console names its own.
   */
  loginHref: Route;
  /**
   * The company's own logo, beside its name. Null for a company that has not set one,
   * which is most of them — the tenant block then reads exactly as it always has.
   *
   * It never replaces the PLATFORM mark on the other side of the bar. Those two answer
   * different questions — what product is this, and whose data am I looking at — and
   * collapsing them would leave a white-label console with no way to tell one company's
   * from another's on a shared device.
   */
  tenantLogoUrl?: string | null;
  /** A pending employee has nothing to sync, so the pill would only ever say "0". */
  showSync?: boolean;
  /**
   * The one action the phone exists for, raised into the centre of the mobile tab bar.
   * Passed in rather than inferred, so each console names its own primary action
   * instead of the shell guessing from an icon name.
   *
   * Must also appear in `nav` — the sidebar is the full list, and this only changes
   * where the item is drawn on a phone.
   */
  primary?: NavItem;
  /**
   * Screens that are reached from SETTINGS rather than from the navigation — the owner's
   * Profile and Permissions.
   *
   * NOT IN `nav`, and that is the whole of what this prop means: they are left out of
   * the rail and out of the phone's tab bar, and listed instead at the top of the
   * Settings sheet on a desktop and in the account block of the More sheet on a phone.
   * Every screen is still exactly one tap further than a nav item, on both.
   */
  settingsNav?: readonly NavItem[];
  /**
   * The strip above the page — the notice banner, or nothing.
   *
   * PASSED AS A NODE rather than fetched here, and that is what keeps this component
   * presentational. It also stops the payload being fetched twice: the shells already
   * read /me/notices for the bell's count, and a banner that fetched for itself made
   * the same request again on every navigation — then disagreed with the badge for up
   * to a minute, because the two copies refreshed on different schedules.
   */
  banner?: React.ReactNode;
  children: React.ReactNode;
}) {
  /** The overflow sheet behind "More", for the items the tab bar has no room for. */
  const [moreOpen, setMoreOpen] = useState(false);

  // A pending employee gets an empty nav. Rendering an empty sidebar and an empty tab
  // bar leaves two grey strips framing nothing, so both are dropped entirely — along
  // with the bottom padding that exists only to clear the tab bar.
  const hasNav = nav.length > 0;

  /*
   * How the phone bar divides up: two tabs, the raised primary, one tab, then More.
   *
   * Five slots is what fits a 390px screen at a 44px tap target. The primary is pulled
   * out of the list first so it is never drawn twice, and anything past the fourth slot
   * goes into the sheet rather than being dropped — the sidebar and the phone bar have
   * to reach the same set of pages.
   *
   * THE MORE SLOT IS NOW ALWAYS RESERVED, which is why this is a flat `min` rather than
   * the branch it was. More used to appear only when destinations were left over,
   * because destinations were all it held; it now also holds the sync status and
   * sign-out, which every console has. A budget that still assumed More might be absent
   * would hand its slot to a fifth tab and then draw More beside it anyway — six targets
   * on a 390px screen, each below the 44px minimum.
   */
  const rest = nav.filter((item) => item.href !== primary?.href);
  const inline = Math.min(rest.length, primary ? 3 : 4);
  const left = rest.slice(0, primary ? Math.min(2, inline) : inline);
  const right = rest.slice(left.length, inline);
  const overflow = rest.slice(inline);
  // "More" lights up when the page you are on lives inside it, or the bar would say
  // nothing is selected while you are clearly somewhere.
  //
  // A SETTINGS SCREEN COUNTS TOO. On a phone Profile and Permissions are opened from
  // this same sheet, so being on one of them is being somewhere inside More.
  const overflowActive = [...overflow, ...settingsNav].some(
    (item) => item.href === pathname,
  );

  /**
   * THE BELL ON THE PHONE BAND — the notices item, promoted out of the navigation.
   *
   * WHY IT IS NOT A TAB. The bar has five slots and no sixth: 390px at a 44px tap target
   * is the constraint the whole layout above is built around. Notices lands in the
   * overflow sheet on both consoles, which meant the one count in this product that is
   * meant to be noticed was invisible until somebody opened a menu looking for it.
   * The band is on screen every second of every session and had room to spare.
   *
   * DERIVED FROM `nav` RATHER THAN PASSED IN. The count already travels on the notices
   * item — both shells attach it there from the same `/me/notices` read that feeds the
   * strip above the page. Taking it from the same place is what guarantees the bell and
   * the row inside the More sheet can never disagree; a second prop fed from a second
   * fetch is exactly the drift the comment on `badge` warns about.
   *
   * Matched on the ICON, not the href, because the two consoles use different paths for
   * the same destination and `icon` is the typed field that says what a nav item IS.
   */
  const notices = nav.find((item) => item.icon === "announcements");

  /**
   * Starts expanded and corrects itself after mount rather than reading localStorage
   * during render: the server has no idea what this user chose, and rendering the
   * collapsed rail on the server for an expanded user produces a hydration mismatch
   * that React resolves by silently discarding the markup.
   */
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    setCollapsed(window.localStorage.getItem(COLLAPSE_KEY) === "1");
  }, []);

  function toggle() {
    setCollapsed((c) => {
      const next = !c;
      window.localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
      return next;
    });
  }

  return (
    // `print:min-h-0` — see the note on the layout column below. A min-height of one
    // viewport is one BLANK SHEET when everything inside it is display:none.
    /*
     * NAVY UNDERNEATH EVERYTHING, which is what leaves no corner to cover.
     *
     * The chrome is square and runs to the edge, so the display's own curve crops it and
     * reveals this layer — the same navy it was cropping. There is nothing to see at the
     * corner because there is nothing DIFFERENT at the corner, which is the only version
     * of this that has looked right: a lighter page behind gave bright notches, and
     * rounding the app itself over a dark bezel gave four empty triangles.
     *
     * `bg-ground` moved down to the content column — VISION's #F2F2F3, a paler flatter
     * grey than the console's canvas. From lg up the desktop keeps its own canvas and
     * none of this applies: the handoff is a phone design and the two consoles are not
     * being merged.
     *
     * `no-scrollbar` is the phone's, and the reason is in globals.css: a scrollbar drawn
     * down the side of a phone screen is the one detail that says "this is a web page"
     * about an app that is otherwise indistinguishable from a native one.
     */
    <div className="rim-aurora no-scrollbar min-h-screen bg-nav print:min-h-0 lg:bg-canvas">
      {/*
       * THE PHONE HEADER (below lg).
       *
       * A native-app band rather than the desktop's hairline bar: a solid brand field,
       * rounded off at the bottom, the company on it in white. On a 390px screen the
       * desktop header's two grey identity blocks sit side by side and neither fits,
       * and a phone user already knows which product they opened — so the space goes
       * to WHOSE data this is, which is the thing worth confirming.
       *
       * `bg-nav` — #050E25, and SQUARE. Both come straight from the VISION handoff,
       * which marks the navy as a brand requirement not to be substituted and sets the
       * radius on chrome to zero. That reverses two things this band has been through
       * recently: the machined black face it wore before, and the rounded bottom it has
       * had since it was navy. `.metal-band` is retired with it.
       *
       * THE TOP PADDING IS MEASURED, NOT FIXED — and that is a correction.
       *
       * The handoff specifies 52px of top clearance, which is the iPhone status bar it
       * was drawn on plus a few pixels of air. Hard-coded, that 52px is dead navy space
       * everywhere there is no status bar to clear: in a browser tab, in a desktop
       * window narrowed to phone width, and on every Android whose bar is nearer 24px.
       * It read as a large empty band above the wordmark, which is what it was.
       *
       * `env(safe-area-inset-top)` is the number the handoff was approximating. It is
       * the notch on an installed iPhone (~47px), the status bar on Android, and ZERO in
       * a browser — so the band is 52-ish where it needs to be and 14px where it does
       * not. The sides, bottom and row gap stay exactly as specified.
       */}
      {/*
       * (`viewport-fit: cover` in the root layout is what makes that inset non-zero on an
       * installed phone — without it the browser reports 0 and the header would sit under
       * the clock.)
       *
       * Written as its own element instead of responsive classes on the desktop one:
       * the two differ in structure, not in size, and one element trying to be both
       * ends up with a class list nobody can read.
       */}
      {/*
       * PINNED, so it does not scroll away.
       *
       * The band carries the only two facts that are true of every screen — which
       * product, and whose records — plus the bell, which is the one control that has to
       * be reachable from wherever somebody has scrolled to. All three used to leave the
       * viewport on the first flick of a month-long list.
       *
       * `sticky`, not `fixed`: sticky keeps the header in the flow, so the content below
       * starts underneath it without anyone having to maintain a magic top padding that
       * matches its height. z-30 puts it over the page and under the drawers.
       */}
      {/*
       * SQUARE, AND EDGE TO EDGE. The corners were rounded off at 28px over a near-black
       * bezel, and the result was the thing that reads worst of all: two empty triangles
       * at the top of the screen and two more at the bottom, framing nothing.
       *
       * The lesson, having now tried it both ways, is that an app filling a phone screen
       * has no outer corners of its own to round. The rounding belongs to the DISPLAY,
       * whose radius is a different number on every handset and is applied by the
       * hardware as a mask. Anything the app draws inside that mask is either hidden by
       * it or, if the app rounds itself as well, leaves a gap between the two curves.
       *
       * So the chrome runs to the edge and the phone's own curve crops it — which is what
       * every native app on the device does, and why none of them has a visible corner.
       * The one radius left is the content sheet's, which is an interior edge between two
       * surfaces rather than the outside of the app.
       */}
      <header className="sticky top-0 z-30 flex flex-col gap-[14px] bg-nav px-[18px] pb-4 pt-[calc(env(safe-area-inset-top)+14px)] print:hidden lg:hidden">
        {/*
         * PURE IDENTITY: what product, then whose data. The band used to carry the sync
         * pill and a sign-out chip as well; both now live in the More sheet, because on
         * a phone this band is on screen for every second of every session and neither
         * of them is something you look at more than once a day.
         *
         * What stays is the pair of questions worth answering permanently — which
         * product am I in, and whose records are these — and the name now gets the full
         * width instead of sharing the row with a control.
         */}
        <div className="flex items-center justify-between gap-3">
          <Link
            href={nav[0]?.href ?? ("/" as Route)}
            className="flex min-w-0 items-center gap-2 text-white"
          >
            <img
              src={env.NEXT_PUBLIC_APP_LOGO_URL}
              alt=""
              width={20}
              height={20}
              className="h-5 w-auto shrink-0"
            />
            {/*
             * THE WORDMARK, at the handoff's 19px / .22em. That tracking is most of the
             * effect — a condensed face set wide is the whole "engineering document"
             * idiom, and at the old label size it read as a caption instead.
             */}
            <span className="truncate font-display text-[19px] font-semibold uppercase leading-none tracking-[0.22em]">
              {env.NEXT_PUBLIC_APP_NAME}
            </span>
          </Link>
          {/*
           * THE FALLBACK, and the reason this is not simply deleted.
           *
           * Sync and sign-out moved into the More sheet — but that sheet is opened from
           * the tab bar, and a shell with no nav (a PENDING EMPLOYEE) has no tab bar to
           * open it from. Moving them unconditionally would strand that person on
           * /employee/pending with no way to sign out, which is the single control they
           * are most likely to want: it is the screen you land on when you signed up
           * against the wrong company.
           *
           * So when there is no bar, the band keeps them. onFill: this is the brand
           * field, not a page surface.
           */}
          <div className="flex shrink-0 items-center gap-1">
            {!hasNav && showSync && <SyncPill onFill />}

            {/*
             * THE BELL — the handoff's 34px hairline square, with the red count
             * overlapping its top-right corner.
             *
             * ROUNDED AT `ctl` (10px), which the handoff draws square. On a 34px box that
             * radius is enough to soften the corner without turning it into a lozenge,
             * and it is the same value every field and control in the console already
             * takes — so the one bordered box on the band matches the rest of the app
             * rather than the one plate it was drawn on.
             *
             * DRAWN AT 34px AND HIT AT 44px. §9's tap target is not negotiable on a
             * shop-floor phone, and the handoff's square is 10px short of it. The
             * `::before` inset resolves that without changing a pixel of the drawing:
             * the box stays 34px, the touch area extends 5px past it on every side. A
             * design and an ergonomic minimum disagreeing is not a reason to drop
             * either — it is a reason for the visible box and the pressable box to stop
             * being the same box.
             *
             * The count is the accessible name, not a decoration beside it. "Notices"
             * with a 3 hanging off it announces as "Notices 3", which says nothing about
             * what the 3 counts — so the label spells it out and the badge is hidden.
             */}
            {notices && (
              <Link
                href={notices.href}
                aria-current={pathname === notices.href ? "page" : undefined}
                aria-label={
                  notices.badge
                    ? `${notices.label}, ${notices.badge} unread`
                    : notices.label
                }
                className="relative flex h-[34px] w-[34px] items-center justify-center rounded-ctl border border-white/[0.18] text-white transition-colors duration-micro before:absolute before:-inset-[5px] before:content-[''] hover:bg-white/[0.08]"
              >
                {(() => {
                  const Bell = NAV_ICONS[notices.icon];
                  return <Bell className="h-[17px] w-[17px]" />;
                })()}

                {/*
                 * OVERLAPPING THE CORNER, not tucked inside it — the handoff hangs the
                 * badge 6px off the top and right of the square, which is what makes it
                 * read as applied to the button rather than as part of its contents.
                 *
                 * The one round object on this screen apart from the Live disc, and the
                 * handoff says so explicitly: radius 0 everywhere, "only the badge (8px
                 * pill) and Live FAB (circle) are round".
                 */}
                {notices.badge ? (
                  <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-[8px] bg-badge px-1 text-[10px] font-bold leading-none text-white">
                    <span aria-hidden="true">
                      {notices.badge > 9 ? "9+" : notices.badge}
                    </span>
                  </span>
                ) : null}
              </Link>
            )}
          </div>
        </div>

        {/*
         * THE IDENTITY BLOCK — the person over the company, at the handoff's sizes: 24px
         * condensed at .06em over 11px at .28em. The two rows are one unit with a 2px
         * gap, which is why they are no longer two separately-margined blocks.
         */}
        <div className="flex flex-col gap-0.5">
          <div className="flex items-center gap-2">
            {tenantLogoUrl && (
              /*
               * `object-contain` on a fixed box, never `cover`: a logo is a mark, and a
               * cropped mark is a defaced one. A plain <img> because the src is a
               * short-lived signed link to a private bucket — the one thing next/image
               * cannot fetch and cache.
               */
              <img
                src={tenantLogoUrl}
                alt=""
                /*
                 * ROUNDED, and `object-contain` is why it is safe to round. The image is
                 * fitted inside the 24px box rather than cropped to fill it, so the
                 * corners being clipped removes empty box, not artwork — the mark itself
                 * never touches them. `bg-white/10` gives a logo with a transparent
                 * ground something to sit on, so a dark mark does not vanish into the
                 * band.
                 */
                className="h-6 w-6 shrink-0 rounded-pill bg-white/10 object-contain"
              />
            )}
            <p className="truncate font-display text-2xl font-semibold uppercase leading-none tracking-[0.06em] text-white">
              {tenantName}
            </p>
          </div>

          <div className="flex items-center justify-between gap-3">
            {/*
             * `nav-muted`, and NOT the mono face any more. The company line is set in the
             * body face at 11px/.28em — wide tracking is what carries the "plate
             * annotation" reading, and a monospace was doing that job with letterforms
             * instead of with space.
             */}
            <span className="min-w-0 truncate text-[11px] uppercase leading-none tracking-[0.28em] text-nav-muted">
              {tenantSub}
            </span>
          {/*
           * Same fallback as the pill above: only when there is no tab bar, and so no
           * More sheet, to hold it.
           *
           * No `tone` override any more. This used to pass `btn-ghost btn-on-fill`,
           * because the old default was red TEXT and red text on the brand band is
           * nearly invisible. The default is now a filled `btn-danger`, which carries
           * its own white label and needs nothing special to sit on a coloured field.
           */}
            {!hasNav && <SignOutButton loginHref={loginHref} />}
          </div>
        </div>
      </header>

      {/*
       * THE DESKTOP HEADER, ON THE SAME NAVY AS THE PHONE'S BAND.
       *
       * It was a pale translucent surface with a hairline under it, which made the two
       * consoles two different products at two window widths: navy chrome top and bottom
       * on a phone, a white bar and a white rail on a desktop. `bg-nav` is one token and
       * one decision, and both ends of the app now frame the page the same way.
       *
       * SOLID, NOT `bg-nav/85 backdrop-blur`. Translucency is worth having over a light
       * page, where the content showing through reads as depth; over a near-black it
       * reads as the header having been printed slightly wrong. It also means the header
       * is exactly the specified colour rather than a per-scroll-position average of it.
       *
       * The rule under it is `white/10` rather than `border-line`: a mid-grey hairline
       * on navy is a light stripe, and the edge between the chrome and the page wants to
       * be a shade of the chrome.
       */}
      <header className="sticky top-0 z-30 hidden h-header border-b border-white/10 bg-nav print:hidden lg:block">
        {/* Full-bleed: the console uses the whole window, not a centred column. */}
        <div className="flex h-header items-center justify-between gap-4 px-2">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={toggle}
              aria-expanded={!collapsed}
              aria-label={
                collapsed ? "Expand navigation" : "Collapse navigation"
              }
              // `btn-on-fill` is the ghost variant's on-a-coloured-field treatment: a
              // white label and a white hairline instead of ink and `--line`, both of
              // which disappear into navy.
              className={`btn btn-ghost btn-on-fill btn-icon ${
                hasNav ? "hidden lg:inline-flex" : "hidden"
              }`}
            >
              <span aria-hidden="true">☰</span>
            </button>

            {/* PLATFORM identity. */}
            <Link
              href={nav[0]?.href ?? ("/" as Route)}
              className="flex items-center gap-2"
            >
              {/* width/height are stated so the sticky console header does not reflow
                  when the image lands — it is on screen for the whole session. */}
              <img
                src={env.NEXT_PUBLIC_APP_LOGO_URL}
                alt=""
                width={40}
                height={28}
                className="h-7 w-auto shrink-0"
              />
              {/*
               * The wordmark with the maker's mark set UNDER it, as a lockup.
               *
               * It used to float in the centre of the bar, which read as a third
               * identity competing with the product on the left and the company on the
               * right — three things claiming to name what you are looking at. Stacked
               * here it is subordinate to the wordmark, which is what a maker's mark is.
               *
               * `leading-none` on the column and explicit small leading on each line:
               * two stacked lines inheriting the header's line-height overflow 56px.
               */}
              <span className="flex flex-col leading-none">
                <span className="font-display text-body font-semibold uppercase tracking-wide text-white">
                  {env.NEXT_PUBLIC_APP_NAME}
                </span>
                {/*
                 * NOT `uppercase`. Shouting it puts the credit at the same visual weight
                 * as the product name directly above, which is the thing being avoided —
                 * sentence case and a smaller size are what make it read as a byline.
                 *
                 * aria-hidden keeps the link's accessible name "VISION" rather than
                 * "VISION by Anoop Kumar"; this is a decorative mark, not a destination.
                 */}
                <span
                  aria-hidden="true"
                  className="mt-1 font-mono text-[10px] leading-none tracking-[0.1em] text-nav-muted"
                >
                  By {env.NEXT_PUBLIC_FOUNDER_NAME}
                </span>
              </span>
            </Link>
          </div>

          {/* `min-w-0` here too: the cap has to be able to reach the child that truncates,
              and a flex item that will not shrink stops it one level short. */}
          <div className="flex min-w-0 items-center gap-3">
            {/* TENANT identity — the company's own logo, then its name and the person. */}
            {tenantLogoUrl && (
              <img
                src={tenantLogoUrl}
                alt=""
                // Rounded AND on `white/10`, to match the phone band's copy of the same
                // mark exactly — both now sit on the same navy, so a logo with a
                // transparent ground needs the same thing to sit on.
                className="h-8 w-8 shrink-0 rounded-pill bg-white/10 object-contain"
              />
            )}
            {/*
             * `min-w-0` IS THE FIX FOR THE PAGE'S HORIZONTAL SCROLLBAR.
             *
             * A flex item's `min-width` defaults to `auto`, which means "never smaller
             * than my content" — so this block refused to shrink and pushed the header
             * wider than the window. Every console page then had a horizontal scrollbar
             * along the bottom, and the company name ran under the avatar and off the
             * right edge, which is what it looked like from the outside.
             *
             * The `truncate` on both lines below could not help: an ellipsis needs a
             * constrained width to be constrained TO, and until this the width was
             * whatever the longest company name happened to be.
             *
             * `sm:max-w-none` is what exposed it. Below `sm` the 45vw cap was doing this
             * job by accident, so the bug only ever showed on the desktop console.
             */}
            <div className="min-w-0 max-w-[45vw] text-right leading-tight sm:max-w-none">
              <span className="block truncate font-display text-body font-semibold uppercase tracking-wide text-white">
                {tenantName}
              </span>
              <span className="block truncate font-mono text-label uppercase tracking-[0.08em] text-nav-muted">
                {tenantSub}
              </span>
            </div>
            {/*
             * Same fallback as the phone band: sign-out lives at the foot of the rail
             * now, and the rail only exists when there is a nav. A pending employee has
             * neither, so on that one screen it stays up here.
             */}
            {!hasNav && <SignOutButton loginHref={loginHref} />}
          </div>
        </div>
      </header>

      {/*
       * The row is given the viewport's remaining height so the sidebar's fill reaches
       * the bottom of the window even on a short page. Without it the flex row is only
       * as tall as its content, and the sidebar stops mid-screen with the page colour
       * showing beneath it.
       */}
      {/*
       * `print:min-h-0` is what stops a download starting with a blank page.
       *
       * `min-h-[100vh - header]` is right on screen: it keeps the rail full-height on a
       * short page. In print it is a MINIMUM OF ONE VIEWPORT that nothing can collapse —
       * the chrome inside is display:none and the page content is print:hidden, so the
       * box is empty, and an empty box a page tall is a page of blank paper before the
       * document. Which is exactly what it produced.
       */}
      <div className="flex min-h-[calc(100vh-theme(spacing.header))] print:min-h-0">
        {hasNav && (
          <nav
            aria-label="Console"
            // Width is the only animated property here and it is deliberate: the rail is
            // a layout change, not a decoration, and 280ms of it reads as the panel
            // moving rather than the page reflowing.
            className={`hidden shrink-0 border-r border-white/10 bg-nav transition-[width] duration-panel ease-in-out motion-reduce:transition-none print:hidden lg:block ${
              collapsed ? "w-rail" : "w-sidebar"
            }`}
          >
            {/*
             * THE STICKY ELEMENT IS THIS COLUMN, not the list, and it is pinned to
             * exactly the viewport height below the header.
             *
             * Both are what put the sync footer at the BOTTOM OF THE RAIL rather than
             * below the last nav item: `mt-auto` has nothing to push against in a box
             * only as tall as its contents, and a footer that scrolled away with the
             * list would be a status you cannot see at the moment you want it. `h-`
             * rather than `min-h-` so a console that ever grows past eight destinations
             * scrolls the list instead of pushing the footer off the screen.
             */}
            <div className="sticky top-header flex h-[calc(100vh-theme(spacing.header))] flex-col">
              <ul className="flex-1 space-y-1 overflow-y-auto py-4">
                {nav.map((item) => {
                  const active = pathname === item.href;
                  return (
                    <li key={item.href} className="relative">
                      {/*
                       * §3.1 — a 3px marker on the LEFT EDGE of the sidebar, not a border
                       * on the item. It survives the collapse, and it reads as "you are
                       * here in this list" rather than "this box is selected".
                       */}
                      {active && (
                        // `accent`, not `brand`: #3D6FA5 against #050E25 is a 3px stripe
                        // of one dark blue on another, and the marker's whole job is to
                        // be caught peripherally. The steel reads at a glance.
                        <span
                          aria-hidden="true"
                          className="absolute inset-y-1 left-0 w-[3px] bg-accent"
                        />
                      )}
                      <Link
                        href={item.href}
                        // aria-current, not only a colour: the active item has to be
                        // discoverable without seeing the highlight.
                        aria-current={active ? "page" : undefined}
                        title={collapsed ? item.label : undefined}
                        // The same geometry as RAIL_ROW below it, radius included — the
                        // hover and active fills are what the corner is for.
                        className={`mx-2 flex min-h-[44px] items-center gap-3 rounded-ctl px-3 text-body transition-colors duration-micro ${
                          collapsed ? "justify-center" : ""
                        } ${
                          /*
                           * THE SAME TWO CUES THE PHONE TAB BAR USES — white AND a
                           * heavier weight for the current page, `nav-idle` for the
                           * rest. `bg-brand-wash`/`text-brand-ink` are a pale tint and a
                           * dark blue built for a white rail; on navy the tint is
                           * invisible and the label is unreadable. A translucent white
                           * fill is the equivalent that works on a coloured field, and
                           * it tints with whatever the rail is rather than needing its
                           * own token.
                           */
                          active
                            ? "bg-white/[0.12] font-medium text-white"
                            : "text-nav-idle hover:bg-white/[0.08] hover:text-white"
                        }`}
                      >
                        {/* Decorative: the label beside it is the accessible name, and
                          when the rail is collapsed that label becomes sr-only rather
                          than disappearing. */}
                        {(() => {
                          const Icon = NAV_ICONS[item.icon];
                          return (
                            /*
                             * `rail-icon` is what carries the hover fill — a rounded
                             * square that grows from a hairline of this item's own colour
                             * to a solid one, with the glyph turning white as it lands.
                             * See globals.css; the colour is chosen there by position, so
                             * a nav item added later is in the scheme without anybody
                             * remembering to put it there.
                             */
                            <span className="rail-icon relative shrink-0">
                              <Icon
                                className={`relative h-5 w-5 ${
                                  active ? "text-white" : "text-nav-idle"
                                }`}
                              />
                              {/* When the rail is collapsed the label is sr-only, so the
                                count has nowhere to sit but on the icon — and that is
                                exactly when it matters most, since the label that would
                                have explained the screen is gone. */}
                              {collapsed && item.badge ? (
                                <NavBadge
                                  count={item.badge}
                                  className="absolute -right-2 -top-1.5"
                                />
                              ) : null}
                            </span>
                          );
                        })()}
                        {/* Hidden by width, not unmounted, so the label fades with the
                        panel instead of popping out of existence mid-transition. */}
                        <span className={collapsed ? "sr-only" : "truncate"}>
                          {item.label}
                        </span>
                        {!collapsed && item.badge ? (
                          // Pushed to the far edge so every count in the rail lines up,
                          // however long the labels beside them are.
                          <NavBadge count={item.badge} className="ml-auto" />
                        ) : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>

              {/*
               * THE RAIL FOOT — §4.5's sync status and the way out, both moved down off
               * the header.
               *
               * They sat in the top bar flanking the company name, where they competed
               * with the tenant identity for the eye and said nothing most of the time:
               * the honest answer is "Synced" all day, and sign-out is pressed once a
               * session at most. Down here they are ambient rather than the second and
               * third loudest things in a bar whose whole job is to say whose data this
               * is — and now one fold further back still, behind Settings, which is
               * where the reasoning continues (RailSettings).
               *
               * DESKTOP ONLY, by construction: this rail is `lg:block`. The phone's copy
               * of both lives in the More sheet, and its band keeps them only when there
               * is no nav at all — see the fallbacks up there. Neither of those folds:
               * a sheet a person opened deliberately is already the fold.
               */}
              <RailSettings
                collapsed={collapsed}
                showSync={showSync}
                loginHref={loginHref}
                links={settingsNav}
                pathname={pathname}
              />
            </div>
          </nav>
        )}

        <main
          id="main"
          /*
           * 18px sides and 96px of bottom clearance on a phone, both from the handoff —
           * the 96 is what keeps the last row of a list clear of the tab bar AND of the
           * Live disc hanging 38px above it. `env()` is added on top for the home
           * indicator, which the handoff's fixed 26px cannot know about.
           */
          /*
           * THE LIGHT SHEET, with its top corners rounded off the navy above it.
           *
           * The ground is a separate surface from the band now that the band is pinned,
           * and the 20px radius is what says so — it reads as a page lifted onto the
           * chrome rather than as a colour change halfway down the screen. It is also
           * the one radius the handoff's square language leaves room for: the same
           * "only the badge and the disc are round" clause covers the shell itself,
           * which is chrome rather than a card.
           *
           * 18px sides, and the bottom clears the tab bar plus the Live disc hanging 38px
           * above it. It came down from 96px with the bar's own padding: the clearance
           * has to track the height of the thing being cleared, or trimming the bar just
           * moves the dead space from under the labels to under the last row of the list.
           * `env()` is added on top for the home indicator.
           *
           * TEN PIXELS AT THE TOP on the desktop console. No page carries a heading or
           * a lead line any more, so every one opens straight on its controls or its
           * first card, and the 24px the headings used to sit in read as an empty band
           * between the header and the content. The phone keeps 18px: the band above
           * it is dark, and the first control wants that breath.
           */
          className={`no-scrollbar min-w-0 flex-1 rounded-t-[20px] bg-ground px-[18px] py-[18px] lg:rounded-none lg:bg-transparent lg:px-4 lg:pt-[10px] lg:pb-8 ${
            hasNav
              ? "pb-[calc(env(safe-area-inset-bottom)+80px)]"
              : "pb-[calc(env(safe-area-inset-bottom)+32px)]"
          }`}
        >
          {/*
           * ABOVE THE PAGE, IN BOTH CONSOLES, on every screen — which is the whole
           * reason the slot lives in the shell rather than on a dashboard.
           *
           * Inside <main> rather than above the sidebar: it belongs to the page, scrolls
           * with it, and must not push the fixed navigation around.
           */}
          {banner}
          {children}
        </main>
      </div>

      {/* §3.1 — bottom tab bar below lg. Thumb-reachable, and it does not scroll away. */}
      {hasNav && (
        <>
          {/*
           * `bg-nav` — the same navy as the header, per the handoff, and no border or
           * blur. The bar used to be a translucent pale surface with a hairline over it;
           * against a solid navy band at the top of the screen that read as an unrelated
           * strip. Two solid navy fields, top and bottom, is the frame the design is.
           *
           * `items-end` and the 26px bottom padding are the handoff's, and the padding is
           * ON TOP of the safe-area inset rather than instead of it: 26px is the home
           * indicator on the phone this was drawn for, and `env()` is what makes it right
           * on the ones it was not.
           */}
          <nav
            aria-label="Console"
            /*
             * Square and full-bleed, for the reason set out on the header above.
             *
             * THE BOTTOM PADDING IS MEASURED, NOT FIXED — the same correction the header
             * needed, and it was still wrong here in both directions at once. The
             * handoff's 26px is home-indicator clearance for the iPhone it was drawn on,
             * and it was being added ON TOP of `env(safe-area-inset-bottom)`: on a phone
             * that is the indicator counted twice, and in a browser — where the inset is
             * 0 and there is no indicator to clear — it was 26px of dead navy under the
             * labels, which is the strip that looked like a gap.
             *
             * 8px is the real padding the bar wants under its labels. The inset supplies
             * the clearance where a home indicator actually exists and nothing where it
             * does not.
             */
            className="fixed inset-x-0 bottom-0 z-30 bg-nav px-1.5 pt-2.5 print:hidden lg:hidden"
            style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 8px)" }}
          >
            <ul className="flex items-end justify-around">
              {left.map((item) => (
                <Tab
                  key={item.href}
                  item={item}
                  active={pathname === item.href}
                />
              ))}

              {/*
               * The raised primary action.
               *
               * Punching in is the only thing most staff open this app to do, and on a
               * phone it should not be one tab among seven. It gets the centre, a
               * filled brand tile and a lift above the bar — the shape a thumb goes to
               * without reading. `-mt-5` overhangs the bar, which is why the bar has no
               * overflow clipping.
               */}
              {primary && (
                <li className="flex w-16 shrink-0 justify-center">
                  {/*
                   * THE LIVE DISC — 58px, domed accent, two thirds of it clear of the bar.
                   *
                   * The shading is `.live-disc` in globals.css: a lit dome, a gloss, a
                   * rim and a cast shadow, plus a press that flattens all four. It is a
                   * class rather than utilities because none of those four can be written
                   * as one — and `bg-accent`, `shadow-lift` and the colour transition are
                   * gone from here because the class now owns all three.
                   *
                   * A MARGIN AND A TRANSFORM, and the pair is the whole trick. The lift
                   * was a negative margin alone, raised from 38px to 52px, and the disc
                   * barely moved either time — because this bar is `items-end`. Under
                   * flex-end every item's margin box is placed against the BOTTOM of the
                   * line, so a negative top margin does not lift anything: it only shrinks
                   * what the item contributes to the line's height. The disc's foot stayed
                   * pinned to the row whatever number went in.
                   *
                   * So the two jobs are split. `-mt-[14px]` is layout: it takes the disc's
                   * 58px contribution down to the tabs' own 44px, so the bar does not grow
                   * a taller row to hold it. `-translate-y-[34px]` is the lift, and a
                   * transform moves paint without touching layout — nothing reflows, and
                   * the number means exactly what it says.
                   *
                   * 34px is the tuning knob. Larger floats the disc further off the bar;
                   * past ~54 it detaches entirely and the navy collar stops reading as the
                   * bar swelling up to carry it.
                   *
                   * NOT `.btn` any more. That stack brings a 999px pill, a metal rim, a
                   * gloss and a bloom; the handoff's disc is a flat accent circle, and the
                   * one thing on this screen allowed to be round at all. Overriding four
                   * of `.btn`'s layers to arrive at a plain circle is how a component ends
                   * up unreadable.
                   *
                   * THE RING IS THE BAR'S OWN NAVY, not the page's ground.
                   *
                   * A ground-coloured ring drew a pale halo around the disc — correct if
                   * the disc were floating over the page, wrong for one that belongs to
                   * the bar. In the bar's colour the ring reads as the navy swelling up
                   * to carry it: continuous with the bar where they meet, and a navy
                   * collar against the ground where the disc overhangs. That collar is
                   * the point rather than a side effect — it is what keeps the disc
                   * attached to the bar now that only its foot overlaps.
                   */}
                  <Link
                    href={primary.href}
                    aria-current={
                      pathname === primary.href ? "page" : undefined
                    }
                    aria-label={primary.label}
                    className={`live-disc -mt-[14px] flex h-[58px] w-[58px] -translate-y-[32px] flex-col items-center justify-center gap-px rounded-pill border-4 border-nav text-white ${
                      pathname === primary.href ? "brightness-110" : ""
                    }`}
                  >
                    {(() => {
                      const Icon = NAV_ICONS[primary.icon];
                      return <Icon className="h-[18px] w-[18px]" />;
                    })()}
                    <span className="text-[9px] font-semibold leading-none">
                      {primary.label}
                    </span>
                  </Link>
                </li>
              )}

              {right.map((item) => (
                <Tab
                  key={item.href}
                  item={item}
                  active={pathname === item.href}
                />
              ))}

              {/*
               * Overflow, rather than dropping destinations. Seven tabs on a 390px
               * screen is 55px each — under the 44px tap target once padding is taken
               * off, and unreadable besides. Nothing becomes unreachable.
               *
               * UNCONDITIONAL. It was `overflow.length > 0`, from when this held nothing
               * but leftover destinations; the sheet now also holds sync and sign-out,
               * so a console small enough to fit every page in the bar would otherwise
               * render no More tab and take sign-out off the phone entirely.
               */}
              <li className="w-16 shrink-0">
                <button
                  type="button"
                  onClick={() => setMoreOpen(true)}
                  aria-haspopup="dialog"
                  aria-expanded={moreOpen}
                  className={`flex min-h-[44px] w-full flex-col items-center gap-[3px] transition-colors duration-micro ${
                    overflowActive ? "text-white" : "text-nav-idle hover:text-white"
                  }`}
                >
                  {/* An ellipsis, per the handoff — three dots rather than the three
                      rules this drew before. A hamburger promises a full menu; this
                      opens the leftovers, and the ellipsis is the glyph for that. */}
                  <svg
                    viewBox="0 0 24 24"
                    className="h-5 w-5"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <circle cx="5" cy="12" r="1.4" />
                    <circle cx="12" cy="12" r="1.4" />
                    <circle cx="19" cy="12" r="1.4" />
                  </svg>
                  <span
                    className={`text-[10px] leading-none tracking-[0.06em] ${
                      overflowActive ? "font-bold" : ""
                    }`}
                  >
                    More
                  </span>
                </button>
              </li>
            </ul>
          </nav>

          <Drawer
            open={moreOpen}
            onClose={() => setMoreOpen(false)}
            title="Menu"
            /*
             * SYNC AND SIGN-OUT, in the sheet's sticky footer rather than as two more
             * rows in the list above.
             *
             * They are not destinations. Everything in that list navigates somewhere and
             * closes the sheet behind you; these two report state and end the session.
             * Mixing them into the same rhythm of rows is how someone tapping down a
             * menu ends up signed out. The footer is a different surface, below a rule,
             * and it is where a sheet's actions are expected to be.
             *
             * The pill here is the FULL one, not `onFill` — the sheet is a page surface,
             * not the brand band — which also means the "Retry now" button comes with it.
             * That is the first time a phone user has had a way to force a retry: on the
             * band it was there but sat on a strip already carrying the whole identity
             * block, and it showed only when something was already wrong.
             */
            footer={
              <div
                className={`flex items-center gap-3 ${
                  showSync ? "justify-between" : "justify-end"
                }`}
              >
                {showSync && <SyncPill />}
                <SignOutButton loginHref={loginHref} />
              </div>
            }
          >
            {/*
             * INSTALL, at the top of the sheet and above the destinations.
             *
             * This is the single most valuable place in the product to offer it. Everyone
             * else who sees an install prompt is a visitor reading a marketing page; the
             * person here is signed in, standing somewhere with their phone out, and about
             * to do this again tomorrow morning and every morning after. They are the user
             * the installed copy is FOR.
             *
             * It renders nothing at all once the app is installed — see InstallButton —
             * so this is not a permanent row in a menu people open every day.
             *
             * `fallback="navigate"` is REQUIRED here, not a preference. This sheet is a
             * Drawer; the button's default fallback opens another Drawer, and two of them
             * nested means two focus traps fighting and two body-scroll locks — the inner
             * one's cleanup restores `overflow` to the outer one's `hidden`, leaving the
             * page unscrollable after both are closed.
             */}
            <InstallButton
              className="btn btn-secondary btn-block"
              // The rule and the spacing belong to the button, so both disappear with it
              // once the app is installed rather than leaving a divider over nothing.
              wrapperClassName="mb-4 border-b border-line pb-4"
              fallback="navigate"
              label="Install app"
            />

            {/*
             * Guarded, because the More tab no longer implies there is anything left
             * over: a console whose pages all fit in the bar still opens this sheet, for
             * the footer. An unguarded list would render as a band of empty padding
             * under the title.
             */}
            {/*
             * THE ACCOUNT ROW, under the destinations and above the footer's actions —
             * the same order the desktop rail puts it in, where Settings unfolds into
             * sync, password and sign-out beneath the nav list.
             *
             * A phone had no route to this at all before: the rail's Settings block is
             * `lg:` only and this sheet, which stands in for it, listed pages, install
             * and sign-out. Somebody who works from a phone — which is most of the staff
             * this product is for — could not change their own password.
             *
             * IN THE BODY, NOT THE FOOTER, and that is not arbitrary. The footer holds
             * sync and sign-out; a third control there wraps at 390px and, worse, puts
             * "reset my password" beside the button that ends the session. It reads as a
             * row here because it IS one: it opens a sheet, like every row above it.
             */}
            {overflow.length === 0 ? null : (
              <ul className="divide-y divide-line">
                {overflow.map((item) => {
                  const Icon = NAV_ICONS[item.icon];
                  const active = pathname === item.href;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        onClick={() => setMoreOpen(false)}
                        aria-current={active ? "page" : undefined}
                        className={`${SHEET_ROW} ${
                          active ? "font-medium text-brand-ink" : "text-ink"
                        }`}
                      >
                        <Icon
                          className={`${SHEET_ROW_ICON} ${
                            active ? "text-brand-ink" : "text-ink3"
                          }`}
                        />
                        {item.label}
                        {/* At the row's end. An overflow item is only reachable by
                          opening this sheet, so without a count here a queue on one of
                          them is invisible until somebody goes looking. */}
                        {item.badge ? (
                          <NavBadge count={item.badge} className="ml-auto" />
                        ) : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}

            {/*
             * THE ACCOUNT ROW, under the destinations and above the footer's actions —
             * the same order the desktop rail puts it in, where Settings unfolds into
             * sync, password and sign-out beneath the nav list.
             *
             * A phone had no route to this at all before: the rail's Settings block is
             * `lg:` only, and this sheet, which stands in for it, listed pages, install
             * and sign-out. Somebody who works from a phone — which is most of the staff
             * this product is for — could not change their own password.
             *
             * IN THE BODY, NOT THE FOOTER, and that is not arbitrary. The footer holds
             * sync and sign-out; a third control there wraps at 390px and, worse, puts
             * "reset my password" beside the button that ends the session. It reads as a
             * row here because it IS one: it opens a sheet, like every row above it.
             */}
            <div
              className={
                overflow.length === 0 ? "" : "mt-1 border-t border-line pt-1"
              }
            >
              {/*
               * THE SETTINGS SCREENS — Profile and Permissions — at the head of the
               * account block, which is where the desktop's Settings sheet puts them.
               *
               * The same row recipe as the destinations above, because they ARE
               * destinations: each navigates and closes the sheet behind it. What
               * separates them from that list is the rule over this block, not a
               * different look.
               */}
              {settingsNav.map((item) => {
                const Icon = NAV_ICONS[item.icon];
                const active = pathname === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMoreOpen(false)}
                    aria-current={active ? "page" : undefined}
                    className={`${SHEET_ROW} ${
                      active ? "font-medium text-brand-ink" : "text-ink"
                    }`}
                  >
                    <Icon
                      className={`${SHEET_ROW_ICON} ${
                        active ? "text-brand-ink" : "text-ink3"
                      }`}
                    />
                    {item.label}
                  </Link>
                );
              })}
              <ChangePasswordButton sheet />
              {/*
               * THE PHONE IS THE DEVICE THIS ONE IS ACTUALLY FOR. The desktop rail
               * carries the same row, but a notification's whole value is reaching a
               * handset in a pocket — so of the two places this appears, this is the
               * one that matters, and it must not be `lg:`-only like the rail.
               */}
              <NotificationToggle sheet />
              {/* The phone's only route to this — the rail that holds it on a desktop
                  is `lg:` only, exactly as with the password control above. */}
              <ThemeToggle sheet />
            </div>
          </Drawer>
        </>
      )}
    </div>
  );
}

/** One tab in the phone bar. */
function Tab({ item, active }: { item: NavItem; active: boolean }) {
  const Icon = NAV_ICONS[item.icon];
  return (
    /*
     * ON THE NAVY BAR: idle is #8A92B8, the selected tab is white AND bold. Two cues for
     * one state, deliberately — at 10px on a navy field the weight is what a glance
     * catches and the colour is what confirms it, and `aria-current` carries it for
     * anyone reading neither.
     *
     * A FIXED 64px SLOT rather than `flex-1`. The five slots are equal in the handoff,
     * and equal slots keep the Live disc dead centre however long "Attendance" is in
     * whatever language it has been translated into.
     */
    <li className="w-16 shrink-0">
      <Link
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={`flex min-h-[44px] flex-col items-center gap-[3px] transition-colors duration-micro ${
          active ? "text-white" : "text-nav-idle hover:text-white"
        }`}
      >
        {/* Pinned to the icon, not the label: a tab is 64px wide and the label often
            truncates, so a count beside it would be the first thing clipped. */}
        <span className="relative">
          <Icon className="h-5 w-5" />
          {item.badge ? (
            <span className="absolute -right-2 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-[8px] bg-badge px-1 text-[10px] font-bold leading-none text-white">
              <span aria-hidden="true">{item.badge > 9 ? "9+" : item.badge}</span>
              <span className="sr-only">{item.badge} waiting</span>
            </span>
          ) : null}
        </span>
        <span
          className={`w-full truncate text-center text-[10px] leading-none tracking-[0.06em] ${
            active ? "font-bold" : ""
          }`}
        >
          {item.label}
        </span>
      </Link>
    </li>
  );
}

/** The shell's own loading and signed-out states, shared by both consoles. */
export function ShellLoading() {
  return (
    // `print:min-h-0` — see the note on the layout column below. A min-height of one
    // viewport is one BLANK SHEET when everything inside it is display:none.
    <div className="min-h-screen bg-canvas print:min-h-0">
      {/* The chrome's colour, not a pale placeholder for it: this strip is on screen for
          the length of the session restore, and a white bar that turns navy a moment
          later is a flash rather than a loading state. */}
      <div className="h-header border-b border-white/10 bg-nav" />
      <div className="px-4 py-6">
        <div className="grid gap-px overflow-hidden rounded-card border border-line/60 bg-line/60 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="min-h-[96px] bg-surface p-4">
              <div className="skeleton h-3 w-20 bg-line/25" />
              <div className="skeleton mt-3 h-7 w-16 bg-line/25" />
            </div>
          ))}
        </div>
        <span role="status" className="sr-only">
          Loading your console…
        </span>
      </div>
    </div>
  );
}

export function ShellSignedOut({ loginHref }: { loginHref: Route }) {
  return (
    // `rim-aurora` like the shell this stands in for — a session that ends should not
    // also change what the buttons look like.
    <div className="rim-aurora mx-auto max-w-md px-6 py-20 text-center">
      <h1 className="font-display text-h1 font-bold uppercase tracking-wide text-brand-ink">
        Please sign in
      </h1>
      <p className="mt-2 text-body text-ink2">Your session has ended.</p>
      <Link href={loginHref} className="btn btn-primary mt-6">
        Sign in
      </Link>
    </div>
  );
}

/**
 * NO CONNECTION — and emphatically NOT "please sign in".
 *
 * THE DISTINCTION THIS DRAWS IS THE WHOLE REASON IT EXISTS. Both screens used to be
 * `ShellSignedOut`, so a phone that could not reach the server was told "Your session has
 * ended" — which is false, and worse, it is ACTIONABLE in the wrong direction. The person
 * believes they have been logged out, goes to the sign-in form, and types an email, a
 * password and a twelve-character company code into a device that has no network and
 * therefore cannot sign them in either. They end up somewhere worse than where they
 * started, having done work that could not possibly have helped.
 *
 * So: name the real problem, and offer the only thing that can actually fix it. The
 * session is untouched — `restoreSession` no longer drops the hint on this path — so
 * Try again picks straight up where they were once there is signal.
 *
 * SIGNING IN IS STILL REACHABLE, quietly, below the fold of the main action. Somebody on
 * a shared handset may genuinely want a different account, and a screen with no way off
 * it is its own trap. It is a footnote rather than the headline because for almost
 * everybody who lands here it is the wrong move.
 */
export function ShellOffline({
  loginHref,
  onRetry,
  retrying = false,
}: {
  loginHref: Route;
  onRetry: () => void;
  retrying?: boolean;
}) {
  return (
    <div className="rim-aurora mx-auto max-w-md px-6 py-20 text-center">
      <h1 className="font-display text-h1 font-bold uppercase tracking-wide text-brand-ink">
        No connection
      </h1>
      <p className="mt-2 text-body text-ink2">
        We could not reach the server. You are still signed in — this is your network, not
        your account.
      </p>
      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        className="btn btn-primary mt-6"
      >
        {retrying ? "Trying…" : "Try again"}
      </button>
      <p className="mt-6 text-label text-ink3">
        Signing in again will not help until the connection is back.{" "}
        {/*
         * `?signin=1` IS LOAD-BEARING HERE, in a way it is not on the signed-out screen.
         *
         * The session hint cookie is deliberately still set — that is the fix this whole
         * component is part of — so `middleware.ts` would bounce a bare /employee/login
         * straight back to the console this person is standing in front of, and the link
         * would look broken. The bypass param is exactly the escape hatch the middleware
         * documents for this case. ShellSignedOut needs none of it: that path drops the
         * hint before it renders.
         */}
        <Link
          href={`${loginHref}?signin=1` as Route}
          className="underline underline-offset-2"
        >
          Sign in as someone else
        </Link>
      </p>
    </div>
  );
}

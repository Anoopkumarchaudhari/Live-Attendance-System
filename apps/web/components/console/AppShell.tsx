"use client";

import Link from "next/link";
import type { Route } from "next";
import { useEffect, useState } from "react";
import { env } from "../../lib/env";
import { SyncPill } from "./SyncPill";
import { NAV_ICONS, type NavIconName } from "./NavIcons";
import { SignOutButton } from "./SignOutButton";
import { RailSettings } from "./RailSettings";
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
  primary,
  banner,
  children,
}: {
  nav: readonly NavItem[];
  pathname: string;
  tenantName: string;
  tenantSub: string;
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
  const overflowActive = overflow.some((item) => item.href === pathname);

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
    <div className="min-h-screen bg-canvas print:min-h-0">
      {/*
       * THE PHONE HEADER (below lg).
       *
       * A native-app band rather than the desktop's hairline bar: a solid brand field,
       * rounded off at the bottom, the company on it in white. On a 390px screen the
       * desktop header's two grey identity blocks sit side by side and neither fits,
       * and a phone user already knows which product they opened — so the space goes
       * to WHOSE data this is, which is the thing worth confirming.
       *
       * `bg-brand-band`, not `bg-brand`. Same colour on the light theme; on the dark
       * one it drops to a deep navy, because the fill that is right for a button is too
       * loud across a whole band. See --brand-band in globals.css.
       *
       * Written as its own element instead of responsive classes on the desktop one:
       * the two differ in structure, not in size, and one element trying to be both
       * ends up with a class list nobody can read.
       */}
      <header className="rounded-b-[20px] bg-brand-band px-4 pb-3.5 pt-3 print:hidden lg:hidden">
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
            className="flex min-w-0 items-center gap-1.5 text-white/70"
          >
            <img
              src={env.NEXT_PUBLIC_APP_LOGO_URL}
              alt=""
              width={20}
              height={14}
              className="h-3.5 w-auto shrink-0"
            />
            <span className="truncate font-display text-label font-semibold uppercase tracking-wide">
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
          {!hasNav && showSync && <SyncPill onFill />}
        </div>

        <div className="mt-2 flex items-center gap-2">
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
              className="h-7 w-7 shrink-0 object-contain"
            />
          )}
          <p className="truncate font-display text-xl font-bold uppercase leading-tight tracking-wide text-white">
            {tenantName}
          </p>
        </div>

        <div className="mt-0.5 flex items-center justify-between gap-3">
          <span className="min-w-0 truncate font-mono text-label uppercase tracking-[0.08em] text-white/70">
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
          {!hasNav && <SignOutButton />}
        </div>
      </header>

      <header className="sticky top-0 z-30 hidden h-header border-b border-line bg-surface/85 backdrop-blur print:hidden lg:block">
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
              className={`btn btn-ghost btn-icon ${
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
                <span className="font-display text-body font-semibold uppercase tracking-wide text-ink">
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
                  className="mt-1 font-mono text-[10px] leading-none tracking-[0.1em] text-ink3"
                >
                  By {env.NEXT_PUBLIC_FOUNDER_NAME}
                </span>
              </span>
            </Link>
          </div>

          <div className="flex items-center gap-3">
            {/* TENANT identity — the company's own logo, then its name and the person. */}
            {tenantLogoUrl && (
              <img
                src={tenantLogoUrl}
                alt=""
                className="h-8 w-8 shrink-0 object-contain"
              />
            )}
            <div className="max-w-[45vw] text-right leading-tight sm:max-w-none">
              <span className="block truncate font-display text-body font-semibold uppercase tracking-wide text-ink">
                {tenantName}
              </span>
              <span className="block truncate font-mono text-label uppercase tracking-[0.08em] text-ink3">
                {tenantSub}
              </span>
            </div>
            {/*
             * Same fallback as the phone band: sign-out lives at the foot of the rail
             * now, and the rail only exists when there is a nav. A pending employee has
             * neither, so on that one screen it stays up here.
             */}
            {!hasNav && <SignOutButton />}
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
            className={`hidden shrink-0 border-r border-line bg-surface transition-[width] duration-panel ease-in-out motion-reduce:transition-none print:hidden lg:block ${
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
                        <span
                          aria-hidden="true"
                          className="absolute inset-y-1 left-0 w-[3px] bg-brand"
                        />
                      )}
                      <Link
                        href={item.href}
                        // aria-current, not only a colour: the active item has to be
                        // discoverable without seeing the highlight.
                        aria-current={active ? "page" : undefined}
                        title={collapsed ? item.label : undefined}
                        className={`mx-2 flex min-h-[44px] items-center gap-3 px-3 text-body transition-colors duration-micro ${
                          collapsed ? "justify-center" : ""
                        } ${
                          active
                            ? "bg-brand-wash font-medium text-brand-ink"
                            : "text-ink2 hover:bg-raised hover:text-ink"
                        }`}
                      >
                        {/* Decorative: the label beside it is the accessible name, and
                          when the rail is collapsed that label becomes sr-only rather
                          than disappearing. */}
                        {(() => {
                          const Icon = NAV_ICONS[item.icon];
                          return (
                            <span className="relative shrink-0">
                              <Icon
                                className={`h-5 w-5 ${
                                  active ? "text-brand-ink" : "text-ink3"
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
              <RailSettings collapsed={collapsed} showSync={showSync} />
            </div>
          </nav>
        )}

        <main
          id="main"
          // Bottom padding clears the mobile tab bar AND the home indicator below it.
          className={`min-w-0 flex-1 px-4 py-6 lg:pb-8 ${
            hasNav ? "pb-[calc(env(safe-area-inset-bottom)+80px)]" : "pb-8"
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
          <nav
            aria-label="Console"
            className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 backdrop-blur print:hidden lg:hidden"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            <ul className="flex items-stretch">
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
                <li className="flex shrink-0 items-start justify-center px-1">
                  <Link
                    href={primary.href}
                    aria-current={
                      pathname === primary.href ? "page" : undefined
                    }
                    aria-label={primary.label}
                    // A 56px SQUARE box, so the pill's 999px radius resolves to a
                    // circle rather than a stadium — the same reason the punch tiles
                    // step their radius down instead of inheriting it.
                    className={`btn btn-primary -mt-5 h-14 w-14 flex-col gap-0.5 px-0 ${
                      pathname === primary.href ? "brightness-110" : ""
                    }`}
                  >
                    {(() => {
                      const Icon = NAV_ICONS[primary.icon];
                      return <Icon className="h-6 w-6" />;
                    })()}
                    <span className="text-[10px] font-semibold leading-none">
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
              <li className="flex-1">
                <button
                  type="button"
                  onClick={() => setMoreOpen(true)}
                  aria-haspopup="dialog"
                  aria-expanded={moreOpen}
                  className={`flex min-h-[56px] w-full flex-col items-center justify-center gap-1 px-1 py-2 transition-colors duration-micro ${
                    overflowActive ? "text-brand-ink" : "text-ink3"
                  }`}
                >
                  <svg
                    viewBox="0 0 20 20"
                    className="h-5 w-5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M3 6h14M3 10h14M3 14h14" />
                  </svg>
                  <span className="text-[11px] leading-none">More</span>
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
                <SignOutButton />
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
                        className={`flex min-h-[52px] items-center gap-3 px-1 text-body ${
                          active ? "font-medium text-brand-ink" : "text-ink"
                        }`}
                      >
                        <Icon
                          className={`h-5 w-5 shrink-0 ${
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
    <li className="flex-1">
      <Link
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={`flex min-h-[56px] flex-col items-center justify-center gap-1 px-1 py-2 transition-colors duration-micro ${
          active ? "text-brand-ink" : "text-ink3"
        }`}
      >
        {/* Pinned to the icon, not the label: a tab is ~70px wide and the label often
            truncates, so a count beside it would be the first thing clipped. */}
        <span className="relative">
          <Icon className="h-5 w-5" />
          {item.badge ? (
            <NavBadge
              count={item.badge}
              className="absolute -right-2.5 -top-1.5"
            />
          ) : null}
        </span>
        <span className="truncate text-[11px] leading-none">{item.label}</span>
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
      <div className="h-header border-b border-line bg-surface" />
      <div className="px-4 py-6">
        <div className="grid gap-px border border-line/60 bg-line/60 sm:grid-cols-2 lg:grid-cols-4">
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
    <div className="mx-auto max-w-md px-6 py-20 text-center">
      <h1 className="font-display text-h1 font-bold uppercase tracking-wide text-ink">
        Please sign in
      </h1>
      <p className="mt-2 text-body text-ink2">Your session has ended.</p>
      <Link href={loginHref} className="btn btn-primary mt-6">
        Sign in
      </Link>
    </div>
  );
}

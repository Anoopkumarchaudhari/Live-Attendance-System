"use client";

import Link from "next/link";
import type { Route } from "next";
import { useEffect, useState } from "react";
import { env } from "../../lib/env";
import { SyncPill } from "./SyncPill";
import { NAV_ICONS, type NavIconName } from "./NavIcons";
import { SignOutButton } from "./SignOutButton";
import { Drawer } from "../ui/Drawer";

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
function NavBadge({ count, className = "" }: { count: number; className?: string }) {
  return (
    <span
      className={`inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-pill bg-leave-soft px-1 text-[11px] font-semibold leading-none text-white ${className}`}
    >
      <span aria-hidden="true">{count > 9 ? "9+" : count}</span>
      <span className="sr-only">
        {count} waiting for a decision
      </span>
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
  children: React.ReactNode;
}) {
  /** The overflow sheet behind "More", for the items the tab bar has no room for. */
  const [moreOpen, setMoreOpen] = useState(false);

  /*
   * How the phone bar divides up: two tabs, the raised primary, one tab, then More.
   *
   * Five slots is what fits a 390px screen at a 44px tap target. The primary is pulled
   * out of the list first so it is never drawn twice, and anything past the fourth slot
   * goes into the sheet rather than being dropped — the sidebar and the phone bar have
   * to reach the same set of pages.
   */
  const rest = nav.filter((item) => item.href !== primary?.href);
  const inline = rest.length <= (primary ? 4 : 5) ? rest.length : primary ? 3 : 4;
  const left = rest.slice(0, primary ? Math.min(2, inline) : inline);
  const right = rest.slice(left.length, inline);
  const overflow = rest.slice(inline);
  // "More" lights up when the page you are on lives inside it, or the bar would say
  // nothing is selected while you are clearly somewhere.
  const overflowActive = overflow.some((item) => item.href === pathname);
  // A pending employee gets an empty nav. Rendering an empty sidebar and an empty tab
  // bar leaves two grey strips framing nothing, so both are dropped entirely — along
  // with the bottom padding that exists only to clear the tab bar.
  const hasNav = nav.length > 0;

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
    <div className="min-h-screen bg-canvas">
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
         * THREE ROWS, EACH ANSWERING ONE QUESTION: what product, whose data, and the
         * way out. They used to be two columns — identity on the left, a stacked sync
         * pill and sign-out chip on the right — which made the band as tall as the
         * right column's two controls and squeezed the company name into whatever
         * width they left over.
         *
         * Laid out this way the status sits on the product line, where "is my data
         * safe" belongs, and the name gets the full width it is there to show.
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
          {/* onFill: this pill is on the brand band, not on a page surface. */}
          {showSync && <SyncPill onFill />}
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
           * On a phone this band is the only chrome always on screen, so sign-out lives
           * here rather than only in the overflow sheet.
           *
           * OUTLINED, NOT FILLED RED. It was `btn-danger`, which made the least-used
           * control the loudest thing on the page — louder than the person's own name
           * beside it. Signing out is not destructive and is not urgent; `btn-on-fill`
           * is the variant built for a control sitting on a coloured band, and keeps
           * white-on-white-scrim contrast without shouting.
           */}
          <SignOutButton tone="btn-ghost btn-on-fill" />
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
              <span className="font-display text-body font-semibold uppercase tracking-wide text-ink">
                {env.NEXT_PUBLIC_APP_NAME}
              </span>
            </Link>
          </div>

          {/* The maker's mark, centred like a sheet's title-block stamp. */}
          <span
            aria-hidden="true"
            className="hidden font-mono text-label uppercase tracking-[0.14em] text-ink3 md:block"
          >
            by {env.NEXT_PUBLIC_FOUNDER_NAME}
          </span>

          <div className="flex items-center gap-3">
            {showSync && <SyncPill />}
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
            <SignOutButton />
          </div>
        </div>
      </header>

      {/*
       * The row is given the viewport's remaining height so the sidebar's fill reaches
       * the bottom of the window even on a short page. Without it the flex row is only
       * as tall as its content, and the sidebar stops mid-screen with the page colour
       * showing beneath it.
       */}
      <div className="flex min-h-[calc(100vh-theme(spacing.header))]">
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
            <ul className="sticky top-header space-y-1 py-4">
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
          </nav>
        )}

        <main
          id="main"
          // Bottom padding clears the mobile tab bar AND the home indicator below it.
          className={`min-w-0 flex-1 px-4 py-6 lg:pb-8 ${
            hasNav ? "pb-[calc(env(safe-area-inset-bottom)+80px)]" : "pb-8"
          }`}
        >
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
                    aria-current={pathname === primary.href ? "page" : undefined}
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
               */}
              {overflow.length > 0 && (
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
              )}
            </ul>
          </nav>

          <Drawer
            open={moreOpen}
            onClose={() => setMoreOpen(false)}
            title="Menu"
          >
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
            <NavBadge count={item.badge} className="absolute -right-2.5 -top-1.5" />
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
    <div className="min-h-screen bg-canvas">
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
      <Link
        href={loginHref}
        className="btn btn-primary mt-6"
      >
        Sign in
      </Link>
    </div>
  );
}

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
}

const COLLAPSE_KEY = "la.sidebar.collapsed";

export function AppShell({
  nav,
  pathname,
  tenantName,
  tenantSub,
  showSync = true,
  primary,
  children,
}: {
  nav: readonly NavItem[];
  pathname: string;
  tenantName: string;
  tenantSub: string;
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
       * A native-app band rather than the desktop's hairline bar: solid brand blue,
       * rounded off at the bottom, the company on it in white. On a 390px screen the
       * desktop header's two grey identity blocks sit side by side and neither fits,
       * and a phone user already knows which product they opened — so the space goes
       * to WHOSE data this is, which is the thing worth confirming.
       *
       * Written as its own element instead of responsive classes on the desktop one:
       * the two differ in structure, not in size, and one element trying to be both
       * ends up with a class list nobody can read.
       */}
      <header className="rounded-b-[20px] bg-brand px-4 pb-4 pt-3 print:hidden lg:hidden">
        <div className="flex items-start justify-between gap-3">
          <Link href={nav[0]?.href ?? ("/" as Route)} className="min-w-0">
            <span className="flex items-center gap-1.5 text-white/70">
              <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
                <path
                  d="M12 6v6l4 2"
                  className="stroke-current"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  fill="none"
                />
                <circle
                  cx="12"
                  cy="12"
                  r="10"
                  className="stroke-current"
                  strokeWidth="1.5"
                  fill="none"
                />
              </svg>
              <span className="font-display text-label font-semibold uppercase tracking-wide">
                {env.NEXT_PUBLIC_APP_NAME}
              </span>
            </span>
            <span className="mt-1 block truncate font-display text-xl font-bold uppercase leading-tight tracking-wide text-white">
              {tenantName}
            </span>
            <span className="block truncate font-mono text-label uppercase tracking-[0.08em] text-white/70">
              {tenantSub}
            </span>
          </Link>

          <div className="flex shrink-0 flex-col items-end gap-1">
            {showSync && <SyncPill />}
            {/* On a phone the header is the only chrome that is always visible, so
                sign-out lives here rather than only in the overflow sheet. */}
            {/* A filled chip, not red text: red on the brand blue band has almost no
                contrast, and white on red has plenty. */}
            <SignOutButton tone="btn-danger" />
          </div>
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
              <svg
                viewBox="0 0 24 24"
                className="h-7 w-7 text-brand"
                aria-hidden="true"
              >
                <circle
                  cx="12"
                  cy="12"
                  r="10"
                  className="fill-current opacity-18"
                />
                <path
                  d="M12 6v6l4 2"
                  className="stroke-current"
                  strokeWidth="2"
                  strokeLinecap="round"
                  fill="none"
                />
              </svg>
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
            {/* TENANT identity. */}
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
                          <Icon
                            className={`h-5 w-5 shrink-0 ${
                              active ? "text-brand-ink" : "text-ink3"
                            }`}
                          />
                        );
                      })()}
                      {/* Hidden by width, not unmounted, so the label fades with the
                        panel instead of popping out of existence mid-transition. */}
                      <span className={collapsed ? "sr-only" : "truncate"}>
                        {item.label}
                      </span>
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
        <Icon className="h-5 w-5" />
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

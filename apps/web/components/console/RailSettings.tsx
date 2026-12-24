"use client";

import Link from "next/link";
import { useState } from "react";
import type { Route } from "next";
import type { NavItem } from "./AppShell";
import { ChangePasswordButton } from "./ChangePasswordButton";
import { NotificationToggle } from "./NotificationToggle";
import { ThemeToggle } from "./ThemeToggle";
import { NAV_ICONS, SettingsIcon } from "./NavIcons";
import { SignOutButton } from "./SignOutButton";
import { SyncPill, useSyncStatus } from "./SyncPill";
import { RAIL_ICON, RAIL_ROW, SHEET_ROW, SHEET_ROW_ICON } from "./railRow";
import { Drawer } from "../ui/Drawer";
import { syncBadge } from "../../lib/syncBadge";

/**
 * The foot of the rail: one Settings row that opens a sheet holding sync state,
 * appearance, password and sign-out.
 *
 * WHY THEY ARE NOT PERMANENT ROWS. Four rows for four things nobody does — the password
 * is changed twice a year, the theme once, sign-out once a session at most, and the sync
 * line's honest answer is "Synced" every minute of every day — sat directly under a nav
 * list of real destinations and competed with it. One row that says what is behind it
 * costs a click on the rare occasions it is wanted and costs nothing the rest of the time.
 *
 * A SHEET RATHER THAN AN UNFOLDING PANEL, which is the later change. The panel expanded
 * in place above the button, and the rail is pinned to the bottom of the viewport with a
 * nav list directly above it: opening the panel shoved that list upward, and on a short
 * window the whole thing had nowhere to go. It also had to be built upside down —
 * `flex-col-reverse`, so the DOM order stayed button-then-panel for the tab key while the
 * panel rendered above it on screen. The sheet has room for controls that need it (the
 * appearance switch is three segments wide), does not move the navigation, and is the
 * same surface the phone's More menu already puts these exact controls on.
 *
 * WHAT THAT WOULD HAVE BROKEN, and how it does not. Sync is a STATUS, and the argument
 * for it being on screen always is that "is my punch saved?" must be answerable at a
 * glance. Hiding it behind a click would take that away — so when sync is anything other
 * than clean, the Settings row wears the state as a dot on its own icon and says so out
 * loud. The boring answer folds away; the one that matters never does.
 */
export function RailSettings({
  collapsed,
  showSync,
  loginHref,
  links = [],
  pathname,
}: {
  collapsed: boolean;
  showSync: boolean;
  /** Threaded from AppShell so signing out here lands on the role's own sign-in form. */
  loginHref: Route;
  /**
   * Screens opened from this sheet rather than from the rail — the owner's Profile and
   * Permissions. Empty for the staff console and for a delegate, and then the sheet is
   * exactly what it was.
   */
  links?: readonly NavItem[];
  /** So the row can say "you are here" when the page on screen is one of `links`. */
  pathname: string;
}) {
  const [open, setOpen] = useState(false);

  /*
   * ON ONE OF THIS SHEET'S OWN SCREENS. Profile and Permissions are no longer rows in
   * the rail, so with one of them open nothing in the rail would be lit — the navigation
   * would say "you are nowhere" to somebody plainly looking at a page. The Settings row
   * takes the highlight instead, the same way the phone's More tab lights up for a page
   * that lives inside it.
   */
  const here = links.some((item) => item.href === pathname);

  /*
   * Subscribed HERE rather than only inside the pill below, and it matters twice over:
   * this is what feeds the dot when the panel is shut, and it holds the shared poll open
   * so the pill has an answer ready the moment it is unfolded.
   */
  const status = useSyncStatus();

  /*
   * The rule itself lives in lib/syncBadge.ts, where the tests can reach it. It is the
   * half of this design that has to be right — see the note at the top of that file.
   */
  const badge = syncBadge(status, { showSync, open });

  /*
   * Escape, the focus trap and returning focus to this button on close all belong to
   * <Drawer> now. They were hand-rolled here for the unfolding panel, which was not a
   * dialog and could not borrow them.
   */
  const label = "Settings";

  return (
    /*
     * `flex-col-reverse` went with the panel it existed for. It put the unfolding block
     * above the button on screen while leaving the DOM in button-then-panel order for
     * the tab key; the sheet portals to <body>, so there is nothing left to invert.
     */
    /*
     * ON THE NAVY RAIL. Every colour below is the on-a-coloured-field pair, matching the
     * nav list directly above it — the row is the last item in that list and has to read
     * as one. `border-line` here would draw a light-grey stripe across the navy, so the
     * rule separating the foot from the list is a shade of the rail itself.
     */
    <div className="relative mt-auto border-t border-bar-line py-2">
      {/* The rail's own "you are here" marker — see the nav list above this foot. */}
      {here && (
        <span aria-hidden="true" className="absolute inset-y-3 left-0 w-[3px] bg-bar-mark" />
      )}
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={collapsed ? label : undefined}
        aria-label={collapsed ? label : undefined}
        onClick={() => setOpen(true)}
        className={
          collapsed
            ? "btn btn-ghost btn-on-bar btn-sm btn-icon mx-auto"
            : // FULL WIDTH, like the nav rows above it. A <button> shrinks to its label
              // where a link fills its list item, which did not show while this row was
              // only ever lit behind an open sheet — and shows plainly now that it stays
              // lit for as long as a settings screen is on the page.
              `${RAIL_ROW} w-[calc(100%-1rem)] ${
                open || here
                  ? `bg-bar-wave text-bar-ink ${here ? "font-semibold" : ""}`
                  : "text-bar-idle hover:bg-bar-wave/60 hover:text-bar-ink"
              }`
        }
      >
        <span className={collapsed ? "relative" : `${RAIL_ICON} relative`}>
          <SettingsIcon
            className={`h-5 w-5 ${open || here ? "text-bar-ink" : "text-bar-idle"}`}
          />

          {/*
           * THE STATE, WHEN IT IS NOT THE BORING ONE. Only while shut — with the panel
           * open the pill itself is two rows away, and two dots for one fact is how a
           * person learns to trust neither.
           *
           * A ring in the rail's own colour keeps a 6px dot legible where it overlaps the
           * icon's strokes; without it the amber lands on a grey line and reads as part
           * of the drawing. `ring-nav` because that IS the rail's own colour now — a
           * `ring-surface` halo would be a white ring on navy, which draws more attention
           * than the dot it is meant to isolate.
           */}
          {badge && (
            <span
              className={`absolute -right-0.5 -top-0.5 h-2 w-2 rounded-pill ring-2 ring-bar ${badge.tone}`}
              aria-hidden="true"
            />
          )}
        </span>

        {/*
          NO TEXT NODE AT ALL WHEN COLLAPSED, and that is the fix rather than a tidy-up.
          
          The name used to live in an `sr-only` span inside the button. On the 68px rail
          that button is `.btn-ghost.btn-on-fill`, which carries its label in a gradient
          CLIPPED TO THE GLYPHS — `background-clip: text` with a transparent colour. A
          visually-hidden span is still a glyph as far as that clip is concerned, so the
          word was painted in gold-and-orange at the foot of the rail, beside an icon that
          is supposed to be the only thing there.
          
          `aria-label` on the button carries the same name to a screen reader and leaves
          nothing for the clip to find. An icon-only control is where that attribute
          belongs anyway; the hidden span was the older habit.
        */}
        {!collapsed && (
          <>
            <span className="truncate">{label}</span>
            {/* An ellipsis, not a chevron: a chevron promises the thing below it is
                about to move, and nothing on the rail moves any more — this opens a
                sheet over the page. */}
            <span aria-hidden="true" className="ml-auto text-bar-idle">
              &hellip;
            </span>
          </>
        )}
      </button>

      {/*
       * Announced whichever way the row is drawn, and live: a backlog appearing while the
       * panel is shut is exactly the case the dot exists for, and a dot alone says nothing
       * to a screen reader.
       *
       * OUTSIDE the button now, for the reason above — a hidden span inside a
       * text-clipped ghost gets painted. A live region does not need to be within the
       * control it describes, and this one reads better outside it: the button announces
       * its own name, and this announces a change to it.
       */}
      {badge && (
        <span role="status" className="sr-only">
          {badge.label}
        </span>
      )}

      {/*
       * THE SHEET. Everything the rail used to unfold, on a surface with room for it.
       *
       * `collapsed` is not consulted anywhere inside: the 68px rail changes how the
       * TRIGGER is drawn, not what opens from it. The old panel had to shrink its
       * contents to fit the rail — a compact sync dot, an icon-only password button, no
       * appearance switch at all — and a person on a narrow rail ended up with fewer
       * settings than one on a wide rail, which is not a thing a window width should
       * decide.
       *
       * SIGN-OUT IS IN THE FOOTER, away from the rest. Everything in the body changes a
       * setting and leaves you where you were; this one ends the session. Mixing it into
       * the same rhythm of rows is how somebody tapping down a list signs themselves out
       * — the same reasoning, and the same arrangement, as the phone's More sheet.
       */}
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title={label}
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
         * THE SCREENS, above the switches — Profile and Permissions.
         *
         * AT THE TOP because they are what somebody opening Settings is most likely
         * looking for: the three controls below are set once and forgotten, while "where
         * do I change my company name" is a question with only one answer and it should
         * be the first thing in the sheet.
         *
         * Each is a LINK that closes the sheet behind it. The rows below change something
         * in place and leave the sheet open; these take you somewhere, and a sheet left
         * hanging over the page it just opened would have to be dismissed by hand.
         */}
        {links.length > 0 && (
          <ul className="mb-2 divide-y divide-line border-b border-line pb-2">
            {links.map((item) => {
              const Icon = NAV_ICONS[item.icon];
              const active = pathname === item.href;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={() => setOpen(false)}
                    aria-current={active ? "page" : undefined}
                    // The More sheet's row recipe, so the same screen looks the same
                    // whichever of the two sheets it is opened from.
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
                    {/* Nudges toward where the row is about to take you. Two pixels:
                        enough to read as an answer, not enough to read as motion. */}
                    <span
                      aria-hidden="true"
                      className="ml-auto text-ink3 transition duration-micro group-hover:translate-x-0.5 group-hover:text-brand-ink"
                    >
                      &rsaquo;
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex flex-col gap-1">
          {/*
           * FIRST, above appearance. It is the only row here that changes what the app
           * does when nobody is looking at it, and it is the one a person comes looking
           * for — the other two are settled once and never revisited.
           */}
          <NotificationToggle sheet />
          <ThemeToggle sheet />
          <ChangePasswordButton sheet />
        </div>
      </Drawer>

    </div>
  );
}

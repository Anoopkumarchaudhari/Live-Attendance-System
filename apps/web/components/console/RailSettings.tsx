"use client";

import { useEffect, useState } from "react";
import { ChangePasswordButton } from "./ChangePasswordButton";
import { ThemeToggle } from "./ThemeToggle";
import { ChevronIcon, SettingsIcon } from "./NavIcons";
import { SignOutButton } from "./SignOutButton";
import { SyncPill, useSyncStatus } from "./SyncPill";
import { RAIL_ICON, RAIL_ROW } from "./railRow";
import { syncBadge } from "../../lib/syncBadge";

/**
 * The foot of the rail: one Settings row that unfolds into sync state, password and
 * sign-out.
 *
 * WHY FOLD THEM AWAY. Three permanent rows for three things nobody does — the password is
 * changed twice a year, sign-out once a session at most, and the sync line's honest
 * answer is "Synced" every minute of every day — sat directly under a nav list of real
 * destinations and competed with it. One row that says what is behind it costs a click on
 * the rare occasions it is wanted and costs nothing the rest of the time.
 *
 * WHAT THAT WOULD HAVE BROKEN, and how it does not. Sync is a STATUS, and the argument
 * for it being on screen always is that "is my punch saved?" must be answerable at a
 * glance. Hiding it behind a click would take that away — so when sync is anything other
 * than clean, the Settings row wears the state as a dot on its own icon and says so out
 * loud. The boring answer folds away; the one that matters never does.
 *
 * IT UNFOLDS UPWARD. This block is pinned to the bottom of the viewport, so there is no
 * room below it — `flex-col-reverse` puts the panel above the button on screen while
 * leaving the DOM in button-then-panel order, which is the order a screen reader and the
 * tab key both want.
 */
export function RailSettings({
  collapsed,
  showSync,
}: {
  collapsed: boolean;
  showSync: boolean;
}) {
  const [open, setOpen] = useState(false);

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
   * Escape closes it. The panel holds the sign-out control, and a person who opened this
   * by accident on a shared tablet should be able to back out with the key that backs out
   * of everything else in this app rather than hunting for the toggle again.
   */
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const label = "Settings";

  return (
    <div className="mt-auto flex flex-col-reverse border-t border-line py-2">
      <button
        type="button"
        aria-expanded={open}
        title={collapsed ? label : undefined}
        onClick={() => setOpen((was) => !was)}
        className={
          collapsed
            ? "btn btn-ghost btn-sm btn-icon mx-auto"
            : `${RAIL_ROW} ${
                open
                  ? "bg-raised text-ink"
                  : "text-ink2 hover:bg-raised hover:text-ink"
              }`
        }
      >
        <span className={collapsed ? "relative" : `${RAIL_ICON} relative`}>
          <SettingsIcon className={`h-5 w-5 ${open ? "text-ink" : "text-ink3"}`} />

          {/*
           * THE STATE, WHEN IT IS NOT THE BORING ONE. Only while shut — with the panel
           * open the pill itself is two rows away, and two dots for one fact is how a
           * person learns to trust neither.
           *
           * A ring in the rail's own colour keeps a 6px dot legible where it overlaps the
           * icon's strokes; without it the amber lands on a grey line and reads as part
           * of the drawing.
           */}
          {badge && (
            <span
              className={`absolute -right-0.5 -top-0.5 h-2 w-2 rounded-pill ring-2 ring-surface ${badge.tone}`}
              aria-hidden="true"
            />
          )}
        </span>

        {collapsed ? (
          <span className="sr-only">{label}</span>
        ) : (
          <>
            <span className="truncate">{label}</span>
            <ChevronIcon
              // Down when open, up when shut — pointing at where the panel is or will
              // come from, rather than at an abstract notion of "more".
              className={`ml-auto h-4 w-4 shrink-0 text-ink3 transition-transform duration-micro ${
                open ? "rotate-180" : ""
              }`}
            />
          </>
        )}

        {/*
         * Announced whichever way the row is drawn, and live: a backlog appearing while
         * the panel is shut is exactly the case the dot exists for, and a dot alone says
         * nothing to a screen reader.
         */}
        {badge && (
          <span role="status" className="sr-only">
            {badge.label}
          </span>
        )}
      </button>

      {/*
       * Unmounted rather than hidden, which is safe ONLY because the poll is held open by
       * the hook above — otherwise the last listener leaving would clear the shared timer
       * and drop the cached state, and every unfold would start from nothing.
       */}
      {open && (
        <div
          className={
            collapsed
              ? "flex flex-col items-center gap-2 pb-2"
              : "flex flex-col pb-1"
          }
        >
          {showSync && <SyncPill compact={collapsed} row={!collapsed} />}
          {/*
           * Hidden in the 68px rail, where a three-segment control cannot fit and would
           * have to become a fourth icon whose state is invisible. Expanding the rail is
           * one click, and this is a setting somebody changes twice a year.
           */}
          {!collapsed && <ThemeToggle />}
          <ChangePasswordButton compact={collapsed} />
          <SignOutButton compact={collapsed} row={!collapsed} />
        </div>
      )}
    </div>
  );
}

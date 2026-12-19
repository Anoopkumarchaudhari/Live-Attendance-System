"use client";

import Link from "next/link";
import type { Route } from "next";
import { NAV_ICONS, type NavIconName } from "../NavIcons";

/**
 * Every screen in the console, each with the one figure that says whether to open it.
 *
 * A MENU WITH THE ANSWERS ON IT. The sidebar already lists these screens; what it cannot
 * say is that two subscriptions have lapsed or that payroll stands at four lakh. A tile
 * that needs attention carries a coloured edge, and the rest stay quiet, so the sheet is
 * read by looking for the edges.
 *
 * The caller passes only the screens this account may open — see `permittedNav`.
 */

export interface Feature {
  href: string;
  label: string;
  icon: NavIconName;
  /** "48 on the roster". Short: one line on a phone. */
  note: string;
  /** Something is waiting on this screen. Said in the note too, not only in colour. */
  attention?: boolean;
}

export function FeatureHub({ features }: { features: readonly Feature[] }) {
  if (features.length === 0) return null;
  return (
    <nav aria-label="All screens">
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4 xl:grid-cols-5">
        {features.map((feature) => {
          const Icon = NAV_ICONS[feature.icon];
          return (
            <li key={feature.href}>
              <Link
                href={feature.href as Route}
                className={`flex h-full min-h-[64px] items-center gap-3 rounded-card border bg-surface p-3 shadow-card transition-colors duration-micro hover:border-brand-sub hover:bg-raised lg:shadow-none ${
                  feature.attention ? "border-warn" : "border-line/60"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`hidden h-10 w-10 shrink-0 items-center justify-center rounded-ctl sm:flex ${
                    feature.attention ? "bg-warn-soft/18 text-warn" : "bg-brand-wash text-brand-ink"
                  }`}
                >
                  <Icon className="h-5 w-5" />
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-2 text-body font-semibold text-ink">
                    <Icon className="h-4 w-4 shrink-0 text-brand-ink sm:hidden" />
                    <span className="truncate">{feature.label}</span>
                  </span>
                  <span
                    className={`tnum line-clamp-2 text-label font-normal ${
                      feature.attention ? "text-warn" : "text-ink3"
                    }`}
                  >
                    {feature.note}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

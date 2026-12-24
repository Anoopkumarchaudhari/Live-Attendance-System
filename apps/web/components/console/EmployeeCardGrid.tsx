"use client";

import { useMemo, useState } from "react";
import { whenLogoReady } from "../../lib/print";
import type { CardContext, CardEmployee } from "../../lib/employeeCard";
import { Button } from "../ui/primitives";
import { CardSheet, FlipCard, type CardData } from "./EmployeeCard";
import { PrintSheet } from "./PrintSheet";

/**
 * The roster as ID cards: every matching person's card front in a grid, each one
 * flippable to its back, tickable, and printable together on one sheet.
 *
 * ONE CONTEXT, MANY FACES. A card is the person's roster row plus the company's name,
 * logo, address and signatory — the same for everyone. The page fetches that once and
 * hands it down; a hundred cards here is a hundred faces and one request, not a hundred
 * signed-URL calls.
 *
 * A LIMIT, BECAUSE EVERY FACE IS A QR CODE AND A BARCODE. Forty-eight is a few screens
 * of cards; past that a button draws the next forty-eight. The search narrows what
 * counts toward it, which is how somebody finds one person in a thousand.
 */

const PAGE = 48;

export interface GridEmployee extends CardEmployee {
  status: string;
  photoUrl: string | null;
}

function toCard(employee: GridEmployee, context: CardContext): CardData {
  return { employee, company: context.company, signing: context.signing };
}

export function EmployeeCardGrid({
  employees,
  roster = employees,
  context,
  error,
  onRetry,
  initialFlipped = [],
  initialSelected = [],
}: {
  /** The people on screen — the roster after the search. */
  employees: readonly GridEmployee[];
  /**
   * Everyone a tick can refer to. A tick survives the search that hid its card, so
   * somebody can gather people from several searches and download them together; the
   * count and the sheet are over this list, "Select all shown" over the other.
   */
  roster?: readonly GridEmployee[];
  /** Null while it loads. */
  context: CardContext | null;
  error: string | null;
  onRetry: () => void;
  /** For the gallery: cards that start turned over, or ticked. */
  initialFlipped?: readonly string[];
  initialSelected?: readonly string[];
}) {
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set(initialFlipped));
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialSelected));
  const [limit, setLimit] = useState(PAGE);
  const [printing, setPrinting] = useState(false);
  const [sheet, setSheet] = useState<CardData[] | null>(null);

  const shown = employees.slice(0, limit);
  const shownIds = useMemo(() => new Set(shown.map((e) => e.id)), [shown]);
  const allShownSelected = shown.length > 0 && shown.every((e) => selected.has(e.id));
  const chosen = roster.filter((e) => selected.has(e.id));
  const selectedCount = chosen.length;
  const hiddenCount = chosen.filter((e) => !employees.includes(e)).length;

  const toggle = (set: Set<string>, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  const selectAllShown = (on: boolean) => {
    setSelected((was) => {
      const next = new Set(was);
      for (const id of shownIds) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  /*
   * Print every ticked person: mount the sheet, wait for every image on it, then ask
   * the browser. The sheet stays mounted afterwards — it is print-only — so a second
   * press with the same ticks prints again without the wait.
   */
  const download = async () => {
    if (!context) return;
    const cards = chosen.map((e) => toCard(e, context));
    if (cards.length === 0) return;
    setPrinting(true);
    setSheet(cards);
    await Promise.all([
      whenLogoReady(context.company.logoUrl),
      whenLogoReady(context.signing.signatureUrl),
      ...cards.map((card) => whenLogoReady(card.employee.photoUrl)),
    ]);
    // One frame, so the sheet is laid out before the print dialog rasterises it.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    setPrinting(false);
    window.print();
  };

  return (
    <div className="space-y-4">
      {/* The selection row: select all shown, and the one action it feeds. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex cursor-pointer items-center gap-2 text-label text-ink2">
          <input
            type="checkbox"
            checked={allShownSelected}
            onChange={(event) => selectAllShown(event.target.checked)}
            disabled={shown.length === 0}
          />
          Select all shown
          <span className="tnum text-ink3">
            {shown.length} of {employees.length}
          </span>
          {hiddenCount > 0 && (
            <span className="tnum text-ink3">
              · {hiddenCount} ticked {hiddenCount === 1 ? "is" : "are"} hidden by the search
            </span>
          )}
        </label>
        <Button
          onClick={() => void download()}
          disabled={selectedCount === 0 || !context || printing}
          disabledReason={
            !context
              ? "The company details are still loading."
              : printing
                ? "Getting the images ready…"
                : "Tick the cards to download."
          }
        >
          {printing
            ? "Preparing…"
            : `Download ${selectedCount} ${selectedCount === 1 ? "card" : "cards"}`}
        </Button>
      </div>

      {error && (
        <p role="alert" className="flex flex-wrap items-center gap-3 text-body text-absent">
          {error}
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </p>
      )}

      {employees.length === 0 && (
        <p className="rounded-card border border-line bg-surface px-4 py-6 text-body text-ink3">
          Nobody matches that.
        </p>
      )}

      <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {shown.map((employee) => {
          const isFlipped = flipped.has(employee.id);
          const isSelected = selected.has(employee.id);
          return (
            <li key={employee.id} className="min-w-0">
              <div className="mb-2 flex items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-label text-ink2">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => setSelected((was) => toggle(was, employee.id))}
                    aria-label={`Select ${employee.name}'s card`}
                  />
                  Select
                </label>
                <button
                  type="button"
                  onClick={() => setFlipped((was) => toggle(was, employee.id))}
                  aria-pressed={isFlipped}
                  aria-label={`${isFlipped ? "Show the front of" : "Show the back of"} ${employee.name}'s card`}
                  className="btn btn-ghost btn-sm"
                >
                  <FlipIcon />
                  <span className="ml-1">{isFlipped ? "Front" : "Flip"}</span>
                </button>
              </div>

              {context ? (
                <FlipCard
                  data={toCard(employee, context)}
                  flipped={isFlipped}
                  className={`rounded-card shadow-card ${isSelected ? "ring-2 ring-brand ring-offset-2 ring-offset-canvas" : ""}`}
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="skeleton w-full rounded-card bg-line/25"
                  style={{ aspectRatio: "54 / 85.6" }}
                />
              )}

              {/* The caption: for the people whose faces do not fit the name. */}
              <p className="mt-2 truncate text-label text-ink2">
                <span className="font-medium text-ink">{employee.name}</span>
                {employee.employeeCode ? ` · ${employee.employeeCode}` : ""}
              </p>
            </li>
          );
        })}
      </ul>

      {employees.length > limit && (
        <div className="flex justify-center">
          <Button variant="secondary" onClick={() => setLimit((n) => n + PAGE)}>
            Show {Math.min(PAGE, employees.length - limit)} more
          </Button>
        </div>
      )}

      {sheet && (
        <PrintSheet>
          <CardSheet cards={sheet} />
        </PrintSheet>
      )}
    </div>
  );
}

function FlipIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14">
      <path
        d="M3 6.5A5 5 0 0 1 12.5 5M13 9.5A5 5 0 0 1 3.5 11M12.5 2v3h-3M3.5 14v-3h3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
